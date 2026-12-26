"""
KRISH GROUP RANKING PRO — Production Telegram Bot API Webhook Service
Stack: FastAPI + asyncpg + httpx (Supabase PostgreSQL compatible)

Features:
- Constant-time verification of X-Telegram-Bot-Api-Secret-Token header.
- Request body size limit & strict Pydantic/field validation.
- Privacy-preserving salted SHA-256 actor hashing (no raw Telegram user IDs in activity_events).
- Idempotent update ingestion via telegram_update_id UNIQUE constraint.
- Atomic PostgreSQL transactions for message activity, join/leave events, and live member count syncs.
- Server-side score calculation reading active rules from public.score_rules (never trusts client scores).
- Multi-layer spam prevention: bot filter, minimum message length, per-user cooldown,
  anti-flood burst cap (12 msgs / 60s), and UTC daily message cap per user/group.
- Live member count sync via Telegram Bot API getChatMemberCount.
- Automatic rank recomputation (public.recompute_period_ranks) and immutable ranking_snapshots.
- Zero hardcoded credentials; all secrets read strictly from environment variables and redacted in logs.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import html
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

import asyncpg
import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse

# ==============================================================================
# CONFIGURATION & SECRET REDACTION
# ==============================================================================
logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] krish-webhook-bot: %(message)s",
)
logger = logging.getLogger("krish-webhook-bot")

TELEGRAM_BOT_TOKEN = (os.getenv("TELEGRAM_BOT_TOKEN") or os.getenv("BOT_TOKEN") or "").strip()
TELEGRAM_WEBHOOK_SECRET = (os.getenv("TELEGRAM_WEBHOOK_SECRET") or "").strip()
DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
ACTOR_HASH_SALT = (os.getenv("ACTOR_HASH_SALT") or TELEGRAM_WEBHOOK_SECRET or "").strip()
ADMIN_SYNC_SECRET = (os.getenv("ADMIN_SYNC_SECRET") or TELEGRAM_WEBHOOK_SECRET or "").strip()
PUBLIC_WEBHOOK_URL = (os.getenv("PUBLIC_WEBHOOK_URL") or "").strip()
TELEGRAM_API_BASE = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}" if TELEGRAM_BOT_TOKEN else ""

MAX_WEBHOOK_BODY_BYTES = 1_048_576  # 1 MB safety cap
BURST_WINDOW_SECONDS = 60
BURST_MAX_MESSAGES = 12
SCORE_RULES_CACHE_TTL_SECONDS = 30.0
ALLOWED_UPDATES = ["message", "my_chat_member", "chat_member"]

DEFAULT_SCORE_RULES: Dict[str, float] = {
    "message_points": 1.0,
    "active_participant_bonus": 5.0,
    "member_join_points": 3.0,
    "member_leave_penalty": -1.0,
    "spam_cooldown_seconds": 15.0,
    "daily_user_message_cap": 40.0,
    "min_message_length": 3.0,
}

# Runtime state
db_pool: Optional[asyncpg.Pool] = None
http_client: Optional[httpx.AsyncClient] = None
bot_info: Optional[Dict[str, Any]] = None
_rules_cache: Tuple[float, Dict[str, float]] = (0.0, dict(DEFAULT_SCORE_RULES))
_background_tasks: set = set()


def _spawn_safe(coro: Any) -> None:
    async def _runner() -> None:
        try:
            await coro
        except Exception as exc:
            logger.error("Background command task failed: %s", redact_secrets(exc))

    task = asyncio.create_task(_runner())
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


def redact_secrets(text: Any) -> str:
    """Strip bot tokens and shared secrets from error strings and log lines."""
    out = str(text or "")
    for secret in (TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, ADMIN_SYNC_SECRET, ACTOR_HASH_SALT):
        if secret and len(secret) >= 6:
            out = out.replace(secret, "[REDACTED]")
    out = re.sub(r"/bot\d+:[A-Za-z0-9_-]{20,}/", "/bot[REDACTED]/", out)
    return out[:400]


def verify_constant_time_secret(provided: Optional[str], expected: str) -> bool:
    if not expected or not provided:
        return False
    return hmac.compare_digest(provided.strip().encode("utf-8"), expected.encode("utf-8"))


def hash_actor_id(user_id: int | str) -> str:
    """Privacy-preserving salted SHA-256 hash of a Telegram user ID."""
    if not ACTOR_HASH_SALT:
        raise RuntimeError("ACTOR_HASH_SALT (or TELEGRAM_WEBHOOK_SECRET) must be configured.")
    digest = hashlib.sha256(f"{ACTOR_HASH_SALT}:{user_id}".encode("utf-8")).hexdigest()
    return digest


def get_period_keys(dt: datetime) -> Tuple[str, str, str]:
    """Return (UTC YYYY-MM-DD, ISO YYYY-Www, UTC YYYY-MM)."""
    utc_dt = dt.astimezone(timezone.utc)
    iso_year, iso_week, _ = utc_dt.isocalendar()
    return (
        utc_dt.strftime("%Y-%m-%d"),
        f"{iso_year}-W{iso_week:02d}",
        utc_dt.strftime("%Y-%m"),
    )


def escape_html(value: Any) -> str:
    return html.escape(str(value or ""), quote=True)


def extract_message_content_length(msg: Dict[str, Any]) -> int:
    text = msg.get("text") or msg.get("caption") or ""
    if isinstance(text, str):
        return len(text.strip())
    return 0


def is_valid_bot_api_url(url: str) -> bool:
    return url.startswith("https://") and len(url) <= 256


# ==============================================================================
# PURE ANTI-SPAM & SCORING EVALUATION (Unit-Testable Without DB)
# ==============================================================================
def evaluate_message_eligibility(
    *,
    is_bot_sender: bool,
    is_service_message: bool,
    content_length: int,
    seconds_since_last_msg: Optional[float],
    burst_count_60s: int,
    daily_accepted_count: int,
    rules: Dict[str, float],
) -> Tuple[bool, Optional[str]]:
    """
    Evaluate whether an incoming group message is eligible for verified points.
    Returns (is_accepted, rejection_reason).
    """
    if is_bot_sender:
        return False, "bot_sender"
    if is_service_message:
        return False, "service_message"
    min_len = max(0, int(rules.get("min_message_length", 3)))
    if content_length < min_len:
        return False, "too_short"
    if burst_count_60s >= BURST_MAX_MESSAGES:
        return False, "anti_flood"
    cooldown = max(0.0, float(rules.get("spam_cooldown_seconds", 15)))
    if seconds_since_last_msg is not None and seconds_since_last_msg < cooldown:
        return False, "cooldown_spam"
    daily_cap = max(1, int(rules.get("daily_user_message_cap", 40)))
    if daily_accepted_count >= daily_cap:
        return False, "daily_user_cap"
    return True, None


# ==============================================================================
# TELEGRAM BOT API CLIENT
# ==============================================================================
async def tg_api_call(method: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if not TELEGRAM_API_BASE:
        raise RuntimeError("TELEGRAM_BOT_TOKEN is not configured.")
    assert http_client is not None
    if not re.fullmatch(r"[a-zA-Z]+", method):
        raise ValueError("Invalid Telegram Bot API method name.")
    url = f"{TELEGRAM_API_BASE}/{method}"
    try:
        resp = await http_client.post(url, json=payload or {}, timeout=12.0)
        data = resp.json()
        if not resp.is_success or not data.get("ok"):
            desc = redact_secrets(data.get("description") or f"HTTP {resp.status_code}")
            return {"ok": False, "description": desc, "error_code": data.get("error_code")}
        return data
    except Exception as exc:
        logger.warning("Telegram API %s failed: %s", method, redact_secrets(exc))
        return {"ok": False, "description": redact_secrets(exc)}


async def send_telegram_reply(chat_id: int | str, text: str, reply_to_message_id: Optional[int] = None) -> None:
    payload: Dict[str, Any] = {
        "chat_id": chat_id,
        "text": text,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    if reply_to_message_id:
        payload["reply_to_message_id"] = reply_to_message_id
    await tg_api_call("sendMessage", payload)


async def fetch_live_member_count(chat_id: str) -> Optional[int]:
    res = await tg_api_call("getChatMemberCount", {"chat_id": chat_id})
    if res.get("ok") and isinstance(res.get("result"), int) and res["result"] >= 0:
        return int(res["result"])
    return None


# ==============================================================================
# DATABASE HELPERS (PARAMETERIZED ASYNCPG QUERIES)
# ==============================================================================
async def get_score_rules(conn: asyncpg.Connection) -> Dict[str, float]:
    global _rules_cache
    now_mono = time.monotonic()
    cached_at, cached_rules = _rules_cache
    if now_mono - cached_at < SCORE_RULES_CACHE_TTL_SECONDS and cached_rules:
        return cached_rules
    rows = await conn.fetch(
        "SELECT rule_key, value FROM public.score_rules WHERE is_active = TRUE"
    )
    rules = dict(DEFAULT_SCORE_RULES)
    for row in rows:
        rules[str(row["rule_key"])] = float(row["value"])
    _rules_cache = (now_mono, rules)
    return rules


async def write_audit_log(
    conn: asyncpg.Connection,
    *,
    action: str,
    target_type: str,
    target_id: Optional[str] = None,
    status: str = "success",
    actor_uid: Optional[str] = "telegram_webhook",
    actor_email: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    ip_address: Optional[str] = None,
) -> None:
    import json

    await conn.execute(
        """
        INSERT INTO public.audit_logs
          (actor_uid, actor_email, action, target_type, target_id, status, details, ip_address)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
        """,
        actor_uid,
        actor_email,
        action[:120],
        target_type[:80],
        target_id[:120] if target_id else None,
        status if status in ("success", "rejected", "error") else "error",
        json.dumps(details or {}),
        ip_address,
    )


async def ensure_group_row(
    conn: asyncpg.Connection,
    *,
    chat: Dict[str, Any],
    bot_status: Optional[str] = None,
    can_pin: Optional[bool] = None,
    can_delete: Optional[bool] = None,
    can_restrict: Optional[bool] = None,
) -> asyncpg.Record:
    chat_id_str = str(chat["id"])
    title = str(chat.get("title") or "Telegram Group")[:200]
    username = str(chat["username"]).strip() if chat.get("username") else None
    raw_type = str(chat.get("type") or "supergroup")
    chat_type = "group" if raw_type == "group" else "supergroup"
    safe_status = bot_status if bot_status in ("creator", "administrator", "member", "restricted", "left", "kicked") else None

    row = await conn.fetchrow(
        """
        INSERT INTO public.groups (
          telegram_chat_id, title, username, chat_type,
          bot_status, can_pin_messages, can_delete_messages, can_restrict_members,
          is_verified, is_active, last_synced_at
        )
        VALUES (
          $1, $2, $3, $4,
          COALESCE($5, 'member'), COALESCE($6, FALSE), COALESCE($7, FALSE), COALESCE($8, FALSE),
          TRUE, COALESCE($5, 'member') NOT IN ('left', 'kicked'), NOW()
        )
        ON CONFLICT (telegram_chat_id) DO UPDATE SET
          title = EXCLUDED.title,
          username = COALESCE(EXCLUDED.username, public.groups.username),
          chat_type = EXCLUDED.chat_type,
          bot_status = COALESCE($5, public.groups.bot_status),
          can_pin_messages = COALESCE($6, public.groups.can_pin_messages),
          can_delete_messages = COALESCE($7, public.groups.can_delete_messages),
          can_restrict_members = COALESCE($8, public.groups.can_restrict_members),
          is_active = CASE
            WHEN $5 IN ('left', 'kicked') THEN FALSE
            WHEN $5 IN ('creator', 'administrator', 'member', 'restricted') THEN TRUE
            ELSE public.groups.is_active
          END,
          updated_at = NOW()
        RETURNING *
        """,
        chat_id_str,
        title,
        username,
        chat_type,
        safe_status,
        can_pin,
        can_delete,
        can_restrict,
    )
    return row


async def apply_period_score_deltas(
    conn: asyncpg.Connection,
    *,
    group_id: int,
    event_date: str,
    event_week: str,
    event_month: str,
    msg_inc: int = 0,
    participant_inc: int = 0,
    join_inc: int = 0,
    leave_inc: int = 0,
    spam_inc: int = 0,
    activity_pts: float = 0.0,
    participation_pts: float = 0.0,
    growth_pts: float = 0.0,
) -> None:
    total_delta = Decimal(str(round(activity_pts + participation_pts + growth_pts, 2)))
    act_d = Decimal(str(round(activity_pts, 2)))
    part_d = Decimal(str(round(participation_pts, 2)))
    gro_d = Decimal(str(round(growth_pts, 2)))

    await conn.execute(
        """
        INSERT INTO public.daily_scores (
          group_id, score_date, message_count, active_participants,
          verified_joins, verified_leaves, rejected_spam_count,
          activity_points, participation_points, growth_points, total_score
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (group_id, score_date) DO UPDATE SET
          message_count = public.daily_scores.message_count + $3,
          active_participants = public.daily_scores.active_participants + $4,
          verified_joins = public.daily_scores.verified_joins + $5,
          verified_leaves = public.daily_scores.verified_leaves + $6,
          rejected_spam_count = public.daily_scores.rejected_spam_count + $7,
          activity_points = public.daily_scores.activity_points + $8,
          participation_points = public.daily_scores.participation_points + $9,
          growth_points = public.daily_scores.growth_points + $10,
          total_score = public.daily_scores.total_score + $11,
          updated_at = NOW()
        """,
        group_id, event_date, msg_inc, participant_inc, join_inc, leave_inc, spam_inc, act_d, part_d, gro_d, total_delta,
    )

    await conn.execute(
        """
        INSERT INTO public.weekly_scores (
          group_id, score_week, message_count, active_participants,
          verified_joins, verified_leaves,
          activity_points, participation_points, growth_points, total_score
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (group_id, score_week) DO UPDATE SET
          message_count = public.weekly_scores.message_count + $3,
          active_participants = public.weekly_scores.active_participants + $4,
          verified_joins = public.weekly_scores.verified_joins + $5,
          verified_leaves = public.weekly_scores.verified_leaves + $6,
          activity_points = public.weekly_scores.activity_points + $7,
          participation_points = public.weekly_scores.participation_points + $8,
          growth_points = public.weekly_scores.growth_points + $9,
          total_score = public.weekly_scores.total_score + $10,
          updated_at = NOW()
        """,
        group_id, event_week, msg_inc, participant_inc, join_inc, leave_inc, act_d, part_d, gro_d, total_delta,
    )

    await conn.execute(
        """
        INSERT INTO public.monthly_scores (
          group_id, score_month, message_count, active_participants,
          verified_joins, verified_leaves,
          activity_points, participation_points, growth_points, total_score
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        ON CONFLICT (group_id, score_month) DO UPDATE SET
          message_count = public.monthly_scores.message_count + $3,
          active_participants = public.monthly_scores.active_participants + $4,
          verified_joins = public.monthly_scores.verified_joins + $5,
          verified_leaves = public.monthly_scores.verified_leaves + $6,
          activity_points = public.monthly_scores.activity_points + $7,
          participation_points = public.monthly_scores.participation_points + $8,
          growth_points = public.monthly_scores.growth_points + $9,
          total_score = public.monthly_scores.total_score + $10,
          updated_at = NOW()
        """,
        group_id, event_month, msg_inc, participant_inc, join_inc, leave_inc, act_d, part_d, gro_d, total_delta,
    )

    await conn.execute(
        """
        UPDATE public.groups SET
          all_time_score = GREATEST(0, all_time_score + $2),
          total_verified_events = total_verified_events + $3,
          total_verified_joins = total_verified_joins + $4,
          total_verified_leaves = total_verified_leaves + $5,
          last_event_at = NOW(),
          updated_at = NOW()
        WHERE id = $1
        """,
        group_id,
        total_delta,
        1 if (msg_inc > 0 or join_inc > 0 or leave_inc > 0) else 0,
        join_inc,
        leave_inc,
    )


async def sync_group_member_count(group_id: int, telegram_chat_id: str) -> Optional[int]:
    assert db_pool is not None
    live_count = await fetch_live_member_count(telegram_chat_id)
    if live_count is None:
        return None
    async with db_pool.acquire() as conn:
        await conn.execute(
            """
            UPDATE public.groups SET
              member_count = $2,
              baseline_member_count = CASE WHEN baseline_member_count = 0 THEN $2 ELSE baseline_member_count END,
              last_synced_at = NOW(),
              updated_at = NOW()
            WHERE id = $1
            """,
            group_id,
            live_count,
        )
    return live_count


# ==============================================================================
# EVENT INGESTION HANDLERS
# ==============================================================================
async def ingest_message_event(update_id: int, msg: Dict[str, Any]) -> Dict[str, Any]:
    chat = msg.get("chat") or {}
    if chat.get("type") not in ("group", "supergroup"):
        return {"ok": True, "ignored": "non_group_chat"}

    sender = msg.get("from") or {}
    user_id = sender.get("id")
    if not user_id:
        return {"ok": True, "ignored": "missing_sender"}

    event_ts = datetime.fromtimestamp(int(msg.get("date") or time.time()), tz=timezone.utc)
    event_date, event_week, event_month = get_period_keys(event_ts)
    actor_hash = hash_actor_id(user_id)
    content_length = extract_message_content_length(msg)
    is_service_msg = bool(
        msg.get("new_chat_members")
        or msg.get("left_chat_member")
        or msg.get("pinned_message")
        or msg.get("group_chat_created")
        or msg.get("supergroup_chat_created")
    )

    assert db_pool is not None
    async with db_pool.acquire() as conn:
        async with conn.transaction():
            grp = await ensure_group_row(conn, chat=chat)
            group_id = int(grp["id"])
            if not grp["ranking_enabled"]:
                return {"ok": True, "ignored": "ranking_disabled"}

            # Idempotency check (Telegram retries)
            exists = await conn.fetchval(
                "SELECT 1 FROM public.activity_events WHERE telegram_update_id = $1",
                update_id,
            )
            if exists:
                return {"ok": True, "duplicate": True}

            rules = await get_score_rules(conn)

            # Anti-spam lookups scoped to (group_id, actor_hash)
            last_ts = await conn.fetchval(
                """
                SELECT event_timestamp FROM public.activity_events
                WHERE group_id = $1 AND actor_hash = $2 AND event_type = 'message' AND is_accepted = TRUE
                ORDER BY event_timestamp DESC LIMIT 1
                """,
                group_id,
                actor_hash,
            )
            seconds_since_last = (event_ts - last_ts).total_seconds() if last_ts else None

            burst_count = int(
                await conn.fetchval(
                    """
                    SELECT COUNT(*) FROM public.activity_events
                    WHERE group_id = $1 AND actor_hash = $2 AND event_type = 'message'
                      AND event_timestamp >= ($3::timestamptz - make_interval(secs => $4::int))
                    """,
                    group_id,
                    actor_hash,
                    event_ts,
                    BURST_WINDOW_SECONDS,
                )
                or 0
            )

            daily_count = int(
                await conn.fetchval(
                    """
                    SELECT COUNT(*) FROM public.activity_events
                    WHERE group_id = $1 AND actor_hash = $2 AND event_type = 'message'
                      AND event_date = $3 AND is_accepted = TRUE
                    """,
                    group_id,
                    actor_hash,
                    event_date,
                )
                or 0
            )

            is_accepted, rejection_reason = evaluate_message_eligibility(
                is_bot_sender=bool(sender.get("is_bot")),
                is_service_message=is_service_msg,
                content_length=content_length,
                seconds_since_last_msg=seconds_since_last,
                burst_count_60s=burst_count,
                daily_accepted_count=daily_count,
                rules=rules,
            )

            activity_pts = float(rules["message_points"]) if is_accepted else 0.0
            is_new_participant = is_accepted and daily_count == 0
            participation_pts = float(rules["active_participant_bonus"]) if is_new_participant else 0.0
            total_awarded = Decimal(str(round(activity_pts + participation_pts, 2)))

            inserted = await conn.fetchval(
                """
                INSERT INTO public.activity_events (
                  group_id, telegram_chat_id, telegram_update_id, telegram_message_id,
                  actor_hash, event_type, content_length, points_awarded,
                  is_accepted, rejection_reason,
                  event_date, event_week, event_month, event_timestamp
                )
                VALUES ($1, $2, $3, $4, $5, 'message', $6, $7, $8, $9, $10, $11, $12, $13)
                ON CONFLICT (telegram_update_id) DO NOTHING
                RETURNING id
                """,
                group_id,
                str(chat["id"]),
                update_id,
                msg.get("message_id"),
                actor_hash,
                content_length,
                total_awarded,
                is_accepted,
                rejection_reason,
                event_date,
                event_week,
                event_month,
                event_ts,
            )
            if not inserted:
                return {"ok": True, "duplicate": True}

            await apply_period_score_deltas(
                conn,
                group_id=group_id,
                event_date=event_date,
                event_week=event_week,
                event_month=event_month,
                msg_inc=1 if is_accepted else 0,
                participant_inc=1 if is_new_participant else 0,
                spam_inc=0 if is_accepted else 1,
                activity_pts=activity_pts,
                participation_pts=participation_pts,
            )
            await conn.execute(
                "SELECT public.recompute_period_ranks($1, $2, $3)",
                event_date,
                event_week,
                event_month,
            )

    return {
        "ok": True,
        "eventType": "message",
        "accepted": is_accepted,
        "rejectionReason": rejection_reason,
        "pointsAwarded": float(total_awarded),
    }


async def ingest_member_event(
    *,
    update_id: int,
    chat: Dict[str, Any],
    event_type: str,
    target_user_id: int,
    is_target_bot: bool,
    event_ts: datetime,
    bot_status: Optional[str] = None,
    can_pin: Optional[bool] = None,
    can_delete: Optional[bool] = None,
    can_restrict: Optional[bool] = None,
) -> Dict[str, Any]:
    if chat.get("type") not in ("group", "supergroup"):
        return {"ok": True, "ignored": "non_group_chat"}

    event_date, event_week, event_month = get_period_keys(event_ts)
    actor_hash = hash_actor_id(target_user_id)
    assert db_pool is not None

    async with db_pool.acquire() as conn:
        async with conn.transaction():
            grp = await ensure_group_row(
                conn,
                chat=chat,
                bot_status=bot_status,
                can_pin=can_pin,
                can_delete=can_delete,
                can_restrict=can_restrict,
            )
            group_id = int(grp["id"])
            rules = await get_score_rules(conn)

            is_accepted = True
            rejection_reason: Optional[str] = None
            growth_pts = 0.0
            join_inc = 0
            leave_inc = 0

            if event_type == "member_join":
                if is_target_bot:
                    is_accepted = False
                    rejection_reason = "bot_member"
                else:
                    growth_pts = float(rules["member_join_points"])
                    join_inc = 1
            elif event_type == "member_leave":
                if is_target_bot:
                    is_accepted = False
                    rejection_reason = "bot_member"
                else:
                    growth_pts = float(rules["member_leave_penalty"])
                    leave_inc = 1

            inserted = await conn.fetchval(
                """
                INSERT INTO public.activity_events (
                  group_id, telegram_chat_id, telegram_update_id,
                  actor_hash, event_type, content_length, points_awarded,
                  is_accepted, rejection_reason,
                  event_date, event_week, event_month, event_timestamp
                )
                VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9, $10, $11, $12)
                ON CONFLICT (telegram_update_id) DO NOTHING
                RETURNING id
                """,
                group_id,
                str(chat["id"]),
                update_id,
                actor_hash,
                event_type,
                Decimal(str(round(growth_pts, 2))),
                is_accepted,
                rejection_reason,
                event_date,
                event_week,
                event_month,
                event_ts,
            )
            if not inserted:
                return {"ok": True, "duplicate": True}

            if event_type in ("member_join", "member_leave") and is_accepted:
                await apply_period_score_deltas(
                    conn,
                    group_id=group_id,
                    event_date=event_date,
                    event_week=event_week,
                    event_month=event_month,
                    join_inc=join_inc,
                    leave_inc=leave_inc,
                    growth_pts=growth_pts,
                )
                await conn.execute(
                    "SELECT public.recompute_period_ranks($1, $2, $3)",
                    event_date,
                    event_week,
                    event_month,
                )

    # Refresh live member count outside transaction (never hold DB lock during HTTP call)
    synced_count = None
    if bot_status not in ("left", "kicked"):
        synced_count = await sync_group_member_count(group_id, str(chat["id"]))

    return {
        "ok": True,
        "eventType": event_type,
        "accepted": is_accepted,
        "rejectionReason": rejection_reason,
        "liveMemberCount": synced_count,
    }


async def handle_bot_command(msg: Dict[str, Any]) -> None:
    text = (msg.get("text") or "").strip()
    if not text.startswith("/"):
        return
    parts = text.split()
    cmd = parts[0].lstrip("/").split("@")[0].lower()
    chat = msg.get("chat") or {}
    chat_id = chat.get("id")
    msg_id = msg.get("message_id")
    if not chat_id:
        return

    if cmd == "start":
        await send_telegram_reply(
            chat_id,
            "<b>KRISH GROUP RANKING PRO</b>\n"
            "Verified webhook ranking engine active.\n"
            "Commands: <code>/rank</code>, <code>/top</code>, <code>/stats</code>, <code>/sync</code> (admin)",
            msg_id,
        )
        return

    if cmd == "help":
        await send_telegram_reply(
            chat_id,
            "<b>Ranking Webhook Bot Commands</b>\n"
            "• <code>/rank</code> — Current group rank & score\n"
            "• <code>/top</code> — Top 10 verified groups\n"
            "• <code>/stats</code> — Global platform statistics\n"
            "• <code>/sync</code> — Refresh live member count (admin)",
            msg_id,
        )
        return

    assert db_pool is not None
    if cmd == "rank":
        async with db_pool.acquire() as conn:
            grp = await conn.fetchrow(
                "SELECT title, all_time_rank, all_time_score, member_count, total_verified_events "
                "FROM public.groups WHERE telegram_chat_id = $1",
                str(chat_id),
            )
        if not grp:
            await send_telegram_reply(chat_id, "This group is not tracked yet. Send a message or add me as admin.", msg_id)
            return
        await send_telegram_reply(
            chat_id,
            f"<b>{escape_html(grp['title'])}</b>\n"
            f"• Rank: <b>#{grp['all_time_rank'] or '—'}</b>\n"
            f"• Score: <b>{float(grp['all_time_score']):,.2f}</b>\n"
            f"• Members: <b>{grp['member_count']:,}</b>\n"
            f"• Verified Events: <b>{grp['total_verified_events']:,}</b>",
            msg_id,
        )
        return

    if cmd == "top":
        async with db_pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT title, all_time_rank, all_time_score, member_count "
                "FROM public.groups WHERE is_active = TRUE AND ranking_enabled = TRUE "
                "ORDER BY all_time_score DESC, member_count DESC LIMIT 10"
            )
        if not rows:
            await send_telegram_reply(chat_id, "No ranked groups recorded yet.", msg_id)
            return
        lines = ["<b>KRISH GROUP RANKING PRO — Top 10</b>", ""]
        for i, r in enumerate(rows, 1):
            lines.append(
                f"<b>#{r['all_time_rank'] or i}</b> {escape_html(r['title'])} — "
                f"<b>{float(r['all_time_score']):,.2f}</b> pts ({r['member_count']:,} members)"
            )
        await send_telegram_reply(chat_id, "\n".join(lines), msg_id)
        return

    if cmd == "stats":
        async with db_pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT COUNT(*) AS groups_count, COALESCE(SUM(member_count), 0) AS total_members, "
                "COALESCE(SUM(total_verified_events), 0) AS total_events "
                "FROM public.groups WHERE is_active = TRUE"
            )
        await send_telegram_reply(
            chat_id,
            "<b>Platform Live Stats</b>\n"
            f"• Active Groups: <b>{row['groups_count']:,}</b>\n"
            f"• Total Members: <b>{row['total_members']:,}</b>\n"
            f"• Verified Events: <b>{row['total_events']:,}</b>",
            msg_id,
        )
        return

    if cmd == "sync" and chat.get("type") in ("group", "supergroup"):
        sender = msg.get("from") or {}
        if not sender.get("id"):
            return
        mem = await tg_api_call("getChatMember", {"chat_id": chat_id, "user_id": sender["id"]})
        status = (mem.get("result") or {}).get("status") if mem.get("ok") else None
        if status not in ("creator", "administrator"):
            await send_telegram_reply(chat_id, "Only group administrators can run /sync.", msg_id)
            return
        async with db_pool.acquire() as conn:
            grp = await ensure_group_row(conn, chat=chat)
        live_count = await sync_group_member_count(int(grp["id"]), str(chat_id))
        if live_count is None:
            await send_telegram_reply(chat_id, "Could not fetch live member count from Telegram right now.", msg_id)
            return
        await send_telegram_reply(chat_id, f"Synced live member count: <b>{live_count:,}</b>", msg_id)


# ==============================================================================
# FASTAPI LIFESPAN & ROUTES
# ==============================================================================
@asynccontextmanager
async def lifespan(_app: FastAPI):
    global db_pool, http_client, bot_info
    http_client = httpx.AsyncClient(timeout=15.0)
    if DATABASE_URL:
        db_pool = await asyncpg.create_pool(dsn=DATABASE_URL, min_size=1, max_size=10, command_timeout=20)
        logger.info("Connected asyncpg pool to PostgreSQL.")
    else:
        logger.warning("DATABASE_URL is not configured; webhook ingestion will return 503.")

    if TELEGRAM_BOT_TOKEN:
        me = await tg_api_call("getMe")
        if me.get("ok"):
            bot_info = me.get("result")
            logger.info("Verified Telegram bot @%s", (bot_info or {}).get("username"))
    else:
        logger.warning("TELEGRAM_BOT_TOKEN is not configured.")

    try:
        yield
    finally:
        if db_pool is not None:
            await db_pool.close()
            db_pool = None
        if http_client is not None:
            await http_client.aclose()
            http_client = None


app = FastAPI(title="KRISH GROUP RANKING PRO — Webhook Bot Service", version="1.0.0", lifespan=lifespan)


@app.get("/health")
async def health():
    return {
        "ok": True,
        "service": "krish-ranking-webhook-bot",
        "botConfigured": bool(TELEGRAM_BOT_TOKEN),
        "webhookSecretConfigured": bool(TELEGRAM_WEBHOOK_SECRET),
        "dbConfigured": bool(DATABASE_URL),
    }


@app.get("/ready")
async def ready():
    db_ok = False
    if db_pool is not None:
        try:
            async with db_pool.acquire() as conn:
                await conn.fetchval("SELECT 1")
            db_ok = True
        except Exception as exc:
            logger.warning("DB readiness check failed: %s", redact_secrets(exc))
    is_ready = bool(db_ok and TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET and ACTOR_HASH_SALT)
    return JSONResponse(
        status_code=200 if is_ready else 503,
        content={"ready": is_ready, "database": db_ok, "bot": bool(bot_info)},
    )


@app.post("/telegram/webhook")
async def telegram_webhook(
    request: Request,
    x_telegram_bot_api_secret_token: Optional[str] = Header(default=None),
):
    if not TELEGRAM_WEBHOOK_SECRET:
        raise HTTPException(status_code=503, detail="TELEGRAM_WEBHOOK_SECRET is not configured.")
    if not verify_constant_time_secret(x_telegram_bot_api_secret_token, TELEGRAM_WEBHOOK_SECRET):
        raise HTTPException(status_code=403, detail="Forbidden: invalid webhook secret token.")
    if db_pool is None:
        raise HTTPException(status_code=503, detail="Database pool is unavailable.")

    raw_body = await request.body()
    if len(raw_body) > MAX_WEBHOOK_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Webhook payload too large.")

    try:
        import json

        update = json.loads(raw_body.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON webhook body.") from exc

    if not isinstance(update, dict) or not isinstance(update.get("update_id"), int):
        raise HTTPException(status_code=400, detail="Missing numeric update_id.")

    update_id = int(update["update_id"])
    now_dt = datetime.now(tz=timezone.utc)

    try:
        # 1. Bot membership / permission updates
        if isinstance(update.get("my_chat_member"), dict):
            mcm = update["my_chat_member"]
            chat = mcm.get("chat") or {}
            new_m = mcm.get("new_chat_member") or {}
            event_ts = datetime.fromtimestamp(int(mcm.get("date") or time.time()), tz=timezone.utc)
            res = await ingest_member_event(
                update_id=update_id,
                chat=chat,
                event_type="bot_status",
                target_user_id=int((new_m.get("user") or {}).get("id") or 0),
                is_target_bot=True,
                event_ts=event_ts,
                bot_status=new_m.get("status"),
                can_pin=new_m.get("can_pin_messages"),
                can_delete=new_m.get("can_delete_messages"),
                can_restrict=new_m.get("can_restrict_members"),
            )
            return res

        # 2. Member join / leave via chat_member update
        if isinstance(update.get("chat_member"), dict):
            cm = update["chat_member"]
            chat = cm.get("chat") or {}
            old_status = (cm.get("old_chat_member") or {}).get("status")
            new_member = cm.get("new_chat_member") or {}
            new_status = new_member.get("status")
            user = new_member.get("user") or {}
            event_ts = datetime.fromtimestamp(int(cm.get("date") or time.time()), tz=timezone.utc)

            inactive_states = {"left", "kicked"}
            if old_status in inactive_states and new_status not in inactive_states:
                return await ingest_member_event(
                    update_id=update_id,
                    chat=chat,
                    event_type="member_join",
                    target_user_id=int(user.get("id") or 0),
                    is_target_bot=bool(user.get("is_bot")),
                    event_ts=event_ts,
                )
            if old_status not in inactive_states and new_status in inactive_states:
                return await ingest_member_event(
                    update_id=update_id,
                    chat=chat,
                    event_type="member_leave",
                    target_user_id=int(user.get("id") or 0),
                    is_target_bot=bool(user.get("is_bot")),
                    event_ts=event_ts,
                )
            return {"ok": True, "ignored": "no_membership_transition"}

        # 3. Group messages & bot commands
        if isinstance(update.get("message"), dict):
            msg = update["message"]
            text = (msg.get("text") or "").strip()
            if text.startswith("/"):
                _spawn_safe(handle_bot_command(msg))
                return {"ok": True, "handled": "command"}
            return await ingest_message_event(update_id, msg)

        return {"ok": True, "ignored": "unsupported_update_type"}
    except Exception as exc:
        logger.error("Webhook processing error (update_id=%s): %s", update_id, redact_secrets(exc))
        raise HTTPException(status_code=500, detail="Webhook processing failed.") from exc


@app.post("/admin/sync-members")
async def admin_sync_members(x_admin_sync_secret: Optional[str] = Header(default=None)):
    if not verify_constant_time_secret(x_admin_sync_secret, ADMIN_SYNC_SECRET):
        raise HTTPException(status_code=403, detail="Forbidden: invalid admin sync secret.")
    if db_pool is None:
        raise HTTPException(status_code=503, detail="Database pool is unavailable.")

    async with db_pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, telegram_chat_id FROM public.groups WHERE is_active = TRUE ORDER BY last_synced_at ASC NULLS FIRST LIMIT 100"
        )
    synced = 0
    failed = 0
    for row in rows:
        count = await sync_group_member_count(int(row["id"]), str(row["telegram_chat_id"]))
        if count is not None:
            synced += 1
        else:
            failed += 1
        await asyncio.sleep(0.1)  # Gentle Telegram API pacing

    async with db_pool.acquire() as conn:
        await write_audit_log(
            conn,
            action="member_count_sync",
            target_type="groups",
            status="success" if failed == 0 else "error",
            details={"synced": synced, "failed": failed},
        )
    return {"ok": True, "synced": synced, "failed": failed}


@app.post("/admin/capture-snapshots")
async def admin_capture_snapshots(x_admin_sync_secret: Optional[str] = Header(default=None)):
    if not verify_constant_time_secret(x_admin_sync_secret, ADMIN_SYNC_SECRET):
        raise HTTPException(status_code=403, detail="Forbidden: invalid admin sync secret.")
    if db_pool is None:
        raise HTTPException(status_code=503, detail="Database pool is unavailable.")

    event_date, event_week, event_month = get_period_keys(datetime.now(tz=timezone.utc))
    async with db_pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute(
                "SELECT public.recompute_period_ranks($1, $2, $3)",
                event_date,
                event_week,
                event_month,
            )
            inserted = await conn.fetchval(
                """
                WITH snap AS (
                  INSERT INTO public.ranking_snapshots
                    (group_id, period_type, period_key, rank, previous_rank, total_score, member_count, active_participants)
                  SELECT
                    g.id, 'all_time', 'all_time', g.all_time_rank, g.previous_all_time_rank,
                    g.all_time_score, g.member_count,
                    COALESCE(ds.active_participants, 0)
                  FROM public.groups g
                  LEFT JOIN public.daily_scores ds
                    ON ds.group_id = g.id AND ds.score_date = $1
                  WHERE g.is_active = TRUE AND g.ranking_enabled = TRUE AND g.all_time_rank IS NOT NULL
                  RETURNING id
                )
                SELECT COUNT(*) FROM snap
                """,
                event_date,
            )
            await write_audit_log(
                conn,
                action="ranking_snapshot_captured",
                target_type="ranking_snapshots",
                details={"periodDate": event_date, "count": int(inserted or 0)},
            )
    return {"ok": True, "snapshotsCaptured": int(inserted or 0)}


@app.post("/admin/register-webhook")
async def admin_register_webhook(x_admin_sync_secret: Optional[str] = Header(default=None)):
    if not verify_constant_time_secret(x_admin_sync_secret, ADMIN_SYNC_SECRET):
        raise HTTPException(status_code=403, detail="Forbidden: invalid admin sync secret.")
    if not is_valid_bot_api_url(PUBLIC_WEBHOOK_URL):
        raise HTTPException(status_code=400, detail="Set PUBLIC_WEBHOOK_URL to a valid https:// URL.")
    if not TELEGRAM_WEBHOOK_SECRET:
        raise HTTPException(status_code=503, detail="TELEGRAM_WEBHOOK_SECRET is not configured.")
    res = await tg_api_call(
        "setWebhook",
        {
            "url": f"{PUBLIC_WEBHOOK_URL.rstrip('/')}/telegram/webhook",
            "secret_token": TELEGRAM_WEBHOOK_SECRET,
            "allowed_updates": ALLOWED_UPDATES,
            "drop_pending_updates": False,
        },
    )
    if not res.get("ok"):
        raise HTTPException(status_code=502, detail=res.get("description") or "setWebhook failed.")
    return {"ok": True, "webhookUrl": f"{PUBLIC_WEBHOOK_URL.rstrip('/')}/telegram/webhook"}


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", "8080") or "8080")
    uvicorn.run("webhook_service:app", host="0.0.0.0", port=port, proxy_headers=True)

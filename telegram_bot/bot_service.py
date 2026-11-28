"""
KRISH GROUP RANKING PRO — Python Telegram Bot API Service

Production webhook receiver, command handler, and Telegram Bot API verifier built with FastAPI + httpx.
- Keeps TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET strictly server-side.
- Verifies X-Telegram-Bot-Api-Secret-Token via constant-time comparison.
- Supports /start, /help, /rank, /top, and /stats with real database-backed responses.
- Prevents duplicate update_id processing and never acknowledges failed updates with HTTP 200.
- Logs incoming updates, command handling, Telegram API errors, and backend/database errors.
- Zero mock data, zero simulated traffic.
"""

from collections import OrderedDict
import hashlib
import hmac
import html
import logging
import os
import re
from typing import Any, Dict, List, Optional, Tuple

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Request

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("krish-telegram-bot")

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_WEBHOOK_SECRET = os.getenv("TELEGRAM_WEBHOOK_SECRET", "").strip()
BACKEND_WEBHOOK_FORWARD_URL = os.getenv("BACKEND_WEBHOOK_FORWARD_URL", "").strip()
BACKEND_API_BASE_URL = os.getenv("BACKEND_API_BASE_URL", "").strip().rstrip("/")
PUBLIC_BOT_WEBHOOK_URL = os.getenv("PUBLIC_BOT_WEBHOOK_URL", "").strip()
PUBLIC_WEB_URL = os.getenv("PUBLIC_WEB_URL", "").strip().rstrip("/")
STANDALONE_COMMAND_MODE = os.getenv("STANDALONE_COMMAND_MODE", "false").strip().lower() == "true"

TELEGRAM_API_BASE = "https://api.telegram.org"

# Bounded in-memory deduplication cache of successfully processed update_ids
_MAX_PROCESSED_UPDATES = 5000
_processed_update_ids: "OrderedDict[int, bool]" = OrderedDict()

_COMMAND_REGEX = re.compile(r"^/([a-zA-Z0-9_]{1,32})(?:@([a-zA-Z0-9_]{3,64}))?(?:\s+([\s\S]*))?$")

app = FastAPI(
    title="KRISH GROUP RANKING PRO — Telegram Bot Service",
    version="2.0.0",
)


def _require_bot_token() -> str:
    if not TELEGRAM_BOT_TOKEN:
        raise HTTPException(
            status_code=503,
            detail="NOT CONNECTED: TELEGRAM_BOT_TOKEN is not configured on the bot service.",
        )
    return TELEGRAM_BOT_TOKEN


def _verify_secret(incoming: Optional[str]) -> bool:
    if not TELEGRAM_WEBHOOK_SECRET or not incoming:
        return False
    a = hashlib.sha256(incoming.encode("utf-8")).digest()
    b = hashlib.sha256(TELEGRAM_WEBHOOK_SECRET.encode("utf-8")).digest()
    return hmac.compare_digest(a, b)


def _mark_update_processed(update_id: int) -> None:
    _processed_update_ids[update_id] = True
    _processed_update_ids.move_to_end(update_id)
    while len(_processed_update_ids) > _MAX_PROCESSED_UPDATES:
        _processed_update_ids.popitem(last=False)


def parse_command(text: Optional[str]) -> Optional[Tuple[str, Optional[str], str]]:
    """Parse a Telegram slash command into (command, target_bot_username, args)."""
    if not text:
        return None
    trimmed = text.strip()
    if not trimmed.startswith("/"):
        return None
    match = _COMMAND_REGEX.match(trimmed)
    if not match:
        return None
    command = match.group(1).lower()
    target_bot = match.group(2).lower() if match.group(2) else None
    args = (match.group(3) or "").strip()
    return command, target_bot, args


def _derive_backend_api_base() -> Optional[str]:
    if BACKEND_API_BASE_URL:
        return BACKEND_API_BASE_URL
    if BACKEND_WEBHOOK_FORWARD_URL and "/api/telegram/webhook" in BACKEND_WEBHOOK_FORWARD_URL:
        return BACKEND_WEBHOOK_FORWARD_URL.split("/api/telegram/webhook")[0].rstrip("/")
    return None


def _resolve_website_url() -> Optional[str]:
    for candidate in (PUBLIC_WEB_URL, _derive_backend_api_base()):
        if candidate and candidate.startswith("https://"):
            return candidate.rstrip("/")
    return None


async def telegram_api(method: str, payload: Optional[Dict[str, Any]] = None) -> Any:
    token = _require_bot_token()
    url = f"{TELEGRAM_API_BASE}/bot{token}/{method}"
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            if payload is not None:
                resp = await client.post(url, json=payload)
            else:
                resp = await client.get(url)
            data = resp.json()
    except Exception as exc:
        logger.error("Telegram API network error (%s): %s", method, exc)
        raise HTTPException(
            status_code=502,
            detail=f"Telegram API network error ({method}): {exc}",
        ) from exc

    if not data.get("ok"):
        logger.error(
            "Telegram API error (%s): code=%s description=%s",
            method,
            data.get("error_code"),
            data.get("description", "unknown"),
        )
        raise HTTPException(
            status_code=502,
            detail=f"Telegram API error ({method}): {data.get('description', 'unknown')}",
        )
    return data["result"]


async def send_telegram_message(
    chat_id: int,
    text: str,
    reply_to_message_id: Optional[int] = None,
    reply_markup: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "chat_id": chat_id,
        "text": text,
        "parse_mode": "HTML",
        "disable_web_page_preview": True,
    }
    if reply_to_message_id:
        payload["reply_to_message_id"] = reply_to_message_id
        payload["allow_sending_without_reply"] = True
    if reply_markup:
        payload["reply_markup"] = reply_markup

    result = await telegram_api("sendMessage", payload)
    logger.info(
        "Sent Telegram message chat_id=%s message_id=%s",
        chat_id,
        result.get("message_id"),
    )
    return result


async def _fetch_backend_json(path: str) -> Dict[str, Any]:
    base = _derive_backend_api_base()
    if not base:
        raise HTTPException(
            status_code=503,
            detail="BACKEND_API_BASE_URL is not configured for database-backed command replies.",
        )
    url = f"{base}{path}"
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.get(url)
            if resp.status_code >= 400:
                logger.error("Backend API error GET %s -> %s %s", path, resp.status_code, resp.text[:300])
                raise HTTPException(status_code=502, detail=f"Backend API error ({resp.status_code}).")
            return resp.json()
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Backend API request failed GET %s: %s", path, exc)
        raise HTTPException(status_code=502, detail=f"Backend API request failed: {exc}") from exc


async def handle_command_standalone(update: Dict[str, Any]) -> Dict[str, Any]:
    """Handle /start, /help, /rank, /top, /stats directly via Telegram sendMessage + real DB API."""
    message = update.get("message")
    if not isinstance(message, dict):
        return {"handled": False, "reason": "no_message"}

    parsed = parse_command(message.get("text"))
    if not parsed:
        return {"handled": False, "reason": "not_a_command"}

    command, target_bot, args = parsed
    me = await telegram_api("getMe")
    bot_username = (me.get("username") or "").lower()
    if target_bot and bot_username and target_bot != bot_username:
        return {"handled": False, "reason": "command_for_another_bot"}

    chat = message.get("chat") or {}
    chat_id = chat.get("id")
    chat_type = chat.get("type", "private")
    if not isinstance(chat_id, int):
        return {"handled": False, "reason": "invalid_chat_id"}

    reply_to_id = message.get("message_id") if chat_type in ("group", "supergroup") else None
    website_url = _resolve_website_url()

    keyboard_rows: List[List[Dict[str, str]]] = []
    if website_url:
        keyboard_rows.append([{"text": "Open KRISH GROUP RANKING PRO", "url": website_url}])
    if bot_username:
        keyboard_rows.append(
            [{"text": f"Add @{me.get('username')} to a Group", "url": f"https://t.me/{me.get('username')}?startgroup=true"}]
        )
    reply_markup = {"inline_keyboard": keyboard_rows} if keyboard_rows else None

    if command == "start":
        first_name = html.escape((message.get("from") or {}).get("first_name") or "there")
        bot_label = f"@{html.escape(me.get('username'))}" if me.get("username") else "KRISH GROUP RANKING PRO Bot"
        lines = [
            "<b>Welcome to KRISH GROUP RANKING PRO</b>",
            f"Hi {first_name}! {bot_label} tracks verified Telegram group activity, participation, and live global rankings.",
            "",
            "<b>Available Commands:</b>",
            "• <code>/rank</code> — View this group's live rank &amp; verified score",
            "• <code>/top</code> — View Top 10 leaderboard (<code>/top daily</code>, <code>weekly</code>, <code>monthly</code>)",
            "• <code>/stats</code> — View live platform statistics from the database",
            "• <code>/help</code> — Show setup &amp; command guide",
        ]
        if not website_url:
            lines.append("")
            lines.append("<i>Website URL is not configured on the server yet.</i>")
        sent = await send_telegram_message(chat_id, "\n".join(lines), reply_to_id, reply_markup)
        return {"handled": True, "command": "start", "reply_message_id": sent.get("message_id")}

    if command == "help":
        bot_handle = f"@{html.escape(me.get('username'))}" if me.get("username") else "this bot"
        lines = [
            "<b>KRISH GROUP RANKING PRO — Help</b>",
            "",
            "<b>Commands:</b>",
            "• <code>/start</code> — Welcome message &amp; website link",
            "• <code>/rank</code> — Live rank &amp; score for the current registered group",
            "• <code>/top</code> — Top 10 ranked groups (optional: <code>daily</code>, <code>weekly</code>, <code>monthly</code>, <code>all_time</code>)",
            "• <code>/stats</code> — Live verified platform totals",
            "• <code>/help</code> — Show this command guide",
            "",
            f"<b>How to connect a group:</b> Add {bot_handle} to your Telegram group, then register its real Chat ID or @username on the website.",
        ]
        sent = await send_telegram_message(chat_id, "\n".join(lines), reply_to_id, reply_markup)
        return {"handled": True, "command": "help", "reply_message_id": sent.get("message_id")}

    if command in ("top", "leaderboard", "top10", "top20", "top50", "top100"):
        period_arg = (args.split()[0].lower() if args else "all_time")
        period = period_arg if period_arg in ("all_time", "daily", "weekly", "monthly") else "all_time"
        limit = 10
        if command == "top20":
            limit = 20
        elif command == "top50":
            limit = 50
        elif command == "top100":
            limit = 100
        data = await _fetch_backend_json(f"/api/leaderboard?period={period}&limit={limit}")
        entries = data.get("leaderboard") or []
        heading = "Global Leaderboard" if command == "leaderboard" else f"Top {limit}"
        if not entries:
            text = (
                f"<b>KRISH GROUP RANKING PRO — {heading} ({period.replace('_', ' ').title()})</b>\n\n"
                "No registered Telegram groups have recorded verified scores for this period yet."
            )
        else:
            lines = [f"<b>KRISH GROUP RANKING PRO — {heading} ({period.replace('_', ' ').title()})</b>", ""]
            for idx, entry in enumerate(entries[:20], start=1):
                rank_num = entry.get("rank") or idx
                title = html.escape(str(entry.get("title") or "Untitled Group"))
                uname = f" (@{html.escape(str(entry['username']))})" if entry.get("username") else ""
                score = float(entry.get("score") or 0)
                members = int(entry.get("memberCount") or 0)
                lines.append(f"<b>#{rank_num}</b> {title}{uname} — <b>{score:.1f} pts</b> ({members:,} members)")
            text = "\n".join(lines)
        sent = await send_telegram_message(chat_id, text, reply_to_id, reply_markup)
        return {"handled": True, "command": command, "reply_message_id": sent.get("message_id")}

    if command == "stats":
        dashboard = await _fetch_backend_json("/api/dashboard")
        kpis = dashboard.get("kpis") or {}
        lines = [
            "<b>KRISH GROUP RANKING PRO — Live Database Stats</b>",
            "",
            f"• Registered Active Groups: <b>{int(kpis.get('activeGroups') or 0):,}</b>",
            f"• Total Verified Events: <b>{int(kpis.get('totalVerifiedEvents') or 0):,}</b>",
            f"• Verified Messages Today: <b>{int(kpis.get('todayMessages') or 0):,}</b>",
            f"• Total Tracked Members: <b>{int(kpis.get('totalMembers') or 0):,}</b>",
        ]
        sent = await send_telegram_message(chat_id, "\n".join(lines), reply_to_id, reply_markup)
        return {"handled": True, "command": "stats", "reply_message_id": sent.get("message_id")}

    if command == "rank":
        if chat_type == "private":
            data = await _fetch_backend_json("/api/leaderboard?period=all_time&limit=3")
            entries = data.get("leaderboard") or []
            lines = [
                "<b>Group Rank Lookup</b>",
                "Run <code>/rank</code> inside a registered Telegram group to inspect that group's live rank.",
            ]
            if entries:
                lines.append("")
                lines.append("<b>Current Top 3 Groups:</b>")
                for idx, entry in enumerate(entries, start=1):
                    title = html.escape(str(entry.get("title") or "Untitled Group"))
                    score = float(entry.get("score") or 0)
                    lines.append(f"<b>#{entry.get('rank') or idx}</b> {title} — <b>{score:.1f} pts</b>")
            sent = await send_telegram_message(chat_id, "\n".join(lines), reply_to_id, reply_markup)
            return {"handled": True, "command": "rank", "reply_message_id": sent.get("message_id")}

        data = await _fetch_backend_json("/api/groups")
        matched = next(
            (g for g in (data.get("groups") or []) if str(g.get("telegramChatId")) == str(chat_id)),
            None,
        )
        if not matched:
            text = (
                "<b>Group Not Registered Yet</b>\n\n"
                f"Chat ID: <code>{chat_id}</code>\n"
                "Register this group in KRISH GROUP RANKING PRO to start tracking verified rankings."
            )
        else:
            rank_label = f"#{matched['currentGlobalRank']}" if matched.get("currentGlobalRank") else "Unranked"
            text = "\n".join(
                [
                    f"<b>{html.escape(str(matched.get('title') or 'Registered Group'))}</b>",
                    f"• Global Rank: <b>{rank_label}</b>",
                    f"• All-Time Score: <b>{float(matched.get('allTimeScore') or 0):.1f} pts</b>",
                    f"• Verified Members: <b>{int(matched.get('memberCount') or 0):,}</b>",
                    f"• Verified Events: <b>{int(matched.get('totalVerifiedEvents') or 0):,}</b>",
                ]
            )
        sent = await send_telegram_message(chat_id, text, reply_to_id, reply_markup)
        return {"handled": True, "command": "rank", "reply_message_id": sent.get("message_id")}

    return {"handled": False, "reason": f"unknown_command:{command}"}


@app.get("/health")
async def health() -> Dict[str, Any]:
    token_set = bool(TELEGRAM_BOT_TOKEN)
    secret_set = bool(TELEGRAM_WEBHOOK_SECRET)
    if not token_set:
        return {
            "status": "NOT_CONNECTED",
            "telegram_token_configured": False,
            "webhook_secret_configured": secret_set,
            "bot": None,
        }
    try:
        me = await telegram_api("getMe")
        wh = await telegram_api("getWebhookInfo")
        return {
            "status": "CONNECTED" if (wh.get("url") and secret_set) else "PARTIAL",
            "telegram_token_configured": True,
            "webhook_secret_configured": secret_set,
            "bot": {
                "id": me.get("id"),
                "username": me.get("username"),
                "first_name": me.get("first_name"),
            },
            "webhook_url": wh.get("url") or None,
            "pending_update_count": wh.get("pending_update_count", 0),
            "last_error_message": wh.get("last_error_message"),
            "last_error_date": wh.get("last_error_date"),
        }
    except HTTPException as exc:
        return {
            "status": "NOT_CONNECTED",
            "telegram_token_configured": True,
            "webhook_secret_configured": secret_set,
            "error": exc.detail,
        }


@app.get("/webhook/status")
async def webhook_status() -> Dict[str, Any]:
    """Return full real getMe and getWebhookInfo diagnostics."""
    me = await telegram_api("getMe")
    wh = await telegram_api("getWebhookInfo")
    return {
        "bot": {
            "id": me.get("id"),
            "username": me.get("username"),
            "first_name": me.get("first_name"),
            "can_join_groups": me.get("can_join_groups"),
            "can_read_all_group_messages": me.get("can_read_all_group_messages"),
        },
        "webhook": wh,
        "secret_configured": bool(TELEGRAM_WEBHOOK_SECRET),
        "forward_url_configured": bool(BACKEND_WEBHOOK_FORWARD_URL),
        "standalone_command_mode": STANDALONE_COMMAND_MODE,
    }


@app.post("/webhook/register")
async def register_webhook() -> Dict[str, Any]:
    if not TELEGRAM_WEBHOOK_SECRET:
        raise HTTPException(status_code=400, detail="TELEGRAM_WEBHOOK_SECRET must be set.")
    if not PUBLIC_BOT_WEBHOOK_URL.startswith("https://"):
        raise HTTPException(status_code=400, detail="PUBLIC_BOT_WEBHOOK_URL must be an HTTPS URL.")

    webhook_url = f"{PUBLIC_BOT_WEBHOOK_URL.rstrip('/')}/telegram/webhook"
    result = await telegram_api(
        "setWebhook",
        {
            "url": webhook_url,
            "secret_token": TELEGRAM_WEBHOOK_SECRET,
            "allowed_updates": [
                "message",
                "edited_message",
                "callback_query",
                "chat_member",
                "my_chat_member",
            ],
            "drop_pending_updates": False,
        },
    )
    public_commands = [
        {"command": "start", "description": "Welcome message & open KRISH GROUP RANKING PRO"},
        {"command": "help", "description": "Show categorized bot command guide"},
        {"command": "menu", "description": "Open interactive quick-action menu"},
        {"command": "profile", "description": "View your profile & linked account status"},
        {"command": "leaderboard", "description": "Global group rankings with pagination"},
        {"command": "top", "description": "Top 10 ranked groups (all-time/daily/weekly/monthly)"},
        {"command": "rank", "description": "Show current group's live rank and score"},
        {"command": "myrank", "description": "View rankings for your registered groups"},
        {"command": "stats", "description": "Live verified platform statistics"},
        {"command": "groups", "description": "List verified active Telegram groups"},
        {"command": "channels", "description": "List verified active Telegram channels"},
        {"command": "level", "description": "Group XP level & progression"},
        {"command": "trophy", "description": "Group trophy tier & global podium"},
        {"command": "updates", "description": "Latest platform updates & release notes"},
    ]
    group_commands = [
        {"command": "rank", "description": "Show this group's live rank & score"},
        {"command": "leaderboard", "description": "Global leaderboard with pagination"},
        {"command": "top", "description": "Top 10 ranked groups"},
        {"command": "groupstats", "description": "Detailed verified group statistics"},
        {"command": "growth", "description": "Verified member growth & join trends"},
        {"command": "activity", "description": "Recent verified activity breakdown"},
        {"command": "health", "description": "Group bot permissions & anti-spam health"},
        {"command": "rules", "description": "Display this group's rules"},
        {"command": "level", "description": "View this group's XP & level"},
        {"command": "badges", "description": "View unlocked achievement badges"},
        {"command": "stats", "description": "Live platform statistics"},
        {"command": "help", "description": "Show bot command guide"},
    ]
    group_admin_commands = group_commands + [
        {"command": "settings", "description": "Configure group automation settings"},
        {"command": "welcome", "description": "Configure automated welcome message"},
        {"command": "goodbye", "description": "Configure automated goodbye message"},
        {"command": "antispam", "description": "Toggle anti-spam scoring protection"},
        {"command": "antiflood", "description": "Configure anti-flood message guard"},
        {"command": "refreshrank", "description": "Sync metadata & refresh rankings"},
    ]

    await telegram_api("setMyCommands", {"commands": public_commands, "scope": {"type": "default"}})
    await telegram_api("setMyCommands", {"commands": public_commands, "scope": {"type": "all_private_chats"}})
    await telegram_api("setMyCommands", {"commands": group_commands, "scope": {"type": "all_group_chats"}})
    await telegram_api("setMyCommands", {"commands": group_admin_commands, "scope": {"type": "all_chat_administrators"}})
    logger.info("Registered Telegram webhook at %s and synced role-scoped bot commands.", webhook_url)
    return {"ok": bool(result), "webhook_url": webhook_url}


@app.get("/groups/verify/{chat_identifier}")
async def verify_group(chat_identifier: str) -> Dict[str, Any]:
    """Verify real Telegram group existence, bot membership, and real member count."""
    me = await telegram_api("getMe")
    chat = await telegram_api("getChat", {"chat_id": chat_identifier})

    if chat.get("type") not in ("group", "supergroup"):
        raise HTTPException(status_code=400, detail="Only Telegram groups and supergroups are allowed.")

    member = await telegram_api("getChatMember", {"chat_id": chat["id"], "user_id": me["id"]})
    bot_status = member.get("status", "left")
    if bot_status not in ("administrator", "member"):
        raise HTTPException(
            status_code=403,
            detail=f"Authorized bot is not an active member of this group (status={bot_status}).",
        )

    member_count = await telegram_api("getChatMemberCount", {"chat_id": chat["id"]})
    return {
        "telegram_chat_id": str(chat["id"]),
        "title": chat.get("title", ""),
        "username": chat.get("username"),
        "chat_type": chat["type"],
        "member_count": int(member_count),
        "bot_status": bot_status,
    }


@app.post("/telegram/webhook")
async def receive_telegram_webhook(
    request: Request,
    x_telegram_bot_api_secret_token: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    if not _verify_secret(x_telegram_bot_api_secret_token):
        logger.warning("Rejected unauthenticated Telegram webhook request.")
        raise HTTPException(status_code=403, detail="Invalid webhook secret token.")

    try:
        update = await request.json()
    except Exception as exc:
        logger.warning("Malformed JSON payload on /telegram/webhook: %s", exc)
        raise HTTPException(status_code=400, detail="Invalid JSON payload.") from exc

    update_id = update.get("update_id")
    if not isinstance(update_id, int):
        raise HTTPException(status_code=400, detail="Missing numeric update_id.")

    if update_id in _processed_update_ids:
        logger.info("Skipping duplicate update_id=%s", update_id)
        return {"ok": True, "update_id": update_id, "duplicate": True}

    logger.info(
        "Incoming Telegram update_id=%s keys=%s",
        update_id,
        [k for k in update.keys() if k != "update_id"],
    )

    # Mode 1: Forward to the main backend API (which executes both DB-backed command replies & ranking)
    if BACKEND_WEBHOOK_FORWARD_URL and not STANDALONE_COMMAND_MODE:
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                forward_resp = await client.post(
                    BACKEND_WEBHOOK_FORWARD_URL,
                    json=update,
                    headers={"X-Telegram-Bot-Api-Secret-Token": TELEGRAM_WEBHOOK_SECRET},
                )
        except Exception as exc:
            logger.error("Network error forwarding update_id=%s to backend: %s", update_id, exc)
            raise HTTPException(status_code=502, detail="Unable to reach backend webhook handler.") from exc

        if forward_resp.status_code >= 400:
            logger.error(
                "Backend rejected forwarded update_id=%s: status=%s body=%s",
                update_id,
                forward_resp.status_code,
                forward_resp.text[:300],
            )
            # Do NOT mark processed and do NOT return 200 so Telegram retries
            raise HTTPException(status_code=502, detail="Backend webhook ingestion failed.")

        try:
            backend_body = forward_resp.json()
        except Exception:
            backend_body = {}

        if backend_body.get("failed") is True or backend_body.get("ok") is False:
            logger.error("Backend reported failure for update_id=%s: %s", update_id, backend_body)
            raise HTTPException(status_code=502, detail="Backend reported update processing failure.")

        _mark_update_processed(update_id)
        logger.info("Successfully forwarded update_id=%s -> %s", update_id, backend_body)
        return {"ok": True, "update_id": update_id, "backend": backend_body}

    # Mode 2: Standalone command handling directly in Python FastAPI service
    outcome = await handle_command_standalone(update)
    _mark_update_processed(update_id)
    logger.info("Standalone handled update_id=%s -> %s", update_id, outcome)
    return {"ok": True, "update_id": update_id, **outcome}

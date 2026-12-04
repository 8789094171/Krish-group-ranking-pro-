"""
KRISH GROUP RANKING PRO — Production Python + Pyrogram + asyncpg Bot Service

Real working Telegram group ranking, economy, games, social, safe tagging,
moderation, group management, and utility bot backed by PostgreSQL (asyncpg).
- Zero mock/demo data.
- Safe non-colliding PostgreSQL schema (CREATE TABLE IF NOT EXISTS, never drops/resets existing tables).
- Atomic PostgreSQL transactions for coin transfers, daily rewards, shop purchases, and game payouts.
- Verified caller & bot admin permissions before moderation actions.
- Rate-limited, FloodWait-safe tagging with pause/resume/stop and duplicate-task protection.
- Real welcome/leave handlers, scheduled /tpin auto-unpin, AFK mention watcher, and admin-alerting /report.
- Graceful SIGINT/SIGTERM shutdown and live /health + /api/leaderboard HTTP endpoints.
"""

import asyncio
import html
import logging
import os
import random
import re
import signal
import time
from typing import Any, Dict, List, Optional, Tuple

import aiohttp
from aiohttp import web
import asyncpg
from dotenv import load_dotenv
from pyrogram import Client, filters
from pyrogram.enums import ChatMemberStatus, ChatType, ParseMode
from pyrogram.errors import ChatAdminRequired, FloodWait, RPCError, UserAdminInvalid
from pyrogram.types import (
    BotCommand,
    CallbackQuery,
    ChatPermissions,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    Message,
)

load_dotenv()

# ==============================================================================
# LOGGING & CONFIGURATION
# ==============================================================================
logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("krish-group-ranking-pro")

API_ID = int(os.getenv("API_ID", "0") or "0")
API_HASH = os.getenv("API_HASH", "").strip()
BOT_TOKEN = (os.getenv("BOT_TOKEN") or os.getenv("TELEGRAM_BOT_TOKEN") or "").strip()
DATABASE_URL = os.getenv("DATABASE_URL", "").strip()
OWNER_ID = int(os.getenv("OWNER_ID", "0") or "0")
WEB_PORT = int(os.getenv("PORT", "8080") or "8080")
SESSION_NAME = os.getenv("PYROGRAM_SESSION_NAME", "krish_group_ranking_pro").strip()

BOT_TITLE = "KRISH GROUP RANKING PRO"
START_TIME = time.time()

# Per-chat runtime state (in-memory coordination for live tasks/sessions)
TAG_SESSIONS: Dict[int, Dict[str, Any]] = {}
ACTIVE_GAMES: Dict[Tuple[int, str], Dict[str, Any]] = {}
REPORT_COOLDOWNS: Dict[Tuple[int, int], float] = {}
XP_COOLDOWNS: Dict[Tuple[int, int], float] = {}
PENDING_PROPOSALS: Dict[Tuple[int, int], int] = {}  # (chat_id, target_user_id) -> proposer_id
BACKGROUND_TASKS: set = set()

ALL_COMMAND_SPECS: List[Tuple[str, str]] = [
    # Core & Utilities
    ("start", "Start KRISH GROUP RANKING PRO & check status"),
    ("help", "Show all command categories & usage"),
    ("handbook", "Group ranking, XP & game rules handbook"),
    ("ping", "Check bot latency"),
    ("pulse", "Check live bot & PostgreSQL health"),
    # Ranking
    ("rank", "Check your XP, level & rank"),
    ("group", "Top ranked groups"),
    ("lb", "Group games & XP leaderboard"),
    ("toprich", "Global richest leaderboard"),
    ("topkill", "Global top kills leaderboard"),
    ("auraboard", "Top Aura holders leaderboard"),
    ("score", "Check your game & activity stats"),
    ("bal", "Check balance, XP & Aura"),
    ("daily", "Claim free daily coins, XP & Aura"),
    # Economy
    ("give", "Send coins to another user"),
    ("tip", "Tip coins to a user"),
    ("aura", "Check your Aura points"),
    ("shard", "Forge or check Aura Shards"),
    ("shop", "Buy shields, buffs & items"),
    ("buff", "Activate a temporary XP/coin boost"),
    ("protect", "Buy 24h anti-rob shield"),
    ("shield", "Check your active shield status"),
    ("rob", "Attempt to rob a replied user"),
    ("steal", "Attempt a stealth coin steal"),
    ("kill", "Battle a replied user in chat"),
    ("revive", "Revive your battle status"),
    # Group Games
    ("mines", "Play interactive 5x5 Mines"),
    ("rps", "Play Rock Paper Scissors"),
    ("bet", "Wager coins on a fair 50/50 roll"),
    ("crash", "Play live Crash multiplier"),
    ("wordchain", "Start multiplayer Word Chain"),
    ("chain", "Check or join active Word Chain"),
    ("quiz", "Play interactive multiple-choice Quiz"),
    ("trivia", "Play Trivia challenge"),
    ("tictac", "Play interactive 3x3 Tic-Tac-Toe"),
    ("games", "List all playable group games"),
    ("end", "End active mini-games in this group"),
    # Social
    ("propose", "Propose marriage to a replied user"),
    ("divorce", "End your current marriage"),
    ("marriage", "View your marriage certificate"),
    ("couple", "Match today's couple in this group"),
    ("ship", "Calculate compatibility score"),
    ("flames", "Classic FLAMES compatibility test"),
    ("luck", "Check your daily luck rating"),
    ("afk", "Set your AFK status with reason"),
    ("mynameis", "Set your custom profile display name"),
    # Tag System
    ("tagall", "Tag group members safely in batches"),
    ("hitag", "Tag members with Hindi greeting"),
    ("entag", "Tag members with English greeting"),
    ("gmtag", "Tag members with Good Morning"),
    ("gntag", "Tag members with Good Night"),
    ("jtag", "Tag members with a short message"),
    ("admin", "Tag group administrators"),
    ("all", "Alias to tag group members"),
    ("memtag", "Tag non-admin group members"),
    ("stop", "Stop active tagging in this group"),
    ("pause", "Pause active tagging in this group"),
    ("resume", "Resume paused tagging in this group"),
    # Moderation
    ("ban", "Ban a member from the group"),
    ("dban", "Delete replied message & ban sender"),
    ("unban", "Unban a user by ID or reply"),
    ("kick", "Kick a member from the group"),
    ("mute", "Mute a member (optional duration)"),
    ("unmute", "Unmute a restricted member"),
    ("warn", "Warn a member (auto-mute at 3 warns)"),
    ("dwarn", "Delete replied message & warn sender"),
    ("unwarn", "Remove 1 warning from a member"),
    ("warns", "View member warnings"),
    ("pin", "Pin the replied message"),
    ("tpin", "Temporarily pin a message with auto-unpin"),
    ("unpin", "Unpin replied or latest message"),
    ("purge", "Delete messages from replied message"),
    ("promote", "Promote a member to group admin"),
    ("demote", "Demote a group admin to member"),
    ("admins", "List live group administrators"),
    ("free", "Grant ALL FREE moderation exemption to a member"),
    ("unfree", "Revoke ALL FREE permission from a member"),
    ("freelist", "List ALL FREE members (group admins only)"),
    # Group Management
    ("rules", "Show current group rules"),
    ("setrules", "Set group rules (admin)"),
    ("onjoin", "Enable & set welcome message (admin)"),
    ("onleave", "Enable & set leave message (admin)"),
    ("offjoin", "Disable welcome message (admin)"),
    ("offleave", "Disable leave message (admin)"),
    ("groupbot", "Show group bot configuration & status"),
    ("groupmode", "Set group mode: normal/quiet/chatty"),
    ("quiet", "Switch group to quiet mode (admin)"),
    ("chatty", "Switch group to chatty mode (admin)"),
    ("reactions", "Toggle reaction bonuses (admin)"),
    ("checkins", "Toggle daily group check-ins (admin)"),
    ("tips", "Toggle helpful command tips (admin)"),
    ("report", "Report a message/user to group admins"),
    # Utilities
    ("id", "Show chat, user & replied user IDs"),
    ("age", "Estimate Telegram account age from ID"),
    ("hs", "Show your personal highlight summary"),
    ("save", "Save a personal memo key/value"),
    ("memo", "Retrieve or list saved memos"),
    ("forget", "Delete a saved memo"),
    ("hug", "Send a warm hug"),
    ("slap", "Send a playful slap"),
    ("roast", "Send a witty roast"),
    ("bonk", "Bonk a replied user"),
    ("pat", "Pat a replied user"),
    ("tr", "Translate text (e.g. /tr hi Hello)"),
    ("mmf", "Create formatted meme caption text"),
    ("font", "Convert text into stylish Unicode fonts"),
]


# ==============================================================================
# POSTGRESQL DATABASE LAYER (NON-COLLIDING, TRANSACTIONAL)
# ==============================================================================
class Database:
    def __init__(self, dsn: str) -> None:
        self.dsn = dsn
        self.pool: Optional[asyncpg.Pool] = None

    async def connect(self) -> None:
        if not self.dsn:
            raise RuntimeError("DATABASE_URL environment variable is required.")
        self.pool = await asyncpg.create_pool(
            dsn=self.dsn,
            min_size=2,
            max_size=12,
            command_timeout=30,
        )
        await self._ensure_schema()
        logger.info("Connected to PostgreSQL and verified schema.")

    async def close(self) -> None:
        if self.pool:
            await self.pool.close()
            self.pool = None
            logger.info("Closed PostgreSQL connection pool.")

    async def ping_ms(self) -> float:
        assert self.pool is not None
        t0 = time.perf_counter()
        async with self.pool.acquire() as conn:
            await conn.fetchval("SELECT 1")
        return (time.perf_counter() - t0) * 1000.0

    async def _ensure_schema(self) -> None:
        """
        Safe additive schema using dedicated krish_bot_* table names so existing
        application tables (groups, profiles, broadcast_jobs, etc.) are NEVER
        altered, overwritten, or dropped.
        """
        assert self.pool is not None
        ddl = """
        CREATE TABLE IF NOT EXISTS krish_bot_users (
            user_id BIGINT PRIMARY KEY,
            username TEXT,
            first_name TEXT NOT NULL DEFAULT 'Member',
            custom_name TEXT,
            xp BIGINT NOT NULL DEFAULT 0,
            level INTEGER NOT NULL DEFAULT 1,
            coins BIGINT NOT NULL DEFAULT 100,
            aura BIGINT NOT NULL DEFAULT 0,
            shards INTEGER NOT NULL DEFAULT 0,
            kills INTEGER NOT NULL DEFAULT 0,
            deaths INTEGER NOT NULL DEFAULT 0,
            is_dead BOOLEAN NOT NULL DEFAULT FALSE,
            games_won INTEGER NOT NULL DEFAULT 0,
            games_played INTEGER NOT NULL DEFAULT 0,
            shield_until DOUBLE PRECISION NOT NULL DEFAULT 0,
            buff_until DOUBLE PRECISION NOT NULL DEFAULT 0,
            last_daily DOUBLE PRECISION NOT NULL DEFAULT 0,
            daily_streak INTEGER NOT NULL DEFAULT 0,
            afk_reason TEXT,
            afk_since DOUBLE PRECISION NOT NULL DEFAULT 0,
            partner_id BIGINT,
            married_at DOUBLE PRECISION NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS krish_bot_groups (
            chat_id BIGINT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT 'Telegram Group',
            username TEXT,
            xp BIGINT NOT NULL DEFAULT 0,
            messages BIGINT NOT NULL DEFAULT 0,
            rules TEXT DEFAULT '1. Be respectful.\n2. No spam or unauthorized links.\n3. Follow Telegram Terms of Service.',
            welcome_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            welcome_text TEXT DEFAULT 'Welcome {user} to {group}!',
            leave_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            leave_text TEXT DEFAULT '{user} has left {group}.',
            mode TEXT NOT NULL DEFAULT 'normal',
            reactions_enabled BOOLEAN NOT NULL DEFAULT TRUE,
            checkins_enabled BOOLEAN NOT NULL DEFAULT TRUE,
            tips_enabled BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS krish_bot_warnings (
            chat_id BIGINT NOT NULL,
            user_id BIGINT NOT NULL,
            count INTEGER NOT NULL DEFAULT 0,
            last_reason TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (chat_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS krish_bot_memos (
            user_id BIGINT NOT NULL,
            memo_key TEXT NOT NULL,
            memo_value TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, memo_key)
        );

        CREATE TABLE IF NOT EXISTS krish_bot_transactions (
            id BIGSERIAL PRIMARY KEY,
            from_user_id BIGINT,
            to_user_id BIGINT NOT NULL,
            amount BIGINT NOT NULL,
            tx_type TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS krish_bot_game_history (
            id BIGSERIAL PRIMARY KEY,
            chat_id BIGINT NOT NULL,
            user_id BIGINT NOT NULL,
            game_type TEXT NOT NULL,
            wager BIGINT NOT NULL DEFAULT 0,
            payout BIGINT NOT NULL DEFAULT 0,
            outcome TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS krish_bot_reports (
            id BIGSERIAL PRIMARY KEY,
            chat_id BIGINT NOT NULL,
            reporter_id BIGINT NOT NULL,
            target_id BIGINT,
            reason TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_krish_bot_users_xp ON krish_bot_users (xp DESC);
        CREATE INDEX IF NOT EXISTS idx_krish_bot_users_coins ON krish_bot_users (coins DESC);
        CREATE INDEX IF NOT EXISTS idx_krish_bot_users_aura ON krish_bot_users (aura DESC);
        CREATE INDEX IF NOT EXISTS idx_krish_bot_groups_xp ON krish_bot_groups (xp DESC);
        CREATE INDEX IF NOT EXISTS idx_krish_bot_tx_to ON krish_bot_transactions (to_user_id, created_at DESC);
        """
        try:
            async with self.pool.acquire() as conn:
                await conn.execute(ddl)
        except asyncpg.InsufficientPrivilegeError as exc:
            logger.warning(
                "DB role lacks DDL privileges (tables must already exist): %s", exc
            )

    async def ensure_user(
        self, user_id: int, username: Optional[str], first_name: str
    ) -> asyncpg.Record:
        assert self.pool is not None
        safe_name = (first_name or "Member")[:80]
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                """
                INSERT INTO krish_bot_users (user_id, username, first_name)
                VALUES ($1, $2, $3)
                ON CONFLICT (user_id) DO UPDATE
                SET username = COALESCE(EXCLUDED.username, krish_bot_users.username),
                    first_name = EXCLUDED.first_name,
                    updated_at = NOW()
                RETURNING *
                """,
                user_id,
                username,
                safe_name,
            )
            return row

    async def ensure_group(
        self, chat_id: int, title: str, username: Optional[str]
    ) -> asyncpg.Record:
        assert self.pool is not None
        safe_title = (title or "Telegram Group")[:120]
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                """
                INSERT INTO krish_bot_groups (chat_id, title, username)
                VALUES ($1, $2, $3)
                ON CONFLICT (chat_id) DO UPDATE
                SET title = EXCLUDED.title,
                    username = COALESCE(EXCLUDED.username, krish_bot_groups.username),
                    updated_at = NOW()
                RETURNING *
                """,
                chat_id,
                safe_title,
                username,
            )
            return row

    async def transfer_coins(
        self,
        from_user_id: int,
        to_user_id: int,
        amount: int,
        tx_type: str,
        description: str,
    ) -> Tuple[bool, str, int, int]:
        """Atomic coin transfer preventing race conditions and negative balances."""
        assert self.pool is not None
        if amount <= 0:
            return False, "Amount must be greater than zero.", 0, 0
        if from_user_id == to_user_id:
            return False, "You cannot transfer coins to yourself.", 0, 0

        # Lock user rows in deterministic ID order to avoid deadlocks
        low_id, high_id = sorted([from_user_id, to_user_id])
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                await conn.fetch(
                    "SELECT user_id, coins FROM krish_bot_users WHERE user_id IN ($1, $2) ORDER BY user_id FOR UPDATE",
                    low_id,
                    high_id,
                )
                sender_coins = await conn.fetchval(
                    "SELECT coins FROM krish_bot_users WHERE user_id = $1", from_user_id
                )
                if sender_coins is None or sender_coins < amount:
                    return (
                        False,
                        f"Insufficient balance. You have {sender_coins or 0:,} coins.",
                        int(sender_coins or 0),
                        0,
                    )
                new_sender = await conn.fetchval(
                    "UPDATE krish_bot_users SET coins = coins - $1, updated_at = NOW() WHERE user_id = $2 RETURNING coins",
                    amount,
                    from_user_id,
                )
                new_receiver = await conn.fetchval(
                    "UPDATE krish_bot_users SET coins = coins + $1, updated_at = NOW() WHERE user_id = $2 RETURNING coins",
                    amount,
                    to_user_id,
                )
                await conn.execute(
                    """
                    INSERT INTO krish_bot_transactions (from_user_id, to_user_id, amount, tx_type, description)
                    VALUES ($1, $2, $3, $4, $5)
                    """,
                    from_user_id,
                    to_user_id,
                    amount,
                    tx_type,
                    description[:200],
                )
                return True, "ok", int(new_sender), int(new_receiver)

    async def atomic_spend(
        self, user_id: int, cost: int, tx_type: str, description: str
    ) -> Tuple[bool, int]:
        """Atomically deduct coins if sufficient balance exists."""
        assert self.pool is not None
        if cost <= 0:
            return False, 0
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                row = await conn.fetchrow(
                    """
                    UPDATE krish_bot_users
                    SET coins = coins - $1, updated_at = NOW()
                    WHERE user_id = $2 AND coins >= $1
                    RETURNING coins
                    """,
                    cost,
                    user_id,
                )
                if not row:
                    bal = await conn.fetchval(
                        "SELECT coins FROM krish_bot_users WHERE user_id = $1", user_id
                    )
                    return False, int(bal or 0)
                await conn.execute(
                    """
                    INSERT INTO krish_bot_transactions (from_user_id, to_user_id, amount, tx_type, description)
                    VALUES ($1, $1, $2, $3, $4)
                    """,
                    user_id,
                    -cost,
                    tx_type,
                    description[:200],
                )
                return True, int(row["coins"])

    async def atomic_reward(
        self,
        user_id: int,
        coins_delta: int,
        xp_delta: int = 0,
        aura_delta: int = 0,
        tx_type: str = "reward",
        description: str = "",
        game_chat_id: Optional[int] = None,
        game_type: Optional[str] = None,
        wager: int = 0,
        outcome: Optional[str] = None,
    ) -> asyncpg.Record:
        """Atomically credit coins/XP/Aura, recalculate level, and log transaction/game."""
        assert self.pool is not None
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                row = await conn.fetchrow(
                    """
                    UPDATE krish_bot_users
                    SET coins = GREATEST(0, coins + $1),
                        xp = GREATEST(0, xp + $2),
                        aura = GREATEST(0, aura + $3),
                        level = GREATEST(1, (GREATEST(0, xp + $2) / 250)::INT + 1),
                        games_played = games_played + $4,
                        games_won = games_won + $5,
                        updated_at = NOW()
                    WHERE user_id = $6
                    RETURNING *
                    """,
                    coins_delta,
                    xp_delta,
                    aura_delta,
                    1 if game_type else 0,
                    1 if outcome == "win" else 0,
                    user_id,
                )
                if coins_delta != 0:
                    await conn.execute(
                        """
                        INSERT INTO krish_bot_transactions (from_user_id, to_user_id, amount, tx_type, description)
                        VALUES (NULL, $1, $2, $3, $4)
                        """,
                        user_id,
                        coins_delta,
                        tx_type,
                        description[:200],
                    )
                if game_type and game_chat_id is not None and outcome:
                    await conn.execute(
                        """
                        INSERT INTO krish_bot_game_history (chat_id, user_id, game_type, wager, payout, outcome)
                        VALUES ($1, $2, $3, $4, $5, $6)
                        """,
                        game_chat_id,
                        user_id,
                        game_type,
                        wager,
                        max(0, coins_delta),
                        outcome,
                    )
                return row

    async def claim_daily(self, user_id: int) -> Tuple[bool, str, Optional[Dict[str, Any]]]:
        """Atomic 24-hour daily reward claim with streak tracking."""
        assert self.pool is not None
        now = time.time()
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                row = await conn.fetchrow(
                    "SELECT * FROM krish_bot_users WHERE user_id = $1 FOR UPDATE",
                    user_id,
                )
                if not row:
                    return False, "Profile not initialized.", None
                elapsed = now - float(row["last_daily"] or 0)
                if elapsed < 86400:
                    rem = int(86400 - elapsed)
                    hrs, rem_s = divmod(rem, 3600)
                    mins = rem_s // 60
                    return (
                        False,
                        f"Daily reward already claimed. Come back in <b>{hrs}h {mins}m</b>.",
                        None,
                    )
                streak = int(row["daily_streak"] or 0) + 1 if elapsed < 172800 else 1
                bonus_mult = 1.5 if float(row["buff_until"] or 0) > now else 1.0
                coins_gain = int((250 + min(streak, 14) * 25) * bonus_mult)
                xp_gain = int((120 + min(streak, 14) * 10) * bonus_mult)
                aura_gain = 15 + min(streak, 10) * 2
                updated = await conn.fetchrow(
                    """
                    UPDATE krish_bot_users
                    SET coins = coins + $1,
                        xp = xp + $2,
                        aura = aura + $3,
                        level = GREATEST(1, ((xp + $2) / 250)::INT + 1),
                        last_daily = $4,
                        daily_streak = $5,
                        updated_at = NOW()
                    WHERE user_id = $6
                    RETURNING *
                    """,
                    coins_gain,
                    xp_gain,
                    aura_gain,
                    now,
                    streak,
                    user_id,
                )
                await conn.execute(
                    """
                    INSERT INTO krish_bot_transactions (from_user_id, to_user_id, amount, tx_type, description)
                    VALUES (NULL, $1, $2, 'daily', $3)
                    """,
                    user_id,
                    coins_gain,
                    f"Daily claim (streak {streak})",
                )
                return (
                    True,
                    "ok",
                    {
                        "coins_gain": coins_gain,
                        "xp_gain": xp_gain,
                        "aura_gain": aura_gain,
                        "streak": streak,
                        "balance": int(updated["coins"]),
                        "level": int(updated["level"]),
                    },
                )


# ==============================================================================
# HELPERS
# ==============================================================================
def e(text: Any) -> str:
    return html.escape(str(text or ""))


def display_name_of(row: asyncpg.Record) -> str:
    return str(row["custom_name"] or row["first_name"] or "Member")


def parse_duration(token: str) -> Optional[int]:
    m = re.fullmatch(r"(\d+)([smhd])", token.lower().strip())
    if not m:
        return None
    val = int(m.group(1))
    unit = m.group(2)
    mult = {"s": 1, "m": 60, "h": 3600, "d": 86400}[unit]
    return min(val * mult, 365 * 86400)


def estimate_account_age(user_id: int) -> str:
    milestones = [
        (100_000_000, "2013–2015"),
        (300_000_000, "2016–2017"),
        (700_000_000, "2018–2019"),
        (1_300_000_000, "2020"),
        (2_100_000_000, "2021"),
        (5_400_000_000, "2022"),
        (6_600_000_000, "2023"),
        (7_500_000_000, "2024"),
    ]
    for threshold, label in milestones:
        if user_id < threshold:
            return label
    return "2025–2026"


def stylize_font(text: str, style: str = "bold") -> str:
    if style == "mono":
        out = []
        for ch in text:
            if "A" <= ch <= "Z":
                out.append(chr(0x1D670 + ord(ch) - ord("A")))
            elif "a" <= ch <= "z":
                out.append(chr(0x1D68A + ord(ch) - ord("a")))
            elif "0" <= ch <= "9":
                out.append(chr(0x1D7F6 + ord(ch) - ord("0")))
            else:
                out.append(ch)
        return "".join(out)
    if style == "script":
        out = []
        for ch in text:
            if "A" <= ch <= "Z":
                out.append(chr(0x1D4D0 + ord(ch) - ord("A")))
            elif "a" <= ch <= "z":
                out.append(chr(0x1D4EA + ord(ch) - ord("a")))
            else:
                out.append(ch)
        return "".join(out)
    out = []
    for ch in text:
        if "A" <= ch <= "Z":
            out.append(chr(0x1D400 + ord(ch) - ord("A")))
        elif "a" <= ch <= "z":
            out.append(chr(0x1D41A + ord(ch) - ord("a")))
        elif "0" <= ch <= "9":
            out.append(chr(0x1D7CE + ord(ch) - ord("0")))
        else:
            out.append(ch)
    return "".join(out)


async def is_chat_admin(client: Client, chat_id: int, user_id: int) -> bool:
    if OWNER_ID and user_id == OWNER_ID:
        return True
    try:
        member = await client.get_chat_member(chat_id, user_id)
        return member.status in (ChatMemberStatus.OWNER, ChatMemberStatus.ADMINISTRATOR)
    except RPCError:
        return False


async def check_bot_permission(client: Client, chat_id: int, perm_attr: str) -> Tuple[bool, str]:
    """Verify the bot itself holds the required admin permission in this chat."""
    try:
        me = await client.get_me()
        bot_member = await client.get_chat_member(chat_id, me.id)
        if bot_member.status == ChatMemberStatus.OWNER:
            return True, "ok"
        if bot_member.status != ChatMemberStatus.ADMINISTRATOR:
            return False, "I must be an administrator in this group to perform this action."
        privs = bot_member.privileges
        if privs and getattr(privs, perm_attr, False):
            return True, "ok"
        readable = perm_attr.replace("can_", "").replace("_", " ")
        return False, f"I am missing the <b>{e(readable)}</b> admin permission in this group."
    except RPCError as exc:
        return False, f"Failed to verify bot permissions: {e(exc)}"


async def resolve_target_user(
    client: Client, message: Message, args: List[str]
) -> Optional[Tuple[int, Optional[str], str]]:
    if message.reply_to_message and message.reply_to_message.from_user:
        u = message.reply_to_message.from_user
        return u.id, u.username, u.first_name or "Member"
    if args:
        token = args[0].strip()
        try:
            u = await client.get_users(int(token) if token.lstrip("-").isdigit() else token)
            if isinstance(u, list):
                u = u[0]
            return u.id, u.username, u.first_name or "Member"
        except Exception:
            return None
    return None


QUIZ_QUESTIONS = [
    ("Which protocol secures HTTPS web traffic?", ["TLS", "FTP", "SMTP", "ICMP"], 0),
    ("Which planet has the most moons in our solar system?", ["Saturn", "Mars", "Venus", "Mercury"], 0),
    ("What is the time complexity of binary search?", ["O(log n)", "O(n^2)", "O(n)", "O(1)"], 0),
    ("Which SQL clause filters grouped rows?", ["HAVING", "WHERE", "ORDER BY", "DISTINCT"], 0),
    ("Which language runs natively in every modern web browser?", ["JavaScript", "Rust", "Ruby", "Swift"], 0),
    ("What does HTTP 429 mean?", ["Too Many Requests", "Not Found", "Bad Gateway", "Unauthorized"], 0),
    ("Which data structure uses LIFO order?", ["Stack", "Queue", "Heap", "Graph"], 0),
    ("What is the chemical symbol for Gold?", ["Au", "Ag", "Gd", "Go"], 0),
]

TRIVIA_QUESTIONS = [
    ("Which country invented paper?", ["China", "Egypt", "Greece", "India"], 0),
    ("How many squares are on a standard chessboard?", ["64", "49", "81", "100"], 0),
    ("Which ocean is the deepest on Earth?", ["Pacific", "Atlantic", "Indian", "Arctic"], 0),
    ("Who wrote 'The Art of War'?", ["Sun Tzu", "Aristotle", "Plato", "Homer"], 0),
    ("What is the hardest natural mineral on Earth?", ["Diamond", "Quartz", "Topaz", "Ruby"], 0),
]

ROAST_LINES = [
    "{t} brings everyone so much joy... whenever they go AFK.",
    "{t}'s Wi-Fi has better uptime than their comeback game.",
    "{t} types like they are negotiating with autocorrect and losing.",
    "{t} is proof that confidence does not require accuracy.",
    "{t} has 100% battery and 2% strategy.",
]


def spawn_tracked_task(coro: Any) -> asyncio.Task:
    task = asyncio.create_task(coro)
    BACKGROUND_TASKS.add(task)
    task.add_done_callback(BACKGROUND_TASKS.discard)
    return task


# ==============================================================================
# APPLICATION BUILDER
# ==============================================================================
db = Database(DATABASE_URL)


def create_bot_client() -> Client:
    if not API_ID or not API_HASH or not BOT_TOKEN:
        raise RuntimeError(
            "API_ID, API_HASH, and BOT_TOKEN environment variables must be set before starting the Pyrogram bot."
        )
    return Client(
        name=SESSION_NAME,
        api_id=API_ID,
        api_hash=API_HASH,
        bot_token=BOT_TOKEN,
        parse_mode=ParseMode.HTML,
    )


def register_handlers(app: Client) -> None:
    # ------------------------------------------------------------------
    # WELCOME & LEAVE HANDLERS (/onjoin, /onleave)
    # ------------------------------------------------------------------
    @app.on_message(filters.group & filters.new_chat_members)
    async def on_new_members(client: Client, message: Message) -> None:
        chat = message.chat
        new_members = message.new_chat_members or []
        bot_me = None
        try:
            bot_me = await client.get_me()
        except Exception:
            bot_me = None

        bot_joined = any(bot_me and m.id == bot_me.id for m in new_members)
        if bot_joined:
            try:
                live_chat = await client.get_chat(chat.id)
                grp = await db.ensure_group(
                    live_chat.id,
                    live_chat.title or chat.title or "Group",
                    getattr(live_chat, "username", chat.username),
                )
                if grp:
                    await client.send_message(
                        chat.id,
                        "✅ Group Successfully Activated!\n"
                        "🏆 KRISH GROUP RANKING PRO\n"
                        "Your group is now active.\n"
                        "Ranking tracking has started!",
                    )
            except RPCError as exc:
                logger.warning("Auto-activation check failed in chat %s: %s", chat.id, exc)

        grp = await db.ensure_group(chat.id, chat.title or "Group", chat.username)
        if not grp["welcome_enabled"] or grp["mode"] == "quiet":
            return
        template = str(grp["welcome_text"] or "Welcome {user} to {group}!")
        for member in new_members:
            if member.is_bot:
                continue
            await db.ensure_user(member.id, member.username, member.first_name or "Member")
            mention = f"<a href='tg://user?id={member.id}'>{e(member.first_name or 'Member')}</a>"
            rendered = template.replace("{user}", mention).replace("{group}", e(chat.title or "this group"))
            try:
                await message.reply_text(rendered, disable_web_page_preview=True)
            except RPCError as exc:
                logger.warning("Welcome message failed in chat %s: %s", chat.id, exc)

    @app.on_message(filters.group & filters.left_chat_member)
    async def on_left_member(client: Client, message: Message) -> None:
        chat = message.chat
        grp = await db.ensure_group(chat.id, chat.title or "Group", chat.username)
        if not grp["leave_enabled"] or grp["mode"] == "quiet":
            return
        left = message.left_chat_member
        if not left or left.is_bot:
            return
        template = str(grp["leave_text"] or "{user} has left {group}.")
        rendered = template.replace("{user}", e(left.first_name or "Member")).replace(
            "{group}", e(chat.title or "this group")
        )
        try:
            await message.reply_text(rendered, disable_web_page_preview=True)
        except RPCError as exc:
            logger.warning("Leave message failed in chat %s: %s", chat.id, exc)

    # ------------------------------------------------------------------
    # MAIN COMMAND ROUTER
    # ------------------------------------------------------------------
    all_cmd_names = [spec[0] for spec in ALL_COMMAND_SPECS]

    @app.on_message(filters.command(all_cmd_names))
    async def handle_commands(client: Client, message: Message) -> None:
        if not message.from_user or not message.text:
            return
        user = message.from_user
        chat = message.chat
        is_group = chat.type in (ChatType.GROUP, ChatType.SUPERGROUP)

        parts = message.text.strip().split()
        raw_cmd = parts[0].lstrip("/").split("@")[0].lower()
        args = parts[1:]
        raw_args = message.text.strip()[len(parts[0]) :].strip()

        u_row = await db.ensure_user(user.id, user.username, user.first_name or "Member")
        if is_group:
            await db.ensure_group(chat.id, chat.title or "Group", chat.username)

        # ==================== CORE & UTILITIES ====================
        if raw_cmd == "start":
            text = (
                f"<b>{BOT_TITLE}</b>\n\n"
                f"Welcome, <b>{e(display_name_of(u_row))}</b>!\n"
                "Live PostgreSQL-backed Telegram group ranking, economy, games, social, "
                "rate-limited tagging, and moderation engine.\n\n"
                "• Use <code>/help</code> to view all command categories\n"
                "• Use <code>/handbook</code> for XP, Aura & game rules\n"
                "• Use <code>/rank</code> inside a group to see live rankings"
            )
            await message.reply_text(text)
            return

        if raw_cmd == "help":
            text = (
                f"<b>{BOT_TITLE} — Command Directory</b>\n\n"
                "<b>Ranking:</b> /rank /group /lb /toprich /topkill /auraboard /score /bal /daily\n"
                "<b>Economy:</b> /give /tip /aura /shard /shop /buff /protect /shield /rob /steal /kill /revive\n"
                "<b>Games:</b> /mines /rps /bet /crash /wordchain /chain /quiz /trivia /tictac /games /end\n"
                "<b>Social:</b> /propose /divorce /marriage /couple /ship /flames /luck /afk /mynameis\n"
                "<b>Tagging (Admin):</b> /tagall /hitag /entag /gmtag /gntag /jtag /admin /all /memtag /stop /pause /resume\n"
                "<b>Moderation (Admin):</b> /ban /dban /unban /kick /mute /unmute /warn /dwarn /unwarn /warns /pin /tpin /unpin /purge /promote /demote /admins\n"
                "<b>Group Config (Admin):</b> /rules /setrules /onjoin /onleave /offjoin /offleave /groupbot /groupmode /quiet /chatty /reactions /checkins /tips /report\n"
                "<b>Utilities:</b> /ping /pulse /handbook /id /age /hs /save /memo /forget /hug /slap /roast /bonk /pat /tr /mmf /font"
            )
            await message.reply_text(text)
            return

        if raw_cmd == "handbook":
            await message.reply_text(
                f"<b>{BOT_TITLE} — Rules & Handbook</b>\n\n"
                "• <b>Group Activity XP:</b> Active messages in groups earn +5 XP & +2 Coins (20s anti-spam cooldown).\n"
                "• <b>Leveling:</b> Every 250 XP raises your Level.\n"
                "• <b>Daily Streak:</b> Claim <code>/daily</code> every 24h for escalating coins, XP & Aura.\n"
                "• <b>Aura Shards:</b> Forge 100 Aura into 1 Aura Shard via <code>/shard forge</code>.\n"
                "• <b>Shields & Buffs:</b> Protect coins with <code>/protect</code> and boost rewards with <code>/buff</code>.\n"
                "• <b>Safety:</b> All transfers & game payouts execute inside atomic PostgreSQL transactions."
            )
            return

        if raw_cmd == "ping":
            t0 = time.perf_counter()
            sent = await message.reply_text("Checking latency...")
            api_ms = (time.perf_counter() - t0) * 1000.0
            db_ms = await db.ping_ms()
            await sent.edit_text(
                f"<b>Pong!</b>\n• Telegram API: <code>{api_ms:.1f} ms</code>\n• PostgreSQL: <code>{db_ms:.1f} ms</code>"
            )
            return

        if raw_cmd == "pulse":
            db_ms = await db.ping_ms()
            uptime_s = int(time.time() - START_TIME)
            hrs, rem = divmod(uptime_s, 3600)
            mins, secs = divmod(rem, 60)
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                u_cnt = await conn.fetchval("SELECT COUNT(*) FROM krish_bot_users")
                g_cnt = await conn.fetchval("SELECT COUNT(*) FROM krish_bot_groups")
            await message.reply_text(
                f"<b>{BOT_TITLE} — Live Pulse</b>\n\n"
                f"• Status: <b>ONLINE</b>\n"
                f"• Uptime: <code>{hrs}h {mins}m {secs}s</code>\n"
                f"• PostgreSQL Latency: <code>{db_ms:.1f} ms</code>\n"
                f"• Tracked Users: <b>{u_cnt:,}</b>\n"
                f"• Tracked Groups: <b>{g_cnt:,}</b>\n"
                f"• Active Tag Sessions: <b>{len(TAG_SESSIONS)}</b>\n"
                f"• Active Mini-Games: <b>{len(ACTIVE_GAMES)}</b>"
            )
            return

        # ==================== RANKING ====================
        if raw_cmd == "rank":
            if not is_group:
                await message.reply_text("Run <code>/rank</code> inside a Telegram group to inspect live group & personal rankings.")
                return
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                u_rank = await conn.fetchval(
                    "SELECT COUNT(*) + 1 FROM krish_bot_users WHERE xp > $1", u_row["xp"]
                )
                g_row = await conn.fetchrow("SELECT * FROM krish_bot_groups WHERE chat_id = $1", chat.id)
                g_rank = await conn.fetchval(
                    "SELECT COUNT(*) + 1 FROM krish_bot_groups WHERE xp > $1",
                    g_row["xp"] if g_row else 0,
                )
            await message.reply_text(
                f"<b>Live Rank — {e(display_name_of(u_row))}</b>\n\n"
                f"• Global User Rank: <b>#{u_rank}</b>\n"
                f"• Level: <b>{u_row['level']}</b> | XP: <b>{u_row['xp']:,}</b>\n"
                f"• Coins: <b>{u_row['coins']:,}</b> | Aura: <b>{u_row['aura']:,}</b>\n"
                f"• Current Group: <b>{e(chat.title)}</b> (Global Rank <b>#{g_rank}</b>, {g_row['xp'] if g_row else 0:,} XP)"
            )
            return

        if raw_cmd == "group":
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT title, username, xp, messages FROM krish_bot_groups ORDER BY xp DESC LIMIT 10"
                )
            if not rows:
                await message.reply_text("No active Telegram groups have recorded XP yet.")
                return
            lines = [f"<b>{BOT_TITLE} — Top Ranked Groups</b>", ""]
            for idx, r in enumerate(rows, 1):
                uname = f" (@{e(r['username'])})" if r["username"] else ""
                lines.append(
                    f"<b>#{idx}</b> {e(r['title'])}{uname} — <b>{r['xp']:,} XP</b> ({r['messages']:,} msgs)"
                )
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd == "lb":
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT first_name, custom_name, xp, level, games_won FROM krish_bot_users ORDER BY xp DESC LIMIT 10"
                )
            lines = [f"<b>{BOT_TITLE} — Top Players Leaderboard</b>", ""]
            for idx, r in enumerate(rows, 1):
                lines.append(
                    f"<b>#{idx}</b> {e(display_name_of(r))} — Lv.{r['level']} | <b>{r['xp']:,} XP</b> | {r['games_won']} wins"
                )
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd == "toprich":
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT first_name, custom_name, coins FROM krish_bot_users ORDER BY coins DESC LIMIT 10"
                )
            lines = ["<b>Global Richest Leaderboard</b>", ""]
            for idx, r in enumerate(rows, 1):
                lines.append(f"<b>#{idx}</b> {e(display_name_of(r))} — <b>{r['coins']:,}</b> coins")
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd == "topkill":
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT first_name, custom_name, kills, deaths FROM krish_bot_users ORDER BY kills DESC LIMIT 10"
                )
            lines = ["<b>Global Top Kills Leaderboard</b>", ""]
            for idx, r in enumerate(rows, 1):
                lines.append(
                    f"<b>#{idx}</b> {e(display_name_of(r))} — <b>{r['kills']}</b> kills / {r['deaths']} deaths"
                )
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd == "auraboard":
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                rows = await conn.fetch(
                    "SELECT first_name, custom_name, aura, shards FROM krish_bot_users ORDER BY aura DESC LIMIT 10"
                )
            lines = ["<b>Top Aura Holders</b>", ""]
            for idx, r in enumerate(rows, 1):
                lines.append(
                    f"<b>#{idx}</b> {e(display_name_of(r))} — <b>{r['aura']:,} Aura</b> ({r['shards']} shards)"
                )
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd == "score":
            win_rate = (
                (u_row["games_won"] / u_row["games_played"] * 100.0)
                if u_row["games_played"] > 0
                else 0.0
            )
            await message.reply_text(
                f"<b>Score & Stats — {e(display_name_of(u_row))}</b>\n\n"
                f"• Level: <b>{u_row['level']}</b> ({u_row['xp']:,} XP)\n"
                f"• Games Played: <b>{u_row['games_played']}</b> | Won: <b>{u_row['games_won']}</b> ({win_rate:.1f}%)\n"
                f"• Kills / Deaths: <b>{u_row['kills']}</b> / <b>{u_row['deaths']}</b>\n"
                f"• Daily Streak: <b>{u_row['daily_streak']} days</b>"
            )
            return

        if raw_cmd == "bal":
            await message.reply_text(
                f"<b>Wallet — {e(display_name_of(u_row))}</b>\n\n"
                f"• Coins: <b>{u_row['coins']:,}</b>\n"
                f"• XP: <b>{u_row['xp']:,}</b> (Lv.{u_row['level']})\n"
                f"• Aura: <b>{u_row['aura']:,}</b> | Shards: <b>{u_row['shards']}</b>"
            )
            return

        if raw_cmd == "daily":
            ok, msg_err, res = await db.claim_daily(user.id)
            if not ok or not res:
                await message.reply_text(msg_err)
                return
            await message.reply_text(
                f"<b>Daily Reward Claimed!</b>\n\n"
                f"• Coins: <b>+{res['coins_gain']:,}</b>\n"
                f"• XP: <b>+{res['xp_gain']:,}</b>\n"
                f"• Aura: <b>+{res['aura_gain']:,}</b>\n"
                f"• Streak: <b>{res['streak']} day(s)</b>\n"
                f"• New Balance: <b>{res['balance']:,} coins</b> (Lv.{res['level']})"
            )
            return

        # ==================== ECONOMY ====================
        if raw_cmd in ("give", "tip"):
            target = await resolve_target_user(client, message, args if not message.reply_to_message else [])
            amt_str = args[0] if message.reply_to_message and args else (args[1] if len(args) > 1 else "")
            if not target or not amt_str.isdigit():
                await message.reply_text(f"Usage: reply to a user with <code>/{raw_cmd} &lt;amount&gt;</code>")
                return
            amount = int(amt_str)
            await db.ensure_user(target[0], target[1], target[2])
            ok, err_msg, sender_bal, recv_bal = await db.transfer_coins(
                user.id, target[0], amount, raw_cmd, f"/{raw_cmd} in chat {chat.id}"
            )
            if not ok:
                await message.reply_text(err_msg)
                return
            await message.reply_text(
                f"<b>Transfer Complete</b>\n"
                f"<b>{e(display_name_of(u_row))}</b> sent <b>{amount:,} coins</b> to <b>{e(target[2])}</b>.\n"
                f"Your remaining balance: <b>{sender_bal:,} coins</b>."
            )
            return

        if raw_cmd == "aura":
            await message.reply_text(
                f"<b>Aura Profile — {e(display_name_of(u_row))}</b>\n"
                f"• Aura Points: <b>{u_row['aura']:,}</b>\n"
                f"• Aura Shards: <b>{u_row['shards']}</b>\n"
                "Use <code>/shard forge</code> to convert 100 Aura into 1 Aura Shard."
            )
            return

        if raw_cmd == "shard":
            if args and args[0].lower() == "forge":
                assert db.pool is not None
                async with db.pool.acquire() as conn:
                    async with conn.transaction():
                        row = await conn.fetchrow(
                            """
                            UPDATE krish_bot_users
                            SET aura = aura - 100, shards = shards + 1, updated_at = NOW()
                            WHERE user_id = $1 AND aura >= 100
                            RETURNING aura, shards
                            """,
                            user.id,
                        )
                if not row:
                    await message.reply_text("You need at least <b>100 Aura</b> to forge 1 Aura Shard.")
                    return
                await message.reply_text(
                    f"<b>Aura Shard Forged!</b>\nRemaining Aura: <b>{row['aura']:,}</b> | Total Shards: <b>{row['shards']}</b>"
                )
                return
            await message.reply_text(
                f"You currently hold <b>{u_row['shards']} Aura Shard(s)</b> and <b>{u_row['aura']:,} Aura</b>.\n"
                "Run <code>/shard forge</code> to forge 100 Aura into 1 Shard."
            )
            return

        if raw_cmd == "shop":
            await message.reply_text(
                f"<b>{BOT_TITLE} — Item Shop</b>\n\n"
                "1. <b>24h Anti-Rob Shield</b> — <code>500 coins</code> → <code>/protect</code>\n"
                "2. <b>1h 1.5x Reward Buff</b> — <code>400 coins</code> → <code>/buff</code>\n"
                "3. <b>Battle Revive</b> — <code>250 coins</code> → <code>/revive</code>\n"
                "4. <b>Aura Shard Forge</b> — <code>100 Aura</code> → <code>/shard forge</code>\n\n"
                f"Your Balance: <b>{u_row['coins']:,} coins</b> | Aura: <b>{u_row['aura']:,}</b>"
            )
            return

        if raw_cmd == "protect":
            ok, bal = await db.atomic_spend(user.id, 500, "shop_shield", "24h Anti-Rob Shield")
            if not ok:
                await message.reply_text(f"Need <b>500 coins</b> for a 24h Shield. Current balance: <b>{bal:,}</b>.")
                return
            until = time.time() + 86400
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute(
                    "UPDATE krish_bot_users SET shield_until = $1, updated_at = NOW() WHERE user_id = $2",
                    until,
                    user.id,
                )
            await message.reply_text(
                f"<b>24h Shield Activated!</b> You are protected from rob/steal attacks. Remaining balance: <b>{bal:,} coins</b>."
            )
            return

        if raw_cmd == "shield":
            rem = int(float(u_row["shield_until"] or 0) - time.time())
            if rem <= 0:
                await message.reply_text("You do not have an active shield. Use <code>/protect</code> (500 coins) to activate one.")
            else:
                hrs, rem_s = divmod(rem, 3600)
                await message.reply_text(f"Your shield is <b>ACTIVE</b> for <b>{hrs}h {rem_s // 60}m</b>.")
            return

        if raw_cmd == "buff":
            ok, bal = await db.atomic_spend(user.id, 400, "shop_buff", "1h 1.5x Reward Buff")
            if not ok:
                await message.reply_text(f"Need <b>400 coins</b> for a 1h Buff. Current balance: <b>{bal:,}</b>.")
                return
            until = time.time() + 3600
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute(
                    "UPDATE krish_bot_users SET buff_until = $1, updated_at = NOW() WHERE user_id = $2",
                    until,
                    user.id,
                )
            await message.reply_text(
                f"<b>1.5x Reward Buff Activated for 1 Hour!</b> Remaining balance: <b>{bal:,} coins</b>."
            )
            return

        if raw_cmd in ("rob", "steal"):
            target = await resolve_target_user(client, message, args)
            if not target or target[0] == user.id:
                await message.reply_text(f"Reply to another member to use <code>/{raw_cmd}</code>.")
                return
            t_row = await db.ensure_user(target[0], target[1], target[2])
            if float(t_row["shield_until"] or 0) > time.time():
                await message.reply_text(f"<b>{e(display_name_of(t_row))}</b> has an active Shield! Attempt blocked.")
                return
            if int(t_row["coins"]) < 50:
                await message.reply_text("Target has fewer than 50 coins — not worth the risk.")
                return
            if random.random() < 0.45:
                loot = min(int(t_row["coins"] * 0.2), 300)
                ok, _, _, _ = await db.transfer_coins(target[0], user.id, max(10, loot), raw_cmd, f"/{raw_cmd} success")
                if ok:
                    await message.reply_text(
                        f"<b>Heist Succeeded!</b> You took <b>{max(10, loot):,} coins</b> from <b>{e(display_name_of(t_row))}</b>."
                    )
                else:
                    await message.reply_text("Heist failed — target balance changed.")
            else:
                fine = min(100, int(u_row["coins"]))
                if fine > 0:
                    await db.atomic_spend(user.id, fine, "rob_fine", "Caught during heist")
                await message.reply_text(f"<b>Caught!</b> You paid a fine of <b>{fine:,} coins</b>.")
            return

        if raw_cmd == "kill":
            target = await resolve_target_user(client, message, args)
            if not target or target[0] == user.id:
                await message.reply_text("Reply to another member to duel them with <code>/kill</code>.")
                return
            if u_row["is_dead"]:
                await message.reply_text("You are currently knocked out. Use <code>/revive</code> first.")
                return
            t_row = await db.ensure_user(target[0], target[1], target[2])
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute(
                        "UPDATE krish_bot_users SET kills = kills + 1, xp = xp + 25, updated_at = NOW() WHERE user_id = $1",
                        user.id,
                    )
                    await conn.execute(
                        "UPDATE krish_bot_users SET deaths = deaths + 1, is_dead = TRUE, updated_at = NOW() WHERE user_id = $1",
                        target[0],
                    )
            await message.reply_text(
                f"<b>Battle Victory!</b> <b>{e(display_name_of(u_row))}</b> defeated <b>{e(display_name_of(t_row))}</b> (+25 XP)."
            )
            return

        if raw_cmd == "revive":
            if not u_row["is_dead"]:
                await message.reply_text("You are already alive and ready for battle.")
                return
            ok, bal = await db.atomic_spend(user.id, 250, "revive", "Battle Revive")
            if not ok:
                await message.reply_text(f"Need <b>250 coins</b> to revive. Current balance: <b>{bal:,}</b>.")
                return
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute("UPDATE krish_bot_users SET is_dead = FALSE, updated_at = NOW() WHERE user_id = $1", user.id)
            await message.reply_text(f"<b>Revived!</b> Balance: <b>{bal:,} coins</b>.")
            return

        # ==================== GROUP GAMES ====================
        if raw_cmd == "games":
            await message.reply_text(
                f"<b>{BOT_TITLE} — Playable Group Games</b>\n\n"
                "• <code>/mines [bet]</code> — 5x5 interactive Mines\n"
                "• <code>/rps &lt;rock|paper|scissors&gt; [bet]</code> — Rock Paper Scissors\n"
                "• <code>/bet &lt;amount&gt;</code> — Fair 50/50 double-or-nothing roll\n"
                "• <code>/crash [bet]</code> — Live Crash multiplier with Cash Out\n"
                "• <code>/wordchain</code> / <code>/chain</code> — Live group Word Chain\n"
                "• <code>/quiz</code> / <code>/trivia</code> — Interactive 4-option trivia\n"
                "• <code>/tictac</code> — Interactive 3x3 Tic-Tac-Toe\n"
                "• <code>/end</code> — Stop active games in this chat"
            )
            return

        if raw_cmd == "end":
            removed = 0
            for key in list(ACTIVE_GAMES.keys()):
                if key[0] == chat.id:
                    ACTIVE_GAMES.pop(key, None)
                    removed += 1
            await message.reply_text(
                f"Ended <b>{removed}</b> active mini-game(s) in this chat."
                if removed
                else "There are no active mini-games in this chat."
            )
            return

        if raw_cmd == "bet":
            if not args or not args[0].isdigit():
                await message.reply_text("Usage: <code>/bet &lt;amount&gt;</code> (min 10, max 5000)")
                return
            wager = int(args[0])
            if wager < 10 or wager > 5000:
                await message.reply_text("Bet amount must be between <b>10</b> and <b>5,000</b> coins.")
                return
            ok, bal = await db.atomic_spend(user.id, wager, "bet_wager", "Bet wager")
            if not ok:
                await message.reply_text(f"Insufficient balance (<b>{bal:,} coins</b>).")
                return
            won = random.random() < 0.5
            if won:
                payout = wager * 2
                updated = await db.atomic_reward(
                    user.id,
                    coins_delta=payout,
                    xp_delta=15,
                    tx_type="bet_win",
                    description="Bet win",
                    game_chat_id=chat.id,
                    game_type="bet",
                    wager=wager,
                    outcome="win",
                )
                await message.reply_text(
                    f"<b>YOU WON!</b> Payout: <b>+{payout:,} coins</b> (+15 XP)\nBalance: <b>{updated['coins']:,} coins</b>"
                )
            else:
                await db.atomic_reward(
                    user.id,
                    coins_delta=0,
                    xp_delta=5,
                    game_chat_id=chat.id,
                    game_type="bet",
                    wager=wager,
                    outcome="loss",
                )
                await message.reply_text(f"<b>You lost {wager:,} coins.</b> Remaining balance: <b>{bal:,} coins</b>.")
            return

        if raw_cmd == "rps":
            choices = ("rock", "paper", "scissors")
            if not args or args[0].lower() not in choices:
                await message.reply_text("Usage: <code>/rps &lt;rock|paper|scissors&gt; [bet]</code>")
                return
            pick = args[0].lower()
            wager = int(args[1]) if len(args) > 1 and args[1].isdigit() else 50
            wager = max(10, min(wager, 2000))
            ok, bal = await db.atomic_spend(user.id, wager, "rps_wager", f"RPS {pick}")
            if not ok:
                await message.reply_text(f"Insufficient balance (<b>{bal:,} coins</b>).")
                return
            bot_pick = random.choice(choices)
            wins_against = {"rock": "scissors", "paper": "rock", "scissors": "paper"}
            if pick == bot_pick:
                updated = await db.atomic_reward(
                    user.id, wager, 5, tx_type="rps_draw", description="RPS draw",
                    game_chat_id=chat.id, game_type="rps", wager=wager, outcome="draw"
                )
                await message.reply_text(f"<b>Draw!</b> Both chose <b>{pick}</b>. Wager refunded. Balance: <b>{updated['coins']:,}</b>.")
            elif wins_against[pick] == bot_pick:
                payout = wager * 2
                updated = await db.atomic_reward(
                    user.id, payout, 20, tx_type="rps_win", description="RPS win",
                    game_chat_id=chat.id, game_type="rps", wager=wager, outcome="win"
                )
                await message.reply_text(
                    f"<b>You Win!</b> {pick.title()} beats {bot_pick.title()}. Won <b>+{payout:,} coins</b> (+20 XP)!\nBalance: <b>{updated['coins']:,}</b>"
                )
            else:
                await db.atomic_reward(
                    user.id, 0, 5, game_chat_id=chat.id, game_type="rps", wager=wager, outcome="loss"
                )
                await message.reply_text(
                    f"<b>You Lose!</b> {bot_pick.title()} beats {pick.title()}. Balance: <b>{bal:,} coins</b>."
                )
            return

        if raw_cmd == "mines":
            wager = int(args[0]) if args and args[0].isdigit() else 50
            wager = max(10, min(wager, 2000))
            ok, bal = await db.atomic_spend(user.id, wager, "mines_wager", "Mines 5x5 wager")
            if not ok:
                await message.reply_text(f"Insufficient balance (<b>{bal:,} coins</b>).")
                return
            bombs = set(random.sample(range(25), 5))
            state = {"owner": user.id, "wager": wager, "bombs": bombs, "opened": set(), "active": True}
            ACTIVE_GAMES[(chat.id, f"mines:{user.id}")] = state
            kb = _build_mines_keyboard(user.id, state)
            await message.reply_text(
                f"<b>5x5 Mines — Wager: {wager:,} coins</b>\nTap safe tiles to increase your multiplier, or tap Cash Out!",
                reply_markup=kb,
            )
            return

        if raw_cmd == "crash":
            wager = int(args[0]) if args and args[0].isdigit() else 50
            wager = max(10, min(wager, 2000))
            ok, bal = await db.atomic_spend(user.id, wager, "crash_wager", "Crash wager")
            if not ok:
                await message.reply_text(f"Insufficient balance (<b>{bal:,} coins</b>).")
                return
            crash_point = round(random.uniform(1.15, 5.0), 2)
            state = {"owner": user.id, "wager": wager, "mult": 1.0, "crash_at": crash_point, "active": True}
            ACTIVE_GAMES[(chat.id, f"crash:{user.id}")] = state
            kb = InlineKeyboardMarkup(
                [[
                    InlineKeyboardButton("Climb (+0.35x)", callback_data=f"cr:step:{user.id}"),
                    InlineKeyboardButton(f"Cash Out ({wager} coins)", callback_data=f"cr:cash:{user.id}"),
                ]]
            )
            await message.reply_text(
                f"<b>Crash — Wager: {wager:,} coins</b>\nCurrent Multiplier: <b>1.00x</b>\nClimb higher or Cash Out before it crashes!",
                reply_markup=kb,
            )
            return

        if raw_cmd in ("quiz", "trivia"):
            pool_q = QUIZ_QUESTIONS if raw_cmd == "quiz" else TRIVIA_QUESTIONS
            q_text, opts, correct_idx = random.choice(pool_q)
            indexed = list(enumerate(opts))
            random.shuffle(indexed)
            new_correct = next(i for i, (orig_i, _) in enumerate(indexed) if orig_i == correct_idx)
            gid = f"{raw_cmd}:{int(time.time() * 1000) % 100000}"
            ACTIVE_GAMES[(chat.id, gid)] = {"correct": new_correct, "answered": False, "type": raw_cmd}
            rows = [
                [InlineKeyboardButton(opt_label, callback_data=f"qz:{gid}:{i}")]
                for i, (_, opt_label) in enumerate(indexed)
            ]
            await message.reply_text(
                f"<b>{raw_cmd.title()} Challenge (+75 coins, +25 XP)</b>\n\n{e(q_text)}",
                reply_markup=InlineKeyboardMarkup(rows),
            )
            return

        if raw_cmd == "tictac":
            state = {
                "board": [" "] * 9,
                "x_user": user.id,
                "o_user": None,
                "turn": "X",
                "active": True,
            }
            ACTIVE_GAMES[(chat.id, "tictac")] = state
            await message.reply_text(
                f"<b>Tic-Tac-Toe</b>\nPlayer X: <b>{e(display_name_of(u_row))}</b>\nWaiting for Player O to tap any empty square!",
                reply_markup=_build_ttt_keyboard(state["board"]),
            )
            return

        if raw_cmd in ("wordchain", "chain"):
            key = (chat.id, "wordchain")
            if raw_cmd == "chain" and key in ACTIVE_GAMES:
                st = ACTIVE_GAMES[key]
                await message.reply_text(
                    f"<b>Word Chain Active!</b>\nCurrent word: <b>{st['last_word'].upper()}</b>\n"
                    f"Next word must start with <b>{st['last_word'][-1].upper()}</b> ({len(st['used'])} words played)."
                )
                return
            seed = random.choice(["galaxy", "python", "matrix", "kingdom", "rocket", "diamond"])
            ACTIVE_GAMES[key] = {"last_word": seed, "used": {seed}, "last_user": 0}
            await message.reply_text(
                f"<b>Word Chain Started!</b>\nStarting word: <b>{seed.upper()}</b>\n"
                f"Reply in chat with a single English word starting with <b>{seed[-1].upper()}</b> (+15 coins & +10 XP each)!"
            )
            return

        # ==================== SOCIAL ====================
        if raw_cmd == "propose":
            target = await resolve_target_user(client, message, args)
            if not target or target[0] == user.id:
                await message.reply_text("Reply to another user to propose marriage.")
                return
            if u_row["partner_id"]:
                await message.reply_text("You are already married! Use <code>/divorce</code> first if you want to end it.")
                return
            t_row = await db.ensure_user(target[0], target[1], target[2])
            if t_row["partner_id"]:
                await message.reply_text(f"<b>{e(display_name_of(t_row))}</b> is already married.")
                return
            PENDING_PROPOSALS[(chat.id, target[0])] = user.id
            kb = InlineKeyboardMarkup(
                [[
                    InlineKeyboardButton("Accept", callback_data=f"marry:yes:{user.id}:{target[0]}"),
                    InlineKeyboardButton("Decline", callback_data=f"marry:no:{user.id}:{target[0]}"),
                ]]
            )
            await message.reply_text(
                f"<b>Marriage Proposal!</b>\n<b>{e(display_name_of(u_row))}</b> proposed to <b>{e(display_name_of(t_row))}</b>!",
                reply_markup=kb,
            )
            return

        if raw_cmd == "divorce":
            partner_id = u_row["partner_id"]
            if not partner_id:
                await message.reply_text("You are not currently married.")
                return
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute(
                        "UPDATE krish_bot_users SET partner_id = NULL, married_at = 0 WHERE user_id IN ($1, $2)",
                        user.id,
                        partner_id,
                    )
            await message.reply_text("Your marriage has been dissolved in the registry.")
            return

        if raw_cmd == "marriage":
            partner_id = u_row["partner_id"]
            if not partner_id:
                await message.reply_text("You are currently single. Reply to someone with <code>/propose</code>!")
                return
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                p_row = await conn.fetchrow("SELECT first_name, custom_name FROM krish_bot_users WHERE user_id = $1", partner_id)
            p_name = display_name_of(p_row) if p_row else str(partner_id)
            days = max(0, int((time.time() - float(u_row["married_at"] or time.time())) // 86400))
            await message.reply_text(
                f"<b>Marriage Certificate</b>\n<b>{e(display_name_of(u_row))}</b> &amp; <b>{e(p_name)}</b>\nMarried for <b>{days} day(s)</b>."
            )
            return

        if raw_cmd == "couple":
            if not is_group:
                await message.reply_text("Run <code>/couple</code> inside a Telegram group.")
                return
            members = []
            async for m in client.get_chat_members(chat.id, limit=60):
                if m.user and not m.user.is_bot:
                    members.append(m.user)
            if len(members) < 2:
                await message.reply_text("Need at least 2 human members in this group.")
                return
            day_seed = f"{chat.id}:{time.strftime('%Y-%m-%d')}"
            rng = random.Random(day_seed)
            a, b = rng.sample(members, 2)
            score = rng.randint(65, 100)
            await message.reply_text(
                f"<b>Today's Group Couple</b>\n"
                f"<a href='tg://user?id={a.id}'>{e(a.first_name)}</a> + "
                f"<a href='tg://user?id={b.id}'>{e(b.first_name)}</a>\n"
                f"Compatibility: <b>{score}%</b>"
            )
            return

        if raw_cmd in ("ship", "flames"):
            if message.reply_to_message and message.reply_to_message.from_user:
                n1 = user.first_name or "User A"
                n2 = message.reply_to_message.from_user.first_name or "User B"
            elif len(args) >= 2:
                n1, n2 = args[0], args[1]
            else:
                await message.reply_text(f"Usage: reply to a user or run <code>/{raw_cmd} Name1 Name2</code>")
                return
            if raw_cmd == "ship":
                pct = (sum(ord(c) for c in (n1 + n2).lower()) * 37) % 101
                bar = "█" * (pct // 10) + "░" * (10 - pct // 10)
                await message.reply_text(
                    f"<b>Ship Meter</b>\n{e(n1)} + {e(n2)}\n<code>[{bar}]</code> <b>{pct}%</b>"
                )
            else:
                s1 = list(re.sub(r"[^a-z]", "", n1.lower()))
                s2 = list(re.sub(r"[^a-z]", "", n2.lower()))
                for ch in list(s1):
                    if ch in s2:
                        s1.remove(ch)
                        s2.remove(ch)
                count = max(1, len(s1) + len(s2))
                labels = ["Friends", "Love", "Affection", "Marriage", "Enemies", "Soulmates"]
                idx = 0
                while len(labels) > 1:
                    idx = (idx + count - 1) % len(labels)
                    labels.pop(idx)
                await message.reply_text(
                    f"<b>FLAMES Result</b>\n{e(n1)} &amp; {e(n2)} → <b>{labels[0]}</b>"
                )
            return

        if raw_cmd == "luck":
            rng = random.Random(f"{user.id}:{time.strftime('%Y-%m-%d')}")
            pct = rng.randint(1, 100)
            await message.reply_text(
                f"<b>Daily Luck — {e(display_name_of(u_row))}</b>\nToday's Luck Rating: <b>{pct}%</b>"
            )
            return

        if raw_cmd == "afk":
            reason = raw_args[:160] if raw_args else "Away from keyboard"
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute(
                    "UPDATE krish_bot_users SET afk_reason = $1, afk_since = $2, updated_at = NOW() WHERE user_id = $3",
                    reason,
                    time.time(),
                    user.id,
                )
            await message.reply_text(f"<b>{e(display_name_of(u_row))}</b> is now AFK: <i>{e(reason)}</i>")
            return

        if raw_cmd == "mynameis":
            if not raw_args:
                await message.reply_text("Usage: <code>/mynameis &lt;new display name&gt;</code>")
                return
            new_name = raw_args[:40]
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute(
                    "UPDATE krish_bot_users SET custom_name = $1, updated_at = NOW() WHERE user_id = $2",
                    new_name,
                    user.id,
                )
            await message.reply_text(f"Display name updated to <b>{e(new_name)}</b>.")
            return

        # ==================== TAG SYSTEM (RATE-LIMITED & FLOODWAIT-SAFE) ====================
        if raw_cmd in ("stop", "pause", "resume"):
            if not is_group:
                await message.reply_text("Tag controls work inside Telegram groups.")
                return
            if not await is_chat_admin(client, chat.id, user.id):
                await message.reply_text("Only group administrators can control tagging.")
                return
            sess = TAG_SESSIONS.get(chat.id)
            if not sess:
                await message.reply_text("There is no active tagging session in this group.")
                return
            if raw_cmd == "stop":
                sess["stop"] = True
                sess["paused"] = False
                await message.reply_text("Tagging stopped.")
            elif raw_cmd == "pause":
                sess["paused"] = True
                await message.reply_text("Tagging paused. Use <code>/resume</code> to continue.")
            elif raw_cmd == "resume":
                sess["paused"] = False
                await message.reply_text("Tagging resumed.")
            return

        if raw_cmd in ("tagall", "hitag", "entag", "gmtag", "gntag", "jtag", "admin", "all", "memtag"):
            if not is_group:
                await message.reply_text("Tagging commands only work inside Telegram groups.")
                return
            if not await is_chat_admin(client, chat.id, user.id):
                await message.reply_text("Only group administrators can start tagging.")
                return
            if chat.id in TAG_SESSIONS:
                await message.reply_text("A tagging session is already active here. Use <code>/stop</code> or <code>/pause</code>.")
                return

            presets = {
                "hitag": "Namaste sabhi members! Group mein active ho jao!",
                "entag": "Hello everyone! Check out the latest group update!",
                "gmtag": "Good Morning everyone! Have a productive day ahead!",
                "gntag": "Good Night everyone! See you tomorrow!",
                "jtag": "Quick group ping — come say hi!",
                "admin": "Attention Group Administrators!",
                "memtag": "Calling all group members!",
                "tagall": "Attention everyone!",
                "all": "Attention everyone!",
            }
            banner = raw_args or presets.get(raw_cmd, "Attention everyone!")
            only_admins = raw_cmd == "admin"
            only_non_admins = raw_cmd == "memtag"

            targets: List[Tuple[int, str]] = []
            try:
                async for m in client.get_chat_members(chat.id):
                    if not m.user or m.user.is_bot or m.user.is_deleted:
                        continue
                    is_adm = m.status in (ChatMemberStatus.OWNER, ChatMemberStatus.ADMINISTRATOR)
                    if only_admins and not is_adm:
                        continue
                    if only_non_admins and is_adm:
                        continue
                    targets.append((m.user.id, m.user.first_name or "Member"))
            except RPCError as exc:
                await message.reply_text(f"Failed to fetch group members: {e(exc)}")
                return

            if not targets:
                await message.reply_text("No eligible members found to tag.")
                return

            state = {"paused": False, "stop": False, "tagged": 0, "total": len(targets)}
            TAG_SESSIONS[chat.id] = state
            await message.reply_text(
                f"Starting <code>/{raw_cmd}</code> for <b>{len(targets)}</b> member(s). "
                "Use <code>/pause</code>, <code>/resume</code>, or <code>/stop</code>."
            )

            async def _run_tagger() -> None:
                try:
                    batch_size = 5
                    for i in range(0, len(targets), batch_size):
                        while state["paused"] and not state["stop"]:
                            await asyncio.sleep(1.0)
                        if state["stop"]:
                            break
                        chunk = targets[i : i + batch_size]
                        mentions = " ".join(
                            f"<a href='tg://user?id={uid}'>{e(name)}</a>" for uid, name in chunk
                        )
                        text_out = f"{e(banner)}\n\n{mentions}"
                        while True:
                            try:
                                await client.send_message(chat.id, text_out, disable_web_page_preview=True)
                                state["tagged"] += len(chunk)
                                break
                            except FloodWait as fw:
                                logger.warning("FloodWait %ss during tagging in %s", fw.value, chat.id)
                                await asyncio.sleep(float(fw.value) + 1.0)
                            except RPCError as exc:
                                logger.error("Tag batch error in %s: %s", chat.id, exc)
                                state["stop"] = True
                                break
                        await asyncio.sleep(3.0)
                finally:
                    TAG_SESSIONS.pop(chat.id, None)
                    try:
                        status_word = "stopped" if state["stop"] else "completed"
                        await client.send_message(
                            chat.id,
                            f"Tagging {status_word}: mentioned <b>{state['tagged']}/{state['total']}</b> members.",
                        )
                    except RPCError:
                        pass

            state["task"] = spawn_tracked_task(_run_tagger())
            return

        # ==================== MODERATION ====================
        if raw_cmd == "admins":
            if not is_group:
                await message.reply_text("Run <code>/admins</code> inside a Telegram group.")
                return
            lines = [f"<b>Administrators — {e(chat.title)}</b>", ""]
            try:
                async for m in client.get_chat_members(chat.id, filter=None):
                    if m.status in (ChatMemberStatus.OWNER, ChatMemberStatus.ADMINISTRATOR) and m.user:
                        role_label = "Owner" if m.status == ChatMemberStatus.OWNER else "Admin"
                        lines.append(
                            f"• <b>{role_label}</b>: <a href='tg://user?id={m.user.id}'>{e(m.user.first_name)}</a>"
                        )
            except RPCError as exc:
                await message.reply_text(f"Unable to list admins: {e(exc)}")
                return
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd in ("free", "unfree", "freelist"):
            if not is_group:
                await message.reply_text(
                    "Run <code>/free</code>, <code>/unfree</code>, or <code>/freelist</code> inside a Telegram group."
                )
                return

            is_owner = bool(OWNER_ID and user.id == OWNER_ID)
            if not is_owner and not await is_chat_admin(client, chat.id, user.id):
                await message.reply_text(
                    f"Only verified <b>Group Administrators</b> or authorized <b>Group Owners</b> can use <code>/{raw_cmd}</code>."
                )
                return

            assert db.pool is not None
            async with db.pool.acquire() as conn:
                grp_row = await conn.fetchrow(
                    """
                    INSERT INTO groups (telegram_chat_id, title, username, chat_type, is_verified, is_active, ranking_enabled)
                    VALUES ($1, $2, $3, 'supergroup', TRUE, TRUE, TRUE)
                    ON CONFLICT (telegram_chat_id) DO UPDATE
                    SET title = EXCLUDED.title, updated_at = NOW()
                    RETURNING id, title, telegram_chat_id
                    """,
                    str(chat.id),
                    chat.title or "Telegram Group",
                    chat.username,
                )
                group_db_id = int(grp_row["id"])
                group_title = str(grp_row["title"])
                group_chat_str = str(grp_row["telegram_chat_id"])

                if raw_cmd == "freelist":
                    rows = await conn.fetch(
                        """
                        SELECT telegram_user_id, first_name, last_name, username, granted_by_name
                        FROM group_free_permissions
                        WHERE group_id = $1 AND is_active = TRUE
                        ORDER BY updated_at DESC
                        LIMIT 40
                        """,
                        group_db_id,
                    )
                    lines = [
                        f"👑 <b>ALL FREE MEMBERS — {e(group_title)}</b>",
                        f"• <b>Group ID:</b> <code>{group_db_id}</code> · <b>Telegram ID:</b> <code>{e(group_chat_str)}</code>",
                        f"• <b>Active ALL FREE Count:</b> <b>{len(rows)}</b>",
                        "",
                    ]
                    if not rows:
                        lines.append("<i>No members currently have ALL FREE enabled in this group.</i>")
                    else:
                        for idx, r in enumerate(rows, start=1):
                            fname = " ".join(filter(None, [r["first_name"], r["last_name"]])).strip() or "Member"
                            handle = f" (@{e(r['username'])})" if r["username"] else ""
                            lines.append(
                                f"{idx}. <b>{e(fname)}</b>{handle} · <code>{e(r['telegram_user_id'])}</code>"
                            )
                    lines.append("")
                    lines.append("<i>Scope: Message moderation exemption only. Ranking, XP &amp; Roles remain standard.</i>")
                    await message.reply_text("\n".join(lines))
                    return

                target = await resolve_target_user(client, message, args)
                if not target:
                    await message.reply_text(
                        f"Reply to a member or pass a user ID / @username for <code>/{raw_cmd}</code>."
                    )
                    return
                tid, tuname, tname = target
                actor_name = f"{user.first_name or 'Admin'}{f' (@{user.username})' if user.username else ''}"

                if raw_cmd == "free":
                    await conn.execute(
                        """
                        INSERT INTO group_free_permissions
                          (group_id, telegram_chat_id, telegram_user_id, username, first_name, granted_by_telegram_id, granted_by_name, is_active, created_at, updated_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW(), NOW())
                        ON CONFLICT (group_id, telegram_user_id) DO UPDATE
                        SET telegram_chat_id = EXCLUDED.telegram_chat_id,
                            username = COALESCE(EXCLUDED.username, group_free_permissions.username),
                            first_name = EXCLUDED.first_name,
                            granted_by_telegram_id = EXCLUDED.granted_by_telegram_id,
                            granted_by_name = EXCLUDED.granted_by_name,
                            is_active = TRUE,
                            updated_at = NOW()
                        """,
                        group_db_id,
                        group_chat_str,
                        str(tid),
                        tuname,
                        tname or "Member",
                        str(user.id),
                        actor_name[:120],
                    )
                    await conn.execute(
                        """
                        INSERT INTO group_free_logs
                          (group_id, telegram_chat_id, telegram_user_id, target_name, target_username, action, actor_telegram_id, actor_name, source, reason, created_at)
                        VALUES ($1, $2, $3, $4, $5, 'grant', $6, $7, 'telegram', 'Granted ALL FREE moderation exemption', NOW())
                        """,
                        group_db_id,
                        group_chat_str,
                        str(tid),
                        (tname or "Member")[:120],
                        tuname,
                        str(user.id),
                        actor_name[:120],
                    )
                    await message.reply_text(
                        f"✅ <b>ALL FREE GRANTED</b>\n"
                        f"• <b>Member:</b> {e(tname)} (<code>{tid}</code>)\n"
                        f"• <b>Group:</b> {e(group_title)} (<code>{e(group_chat_str)}</code>)\n"
                        f"• <b>Note:</b> Moderation locks/anti-link exempt only; Ranking &amp; Roles remain standard."
                    )
                    return

                # /unfree
                updated = await conn.fetchrow(
                    """
                    UPDATE group_free_permissions
                    SET is_active = FALSE, updated_at = NOW()
                    WHERE group_id = $1 AND telegram_user_id = $2 AND is_active = TRUE
                    RETURNING id
                    """,
                    group_db_id,
                    str(tid),
                )
                if updated:
                    await conn.execute(
                        """
                        INSERT INTO group_free_logs
                          (group_id, telegram_chat_id, telegram_user_id, target_name, target_username, action, actor_telegram_id, actor_name, source, reason, created_at)
                        VALUES ($1, $2, $3, $4, $5, 'revoke', $6, $7, 'telegram', 'Revoked ALL FREE moderation exemption', NOW())
                        """,
                        group_db_id,
                        group_chat_str,
                        str(tid),
                        (tname or "Member")[:120],
                        tuname,
                        str(user.id),
                        actor_name[:120],
                    )
                    await message.reply_text(
                        f"🛑 <b>ALL FREE REVOKED</b>\n"
                        f"• <b>Member:</b> {e(tname)} (<code>{tid}</code>)\n"
                        f"• <b>Group:</b> {e(group_title)} (<code>{e(group_chat_str)}</code>)"
                    )
                else:
                    await message.reply_text(
                        f"<b>{e(tname)}</b> (<code>{tid}</code>) did not have ALL FREE active in <b>{e(group_title)}</b>."
                    )
            return

        if raw_cmd in (
            "ban", "dban", "unban", "kick", "mute", "unmute",
            "warn", "dwarn", "unwarn", "warns",
            "pin", "tpin", "unpin", "purge", "promote", "demote",
        ):
            if not is_group:
                await message.reply_text("Moderation commands only work inside Telegram groups.")
                return

            if raw_cmd == "warns":
                target = await resolve_target_user(client, message, args)
                tid = target[0] if target else user.id
                tname = target[2] if target else (user.first_name or "Member")
                assert db.pool is not None
                async with db.pool.acquire() as conn:
                    w = await conn.fetchrow(
                        "SELECT count, last_reason FROM krish_bot_warnings WHERE chat_id = $1 AND user_id = $2",
                        chat.id,
                        tid,
                    )
                cnt = w["count"] if w else 0
                reason = w["last_reason"] if w and w["last_reason"] else "None"
                await message.reply_text(f"<b>Warnings — {e(tname)}</b>\nCount: <b>{cnt}/3</b>\nLast reason: {e(reason)}")
                return

            if not await is_chat_admin(client, chat.id, user.id):
                await message.reply_text("Only group administrators can run moderation commands.")
                return

            if raw_cmd in ("pin", "tpin", "unpin"):
                ok_perm, perm_err = await check_bot_permission(client, chat.id, "can_pin_messages")
                if not ok_perm:
                    await message.reply_text(perm_err)
                    return
                if raw_cmd == "unpin":
                    try:
                        if message.reply_to_message:
                            await client.unpin_chat_message(chat.id, message.reply_to_message.id)
                        else:
                            await client.unpin_chat_message(chat.id)
                        await message.reply_text("Message unpinned.")
                    except RPCError as exc:
                        await message.reply_text(f"Unpin failed: {e(exc)}")
                    return
                if not message.reply_to_message:
                    await message.reply_text(f"Reply to a message to use <code>/{raw_cmd}</code>.")
                    return
                try:
                    await client.pin_chat_message(chat.id, message.reply_to_message.id, disable_notification=False)
                except RPCError as exc:
                    await message.reply_text(f"Pin failed: {e(exc)}")
                    return
                if raw_cmd == "tpin":
                    secs = parse_duration(args[0]) if args else 3600
                    if not secs:
                        secs = 3600
                    target_msg_id = message.reply_to_message.id

                    async def _delayed_unpin() -> None:
                        await asyncio.sleep(secs)
                        try:
                            await client.unpin_chat_message(chat.id, target_msg_id)
                        except RPCError as exc:
                            logger.warning("Scheduled tpin unpin failed in %s: %s", chat.id, exc)

                    spawn_tracked_task(_delayed_unpin())
                    await message.reply_text(f"Pinned message for <b>{secs}s</b> (auto-unpin scheduled).")
                else:
                    await message.reply_text("Message pinned.")
                return

            if raw_cmd == "purge":
                ok_perm, perm_err = await check_bot_permission(client, chat.id, "can_delete_messages")
                if not ok_perm:
                    await message.reply_text(perm_err)
                    return
                if not message.reply_to_message:
                    await message.reply_text("Reply to the starting message to <code>/purge</code>.")
                    return
                start_id = message.reply_to_message.id
                end_id = message.id
                if end_id - start_id > 100:
                    start_id = end_id - 100
                msg_ids = list(range(start_id, end_id + 1))
                try:
                    deleted = await client.delete_messages(chat.id, msg_ids)
                    await client.send_message(chat.id, f"Purged <b>{deleted}</b> message(s).")
                except RPCError as exc:
                    await message.reply_text(f"Purge failed: {e(exc)}")
                return

            target = await resolve_target_user(client, message, args)
            if not target:
                await message.reply_text(f"Reply to a member or pass a user ID for <code>/{raw_cmd}</code>.")
                return
            tid, tuname, tname = target

            if raw_cmd in ("promote", "demote"):
                ok_perm, perm_err = await check_bot_permission(client, chat.id, "can_promote_members")
                if not ok_perm:
                    await message.reply_text(perm_err)
                    return
                try:
                    from pyrogram.types import ChatPrivileges
                    if raw_cmd == "promote":
                        await client.promote_chat_member(
                            chat.id,
                            tid,
                            privileges=ChatPrivileges(
                                can_manage_chat=True,
                                can_delete_messages=True,
                                can_restrict_members=True,
                                can_invite_users=True,
                                can_pin_messages=True,
                            ),
                        )
                        await message.reply_text(f"Promoted <b>{e(tname)}</b> to Group Administrator.")
                    else:
                        await client.promote_chat_member(
                            chat.id,
                            tid,
                            privileges=ChatPrivileges(
                                can_manage_chat=False,
                                can_delete_messages=False,
                                can_restrict_members=False,
                                can_invite_users=False,
                                can_pin_messages=False,
                            ),
                        )
                        await message.reply_text(f"Demoted <b>{e(tname)}</b> to regular member.")
                except (ChatAdminRequired, UserAdminInvalid, RPCError) as exc:
                    await message.reply_text(f"{raw_cmd.title()} failed: {e(exc)}")
                return

            # Restrict / Ban / Kick / Warn require can_restrict_members
            ok_perm, perm_err = await check_bot_permission(client, chat.id, "can_restrict_members")
            if not ok_perm:
                await message.reply_text(perm_err)
                return

            if raw_cmd in ("ban", "dban"):
                try:
                    if raw_cmd == "dban" and message.reply_to_message:
                        try:
                            await message.reply_to_message.delete()
                        except RPCError:
                            pass
                    await client.ban_chat_member(chat.id, tid)
                    await message.reply_text(f"Banned <b>{e(tname)}</b> (<code>{tid}</code>).")
                except RPCError as exc:
                    await message.reply_text(f"Ban failed: {e(exc)}")
                return

            if raw_cmd == "unban":
                try:
                    await client.unban_chat_member(chat.id, tid)
                    await message.reply_text(f"Unbanned <b>{e(tname)}</b> (<code>{tid}</code>).")
                except RPCError as exc:
                    await message.reply_text(f"Unban failed: {e(exc)}")
                return

            if raw_cmd == "kick":
                try:
                    await client.ban_chat_member(chat.id, tid)
                    await client.unban_chat_member(chat.id, tid)
                    await message.reply_text(f"Kicked <b>{e(tname)}</b> from the group.")
                except RPCError as exc:
                    await message.reply_text(f"Kick failed: {e(exc)}")
                return

            if raw_cmd == "mute":
                dur_token = args[0] if message.reply_to_message and args else (args[1] if len(args) > 1 else "")
                secs = parse_duration(dur_token) if dur_token else None
                until_dt = int(time.time() + secs) if secs else 0
                try:
                    from datetime import datetime, timezone
                    until_obj = datetime.fromtimestamp(until_dt, tz=timezone.utc) if until_dt else None
                    await client.restrict_chat_member(
                        chat.id, tid, permissions=ChatPermissions(), until_date=until_obj
                    )
                    dur_label = f" for {dur_token}" if secs else " permanently"
                    await message.reply_text(f"Muted <b>{e(tname)}</b>{dur_label}.")
                except RPCError as exc:
                    await message.reply_text(f"Mute failed: {e(exc)}")
                return

            if raw_cmd == "unmute":
                try:
                    await client.restrict_chat_member(
                        chat.id,
                        tid,
                        permissions=ChatPermissions(
                            can_send_messages=True,
                            can_send_media_messages=True,
                            can_send_other_messages=True,
                            can_add_web_page_previews=True,
                        ),
                    )
                    await message.reply_text(f"Unmuted <b>{e(tname)}</b>.")
                except RPCError as exc:
                    await message.reply_text(f"Unmute failed: {e(exc)}")
                return

            if raw_cmd in ("warn", "dwarn"):
                reason = raw_args if message.reply_to_message else " ".join(args[1:])
                reason = (reason or "Rule violation")[:180]
                if raw_cmd == "dwarn" and message.reply_to_message:
                    try:
                        await message.reply_to_message.delete()
                    except RPCError:
                        pass
                assert db.pool is not None
                async with db.pool.acquire() as conn:
                    cnt = await conn.fetchval(
                        """
                        INSERT INTO krish_bot_warnings (chat_id, user_id, count, last_reason)
                        VALUES ($1, $2, 1, $3)
                        ON CONFLICT (chat_id, user_id) DO UPDATE
                        SET count = krish_bot_warnings.count + 1,
                            last_reason = EXCLUDED.last_reason,
                            updated_at = NOW()
                        RETURNING count
                        """,
                        chat.id,
                        tid,
                        reason,
                    )
                if cnt >= 3:
                    try:
                        await client.restrict_chat_member(chat.id, tid, permissions=ChatPermissions())
                        await message.reply_text(
                            f"<b>{e(tname)}</b> reached <b>{cnt}/3 warnings</b> and has been muted.\nReason: {e(reason)}"
                        )
                    except RPCError as exc:
                        await message.reply_text(
                            f"<b>{e(tname)}</b> reached {cnt}/3 warnings, but auto-mute failed: {e(exc)}"
                        )
                else:
                    await message.reply_text(
                        f"Warned <b>{e(tname)}</b> (<b>{cnt}/3</b>).\nReason: {e(reason)}"
                    )
                return

            if raw_cmd == "unwarn":
                assert db.pool is not None
                async with db.pool.acquire() as conn:
                    cnt = await conn.fetchval(
                        """
                        UPDATE krish_bot_warnings
                        SET count = GREATEST(0, count - 1), updated_at = NOW()
                        WHERE chat_id = $1 AND user_id = $2
                        RETURNING count
                        """,
                        chat.id,
                        tid,
                    )
                await message.reply_text(f"Removed 1 warning from <b>{e(tname)}</b>. Active warnings: <b>{cnt or 0}/3</b>.")
                return

        # ==================== GROUP MANAGEMENT ====================
        if raw_cmd == "rules":
            if not is_group:
                await message.reply_text("Run <code>/rules</code> inside a Telegram group.")
                return
            grp = await db.ensure_group(chat.id, chat.title or "Group", chat.username)
            await message.reply_text(f"<b>Rules — {e(chat.title)}</b>\n\n{e(grp['rules'])}")
            return

        if raw_cmd == "report":
            if not is_group:
                await message.reply_text("Run <code>/report</code> inside a Telegram group.")
                return
            now = time.time()
            last_rep = REPORT_COOLDOWNS.get((chat.id, user.id), 0)
            if now - last_rep < 60:
                await message.reply_text("Please wait 60 seconds between reports to prevent spam.")
                return
            REPORT_COOLDOWNS[(chat.id, user.id)] = now
            target_id = (
                message.reply_to_message.from_user.id
                if message.reply_to_message and message.reply_to_message.from_user
                else None
            )
            reason = (raw_args or "Reported message for admin review")[:240]
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                rep_id = await conn.fetchval(
                    "INSERT INTO krish_bot_reports (chat_id, reporter_id, target_id, reason) VALUES ($1, $2, $3, $4) RETURNING id",
                    chat.id,
                    user.id,
                    target_id,
                    reason,
                )
            admin_mentions = []
            try:
                async for m in client.get_chat_members(chat.id):
                    if m.status in (ChatMemberStatus.OWNER, ChatMemberStatus.ADMINISTRATOR) and m.user and not m.user.is_bot:
                        admin_mentions.append(f"<a href='tg://user?id={m.user.id}'>{e(m.user.first_name)}</a>")
                        if len(admin_mentions) >= 5:
                            break
            except RPCError:
                pass
            alert_line = f"\nNotified admins: {' '.join(admin_mentions)}" if admin_mentions else ""
            await message.reply_text(
                f"<b>Report #{rep_id} Logged</b>\nReason: {e(reason)}{alert_line}",
                disable_web_page_preview=True,
            )
            return

        if raw_cmd in (
            "setrules", "onjoin", "onleave", "offjoin", "offleave",
            "groupbot", "groupmode", "quiet", "chatty",
            "reactions", "checkins", "tips",
        ):
            if not is_group:
                await message.reply_text("Group configuration commands work inside Telegram groups.")
                return
            grp = await db.ensure_group(chat.id, chat.title or "Group", chat.username)
            if raw_cmd == "groupbot":
                await message.reply_text(
                    f"<b>Group Configuration — {e(chat.title)}</b>\n\n"
                    f"• Mode: <b>{e(grp['mode']).upper()}</b>\n"
                    f"• Welcome (/onjoin): <b>{'ON' if grp['welcome_enabled'] else 'OFF'}</b>\n"
                    f"• Leave (/onleave): <b>{'ON' if grp['leave_enabled'] else 'OFF'}</b>\n"
                    f"• Reactions: <b>{'ON' if grp['reactions_enabled'] else 'OFF'}</b>\n"
                    f"• Check-ins: <b>{'ON' if grp['checkins_enabled'] else 'OFF'}</b>\n"
                    f"• Tips: <b>{'ON' if grp['tips_enabled'] else 'OFF'}</b>\n"
                    f"• Recorded Group XP: <b>{grp['xp']:,}</b> ({grp['messages']:,} msgs)"
                )
                return

            if not await is_chat_admin(client, chat.id, user.id):
                await message.reply_text("Only group administrators can modify group settings.")
                return

            assert db.pool is not None
            async with db.pool.acquire() as conn:
                if raw_cmd == "setrules":
                    if not raw_args:
                        await message.reply_text("Usage: <code>/setrules &lt;rules text&gt;</code>")
                        return
                    await conn.execute(
                        "UPDATE krish_bot_groups SET rules = $1, updated_at = NOW() WHERE chat_id = $2",
                        raw_args[:2000],
                        chat.id,
                    )
                    await message.reply_text("Group rules updated.")
                elif raw_cmd == "onjoin":
                    w_text = raw_args or str(grp["welcome_text"] or "Welcome {user} to {group}!")
                    await conn.execute(
                        "UPDATE krish_bot_groups SET welcome_enabled = TRUE, welcome_text = $1, updated_at = NOW() WHERE chat_id = $2",
                        w_text[:1000],
                        chat.id,
                    )
                    await message.reply_text(f"Welcome message <b>ENABLED</b>:\n<i>{e(w_text)}</i>")
                elif raw_cmd == "offjoin":
                    await conn.execute("UPDATE krish_bot_groups SET welcome_enabled = FALSE, updated_at = NOW() WHERE chat_id = $1", chat.id)
                    await message.reply_text("Welcome messages <b>DISABLED</b>.")
                elif raw_cmd == "onleave":
                    l_text = raw_args or str(grp["leave_text"] or "{user} has left {group}.")
                    await conn.execute(
                        "UPDATE krish_bot_groups SET leave_enabled = TRUE, leave_text = $1, updated_at = NOW() WHERE chat_id = $2",
                        l_text[:1000],
                        chat.id,
                    )
                    await message.reply_text(f"Leave message <b>ENABLED</b>:\n<i>{e(l_text)}</i>")
                elif raw_cmd == "offleave":
                    await conn.execute("UPDATE krish_bot_groups SET leave_enabled = FALSE, updated_at = NOW() WHERE chat_id = $1", chat.id)
                    await message.reply_text("Leave messages <b>DISABLED</b>.")
                elif raw_cmd in ("quiet", "chatty", "groupmode"):
                    new_mode = raw_cmd if raw_cmd in ("quiet", "chatty") else (args[0].lower() if args and args[0].lower() in ("normal", "quiet", "chatty") else "normal")
                    await conn.execute("UPDATE krish_bot_groups SET mode = $1, updated_at = NOW() WHERE chat_id = $2", new_mode, chat.id)
                    await message.reply_text(f"Group mode set to <b>{new_mode.upper()}</b>.")
                elif raw_cmd in ("reactions", "checkins", "tips"):
                    col = f"{raw_cmd}_enabled"
                    new_val = not bool(grp[col])
                    if args and args[0].lower() in ("on", "off"):
                        new_val = args[0].lower() == "on"
                    await conn.execute(f"UPDATE krish_bot_groups SET {col} = $1, updated_at = NOW() WHERE chat_id = $2", new_val, chat.id)
                    await message.reply_text(f"<b>{raw_cmd.title()}</b> set to <b>{'ON' if new_val else 'OFF'}</b>.")
            return

        # ==================== UTILITIES ====================
        if raw_cmd == "id":
            lines = [f"• Your User ID: <code>{user.id}</code>", f"• Chat ID: <code>{chat.id}</code>"]
            if message.reply_to_message and message.reply_to_message.from_user:
                ru = message.reply_to_message.from_user
                lines.append(f"• Replied User ({e(ru.first_name)}): <code>{ru.id}</code>")
            await message.reply_text("\n".join(lines))
            return

        if raw_cmd == "age":
            target = await resolve_target_user(client, message, args)
            tid = target[0] if target else user.id
            tname = target[2] if target else (user.first_name or "Member")
            await message.reply_text(
                f"<b>Estimated Telegram Account Era</b>\n• User: <b>{e(tname)}</b> (<code>{tid}</code>)\n• Estimated Creation: <b>{estimate_account_age(tid)}</b>"
            )
            return

        if raw_cmd == "hs":
            await message.reply_text(
                f"<b>Highlight Summary — {e(display_name_of(u_row))}</b>\n\n"
                f"• Level: <b>{u_row['level']}</b> ({u_row['xp']:,} XP)\n"
                f"• Coins: <b>{u_row['coins']:,}</b> | Aura: <b>{u_row['aura']:,}</b> ({u_row['shards']} shards)\n"
                f"• Games Won: <b>{u_row['games_won']}/{u_row['games_played']}</b>\n"
                f"• Kills: <b>{u_row['kills']}</b> | Daily Streak: <b>{u_row['daily_streak']}d</b>"
            )
            return

        if raw_cmd == "save":
            if len(args) < 2:
                await message.reply_text("Usage: <code>/save &lt;key&gt; &lt;text&gt;</code>")
                return
            m_key = args[0].lower()[:40]
            m_val = raw_args[len(args[0]) :].strip()[:1000]
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute(
                    """
                    INSERT INTO krish_bot_memos (user_id, memo_key, memo_value)
                    VALUES ($1, $2, $3)
                    ON CONFLICT (user_id, memo_key) DO UPDATE
                    SET memo_value = EXCLUDED.memo_value, updated_at = NOW()
                    """,
                    user.id,
                    m_key,
                    m_val,
                )
            await message.reply_text(f"Saved memo <code>{e(m_key)}</code>.")
            return

        if raw_cmd == "memo":
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                if args:
                    m_key = args[0].lower()[:40]
                    val = await conn.fetchval(
                        "SELECT memo_value FROM krish_bot_memos WHERE user_id = $1 AND memo_key = $2",
                        user.id,
                        m_key,
                    )
                    if val is None:
                        await message.reply_text(f"No memo found for <code>{e(m_key)}</code>.")
                    else:
                        await message.reply_text(f"<b>Memo [{e(m_key)}]:</b>\n{e(val)}")
                else:
                    rows = await conn.fetch(
                        "SELECT memo_key FROM krish_bot_memos WHERE user_id = $1 ORDER BY memo_key LIMIT 25",
                        user.id,
                    )
                    if not rows:
                        await message.reply_text("You have no saved memos. Use <code>/save &lt;key&gt; &lt;text&gt;</code>.")
                    else:
                        keys = ", ".join(f"<code>{e(r['memo_key'])}</code>" for r in rows)
                        await message.reply_text(f"<b>Your Saved Memos:</b>\n{keys}")
            return

        if raw_cmd == "forget":
            if not args:
                await message.reply_text("Usage: <code>/forget &lt;key&gt;</code>")
                return
            m_key = args[0].lower()[:40]
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                res = await conn.execute(
                    "DELETE FROM krish_bot_memos WHERE user_id = $1 AND memo_key = $2",
                    user.id,
                    m_key,
                )
            await message.reply_text(
                f"Deleted memo <code>{e(m_key)}</code>." if res.endswith("1") else f"Memo <code>{e(m_key)}</code> not found."
            )
            return

        if raw_cmd in ("hug", "slap", "roast", "bonk", "pat"):
            target = await resolve_target_user(client, message, args)
            tname = target[2] if target else (raw_args or "everyone")
            actor = display_name_of(u_row)
            if raw_cmd == "roast":
                line = random.choice(ROAST_LINES).format(t=f"<b>{e(tname)}</b>")
                await message.reply_text(line)
            else:
                verbs = {
                    "hug": "gave a warm hug to",
                    "slap": "playfully slapped",
                    "bonk": "bonked",
                    "pat": "gently patted",
                }
                await message.reply_text(f"<b>{e(actor)}</b> {verbs[raw_cmd]} <b>{e(tname)}</b>!")
            return

        if raw_cmd == "tr":
            lang_aliases = {
                "en": "en", "eng": "en", "english": "en", "angrezi": "en",
                "hi": "hi", "hin": "hi", "hindi": "hi", "hinglish": "hi",
                "ur": "ur", "urdu": "ur", "es": "es", "spanish": "es",
                "fr": "fr", "french": "fr", "de": "de", "german": "de",
                "ar": "ar", "arabic": "ar", "ru": "ru", "russian": "ru",
                "ja": "ja", "jp": "ja", "japanese": "ja",
                "ko": "ko", "korean": "ko", "zh": "zh-CN", "chinese": "zh-CN",
                "pt": "pt", "portuguese": "pt", "it": "it", "italian": "it",
                "tr": "tr", "turkish": "tr", "bn": "bn", "bengali": "bn", "bangla": "bn",
                "pa": "pa", "punjabi": "pa", "ta": "ta", "tamil": "ta",
                "te": "te", "telugu": "te", "mr": "mr", "marathi": "mr",
                "gu": "gu", "gujarati": "gu", "ne": "ne", "nepali": "ne",
            }
            reply_msg = message.reply_to_message
            reply_src = (
                (reply_msg.text or reply_msg.caption or "").strip()
                if reply_msg
                else ""
            )
            first_token = args[0].lower() if args else ""
            resolved_first = lang_aliases.get(first_token)
            if resolved_first and len(args) > 1:
                explicit_lang = True
                target_lang = resolved_first
                src_text = raw_args[len(args[0]) :].strip() or reply_src
            elif resolved_first and len(args) == 1 and reply_src:
                explicit_lang = True
                target_lang = resolved_first
                src_text = reply_src
            else:
                explicit_lang = False
                target_lang = "en"
                src_text = raw_args or reply_src

            if not src_text:
                await message.reply_text(
                    "Usage: <code>/tr &lt;lang_or_text&gt;</code> (e.g. <code>/tr en kaise ho</code>, "
                    "<code>/tr hindi hello</code>, or reply to a message with <code>/tr</code>)"
                )
                return

            async def _fetch_translate(text_val: str, tl_val: str) -> tuple[str | None, str | None]:
                async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
                    try:
                        async with session.get(
                            "https://translate.googleapis.com/translate_a/single",
                            params={"client": "gtx", "sl": "auto", "tl": tl_val, "dt": "t", "q": text_val[:1500]},
                            headers={"User-Agent": "Mozilla/5.0"},
                        ) as resp:
                            if resp.status == 200:
                                payload = await resp.json()
                                out = "".join(seg[0] for seg in (payload[0] or []) if seg and seg[0]).strip()
                                det = payload[2] if len(payload) > 2 and isinstance(payload[2], str) else None
                                if out:
                                    return out, det
                    except Exception:
                        pass
                    try:
                        pair = f"{'en' if tl_val == 'hi' else 'hi'}|{tl_val}"
                        async with session.get(
                            "https://api.mymemory.translated.net/get",
                            params={"q": text_val[:500], "langpair": pair},
                        ) as resp:
                            if resp.status == 200:
                                mm = await resp.json()
                                out = (mm.get("responseData") or {}).get("translatedText", "").strip()
                                if out and mm.get("responseStatus") != 403:
                                    return out, None
                    except Exception:
                        pass
                return None, None

            translated, detected_src = await _fetch_translate(src_text, target_lang)
            if not explicit_lang and translated and target_lang == "en" and (
                detected_src == "en" or translated.lower() == src_text.lower()
            ):
                hi_out, hi_det = await _fetch_translate(src_text, "hi")
                if hi_out and hi_out.lower() != src_text.lower():
                    translated, detected_src, target_lang = hi_out, hi_det, "hi"

            if not translated:
                await message.reply_text("Translation service is temporarily unavailable. Please try again.")
                return
            src_note = f" · from {e(detected_src)}" if detected_src else ""
            await message.reply_text(f"<b>Translated ({e(target_lang)}{src_note}):</b>\n{e(translated)}")
            return

        if raw_cmd == "mmf":
            text_src = raw_args or (message.reply_to_message.text if message.reply_to_message and message.reply_to_message.text else "")
            if not text_src:
                await message.reply_text("Usage: <code>/mmf TOP TEXT ; BOTTOM TEXT</code>")
                return
            if ";" in text_src:
                top_t, bot_t = [p.strip().upper() for p in text_src.split(";", 1)]
                await message.reply_text(f"<code>╔══════════════════╗\n  {e(top_t)}\n  ──────────────\n  {e(bot_t)}\n╚══════════════════╝</code>")
            else:
                await message.reply_text(f"<b>{e(text_src.upper())}</b>")
            return

        if raw_cmd == "font":
            if not raw_args:
                await message.reply_text("Usage: <code>/font &lt;text&gt;</code>")
                return
            await message.reply_text(
                f"<b>Styled Fonts:</b>\n\n"
                f"• Bold: {e(stylize_font(raw_args, 'bold'))}\n"
                f"• Mono: {e(stylize_font(raw_args, 'mono'))}\n"
                f"• Script: {e(stylize_font(raw_args, 'script'))}"
            )
            return

    # ------------------------------------------------------------------
    # CALLBACK QUERY HANDLERS (MINES, CRASH, QUIZ, TICTACTOE, MARRIAGE)
    # ------------------------------------------------------------------
    @app.on_callback_query()
    async def handle_callbacks(client: Client, cb: CallbackQuery) -> None:
        data = cb.data or ""
        user = cb.from_user
        chat = cb.message.chat if cb.message else None
        if not user or not chat:
            return
        await db.ensure_user(user.id, user.username, user.first_name or "Member")

        if data.startswith("marry:"):
            _, decision, prop_id_s, target_id_s = data.split(":")
            prop_id, target_id = int(prop_id_s), int(target_id_s)
            if user.id != target_id:
                await cb.answer("Only the proposed user can answer this.", show_alert=True)
                return
            PENDING_PROPOSALS.pop((chat.id, target_id), None)
            if decision == "yes":
                now = time.time()
                assert db.pool is not None
                async with db.pool.acquire() as conn:
                    async with conn.transaction():
                        await conn.execute(
                            "UPDATE krish_bot_users SET partner_id = $1, married_at = $2 WHERE user_id = $3",
                            target_id, now, prop_id
                        )
                        await conn.execute(
                            "UPDATE krish_bot_users SET partner_id = $1, married_at = $2 WHERE user_id = $3",
                            prop_id, now, target_id
                        )
                await cb.message.edit_text("<b>Congratulations!</b> The proposal was accepted and recorded in PostgreSQL!")
            else:
                await cb.message.edit_text("The proposal was declined.")
            await cb.answer()
            return

        if data.startswith("mn:"):
            parts = data.split(":")
            action = parts[1]
            owner_id = int(parts[2])
            if user.id != owner_id:
                await cb.answer("This Mines board belongs to another player.", show_alert=True)
                return
            key = (chat.id, f"mines:{owner_id}")
            st = ACTIVE_GAMES.get(key)
            if not st or not st["active"]:
                await cb.answer("Game already ended.", show_alert=True)
                return
            if action == "cash":
                st["active"] = False
                ACTIVE_GAMES.pop(key, None)
                mult = round(1.0 + len(st["opened"]) * 0.25, 2)
                payout = int(st["wager"] * mult)
                updated = await db.atomic_reward(
                    owner_id, payout, 20, tx_type="mines_win", description=f"Mines cashout {mult}x",
                    game_chat_id=chat.id, game_type="mines", wager=st["wager"], outcome="win"
                )
                await cb.message.edit_text(
                    f"<b>Mines Cashed Out ({mult}x)!</b>\nPayout: <b>+{payout:,} coins</b> (+20 XP)\nBalance: <b>{updated['coins']:,}</b>"
                )
                await cb.answer("Cashed out!")
                return
            idx = int(parts[3])
            if idx in st["opened"]:
                await cb.answer()
                return
            if idx in st["bombs"]:
                st["active"] = False
                ACTIVE_GAMES.pop(key, None)
                await db.atomic_reward(
                    owner_id, 0, 5, game_chat_id=chat.id, game_type="mines", wager=st["wager"], outcome="loss"
                )
                await cb.message.edit_text(f"<b>BOOM!</b> You hit a mine and lost <b>{st['wager']:,} coins</b>.")
                await cb.answer("Boom!")
                return
            st["opened"].add(idx)
            mult = round(1.0 + len(st["opened"]) * 0.25, 2)
            await cb.message.edit_text(
                f"<b>5x5 Mines — Safe Tiles: {len(st['opened'])} | Multiplier: {mult}x</b>",
                reply_markup=_build_mines_keyboard(owner_id, st),
            )
            await cb.answer("Safe!")
            return

        if data.startswith("cr:"):
            _, action, owner_id_s = data.split(":")
            owner_id = int(owner_id_s)
            if user.id != owner_id:
                await cb.answer("This Crash session belongs to another player.", show_alert=True)
                return
            key = (chat.id, f"crash:{owner_id}")
            st = ACTIVE_GAMES.get(key)
            if not st or not st["active"]:
                await cb.answer("Crash round already finished.", show_alert=True)
                return
            if action == "cash":
                st["active"] = False
                ACTIVE_GAMES.pop(key, None)
                payout = int(st["wager"] * st["mult"])
                updated = await db.atomic_reward(
                    owner_id, payout, 20, tx_type="crash_win", description=f"Crash {st['mult']}x",
                    game_chat_id=chat.id, game_type="crash", wager=st["wager"], outcome="win"
                )
                await cb.message.edit_text(
                    f"<b>Cashed Out at {st['mult']:.2f}x!</b>\nWon <b>+{payout:,} coins</b>! Balance: <b>{updated['coins']:,}</b>"
                )
                await cb.answer("Cashed out!")
                return
            st["mult"] = round(st["mult"] + 0.35, 2)
            if st["mult"] >= st["crash_at"]:
                st["active"] = False
                ACTIVE_GAMES.pop(key, None)
                await db.atomic_reward(
                    owner_id, 0, 5, game_chat_id=chat.id, game_type="crash", wager=st["wager"], outcome="loss"
                )
                await cb.message.edit_text(
                    f"<b>CRASHED at {st['crash_at']:.2f}x!</b> You lost <b>{st['wager']:,} coins</b>."
                )
                await cb.answer("Crashed!")
                return
            payout_now = int(st["wager"] * st["mult"])
            kb = InlineKeyboardMarkup(
                [[
                    InlineKeyboardButton("Climb (+0.35x)", callback_data=f"cr:step:{owner_id}"),
                    InlineKeyboardButton(f"Cash Out ({payout_now:,} coins)", callback_data=f"cr:cash:{owner_id}"),
                ]]
            )
            await cb.message.edit_text(
                f"<b>Crash — Current Multiplier: {st['mult']:.2f}x</b>\nCash Out now for <b>{payout_now:,} coins</b> or push your luck!",
                reply_markup=kb,
            )
            await cb.answer(f"{st['mult']:.2f}x!")
            return

        if data.startswith("qz:"):
            _, gid_prefix, gid_num, choice_s = data.split(":")
            gid = f"{gid_prefix}:{gid_num}"
            key = (chat.id, gid)
            st = ACTIVE_GAMES.get(key)
            if not st or st["answered"]:
                await cb.answer("This question has already been answered.", show_alert=True)
                return
            choice = int(choice_s)
            if choice == st["correct"]:
                st["answered"] = True
                ACTIVE_GAMES.pop(key, None)
                await db.atomic_reward(
                    user.id, 75, 25, tx_type=f"{st['type']}_win", description="Quiz correct",
                    game_chat_id=chat.id, game_type=st["type"], wager=0, outcome="win"
                )
                await cb.message.edit_text(
                    f"<b>Correct!</b> <b>{e(user.first_name)}</b> answered first and won <b>+75 coins</b> &amp; <b>+25 XP</b>!"
                )
                await cb.answer("Correct! +75 coins")
            else:
                await cb.answer("Incorrect! Try again.", show_alert=False)
            return

        if data.startswith("ttt:"):
            idx = int(data.split(":")[1])
            key = (chat.id, "tictac")
            st = ACTIVE_GAMES.get(key)
            if not st or not st["active"]:
                await cb.answer("No active Tic-Tac-Toe game.", show_alert=True)
                return
            if st["board"][idx] != " ":
                await cb.answer("Square already taken.", show_alert=False)
                return
            if st["turn"] == "X":
                if user.id != st["x_user"]:
                    await cb.answer("It is Player X's turn.", show_alert=True)
                    return
                st["board"][idx] = "X"
                st["turn"] = "O"
            else:
                if st["o_user"] is None and user.id != st["x_user"]:
                    st["o_user"] = user.id
                if user.id != st["o_user"]:
                    await cb.answer("It is Player O's turn.", show_alert=True)
                    return
                st["board"][idx] = "O"
                st["turn"] = "X"

            winner = _check_ttt_winner(st["board"])
            if winner:
                st["active"] = False
                ACTIVE_GAMES.pop(key, None)
                if winner == "DRAW":
                    await cb.message.edit_text("<b>Tic-Tac-Toe — Draw!</b>", reply_markup=_build_ttt_keyboard(st["board"]))
                else:
                    win_uid = st["x_user"] if winner == "X" else st["o_user"]
                    if win_uid:
                        await db.atomic_reward(
                            win_uid, 100, 30, tx_type="tictac_win", description="Tic-Tac-Toe win",
                            game_chat_id=chat.id, game_type="tictac", wager=0, outcome="win"
                        )
                    await cb.message.edit_text(
                        f"<b>Player {winner} Wins Tic-Tac-Toe!</b> (+100 coins &amp; +30 XP)",
                        reply_markup=_build_ttt_keyboard(st["board"]),
                    )
            else:
                await cb.message.edit_text(
                    f"<b>Tic-Tac-Toe</b> — Turn: <b>Player {st['turn']}</b>",
                    reply_markup=_build_ttt_keyboard(st["board"]),
                )
            await cb.answer()
            return

    # ------------------------------------------------------------------
    # PASSIVE GROUP ACTIVITY: XP, WORD CHAIN & AFK WATCHER
    # ------------------------------------------------------------------
    @app.on_message(filters.group & filters.text & ~filters.command(all_cmd_names))
    async def passive_group_tracker(client: Client, message: Message) -> None:
        if not message.from_user or message.from_user.is_bot or not message.text:
            return
        user = message.from_user
        chat = message.chat
        now = time.time()

        u_row = await db.ensure_user(user.id, user.username, user.first_name or "Member")
        await db.ensure_group(chat.id, chat.title or "Group", chat.username)

        # 1. Auto-clear sender AFK
        if u_row["afk_reason"]:
            mins = max(1, int((now - float(u_row["afk_since"] or now)) // 60))
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute("UPDATE krish_bot_users SET afk_reason = NULL, afk_since = 0 WHERE user_id = $1", user.id)
            try:
                await message.reply_text(f"Welcome back, <b>{e(display_name_of(u_row))}</b>! You were AFK for {mins}m.")
            except RPCError:
                pass

        # 2. Notify if replying to an AFK user
        if message.reply_to_message and message.reply_to_message.from_user:
            ru = message.reply_to_message.from_user
            if not ru.is_bot and ru.id != user.id:
                assert db.pool is not None
                async with db.pool.acquire() as conn:
                    afk_row = await conn.fetchrow(
                        "SELECT first_name, custom_name, afk_reason FROM krish_bot_users WHERE user_id = $1 AND afk_reason IS NOT NULL",
                        ru.id,
                    )
                if afk_row:
                    try:
                        await message.reply_text(
                            f"<b>{e(display_name_of(afk_row))}</b> is currently AFK: <i>{e(afk_row['afk_reason'])}</i>"
                        )
                    except RPCError:
                        pass

        # 3. Live Word Chain check
        wc_key = (chat.id, "wordchain")
        if wc_key in ACTIVE_GAMES:
            st = ACTIVE_GAMES[wc_key]
            candidate = message.text.strip().lower()
            if re.fullmatch(r"[a-z]{3,24}", candidate) and st["last_user"] != user.id:
                needed = st["last_word"][-1]
                if candidate.startswith(needed) and candidate not in st["used"]:
                    st["last_word"] = candidate
                    st["used"].add(candidate)
                    st["last_user"] = user.id
                    await db.atomic_reward(user.id, 15, 10, tx_type="wordchain", description=f"Word: {candidate}")
                    try:
                        await message.reply_text(
                            f"Accepted <b>{candidate.upper()}</b> (+15 coins, +10 XP)! Next letter: <b>{candidate[-1].upper()}</b>"
                        )
                    except RPCError:
                        pass

        # 4. Real Group & User Activity XP (20s anti-spam cooldown)
        xp_key = (chat.id, user.id)
        if now - XP_COOLDOWNS.get(xp_key, 0) >= 20.0:
            XP_COOLDOWNS[xp_key] = now
            mult = 1.5 if float(u_row["buff_until"] or 0) > now else 1.0
            xp_add = int(5 * mult)
            coin_add = int(2 * mult)
            assert db.pool is not None
            async with db.pool.acquire() as conn:
                await conn.execute(
                    """
                    UPDATE krish_bot_users
                    SET xp = xp + $1,
                        coins = coins + $2,
                        level = GREATEST(1, ((xp + $1) / 250)::INT + 1),
                        updated_at = NOW()
                    WHERE user_id = $3
                    """,
                    xp_add,
                    coin_add,
                    user.id,
                )
                await conn.execute(
                    "UPDATE krish_bot_groups SET xp = xp + $1, messages = messages + 1, updated_at = NOW() WHERE chat_id = $2",
                    xp_add,
                    chat.id,
                )


def _build_mines_keyboard(owner_id: int, state: Dict[str, Any]) -> InlineKeyboardMarkup:
    rows = []
    for r in range(5):
        row = []
        for c in range(5):
            idx = r * 5 + c
            label = "💎" if idx in state["opened"] else "⬜"
            row.append(InlineKeyboardButton(label, callback_data=f"mn:open:{owner_id}:{idx}"))
        rows.append(row)
    mult = round(1.0 + len(state["opened"]) * 0.25, 2)
    cash_amt = int(state["wager"] * mult)
    rows.append([InlineKeyboardButton(f"Cash Out ({cash_amt:,} coins · {mult}x)", callback_data=f"mn:cash:{owner_id}")])
    return InlineKeyboardMarkup(rows)


def _build_ttt_keyboard(board: List[str]) -> InlineKeyboardMarkup:
    rows = []
    for r in range(3):
        row = []
        for c in range(3):
            idx = r * 3 + c
            cell = board[idx]
            label = "❌" if cell == "X" else ("⭕" if cell == "O" else "▫️")
            row.append(InlineKeyboardButton(label, callback_data=f"ttt:{idx}"))
        rows.append(row)
    return InlineKeyboardMarkup(rows)


def _check_ttt_winner(board: List[str]) -> Optional[str]:
    wins = (
        (0, 1, 2), (3, 4, 5), (6, 7, 8),
        (0, 3, 6), (1, 4, 7), (2, 5, 8),
        (0, 4, 8), (2, 4, 6),
    )
    for a, b, c in wins:
        if board[a] != " " and board[a] == board[b] == board[c]:
            return board[a]
    if " " not in board:
        return "DRAW"
    return None


# ==============================================================================
# AIOHTTP HEALTH & LIVE LEADERBOARD API SERVER
# ==============================================================================
async def start_web_server(bot_client: Client) -> web.AppRunner:
    web_app = web.Application()

    async def handle_root(_request: web.Request) -> web.Response:
        return web.json_response({"service": BOT_TITLE, "status": "online"})

    async def handle_health(_request: web.Request) -> web.Response:
        try:
            db_ms = await db.ping_ms()
            me = await bot_client.get_me()
            return web.json_response(
                {
                    "status": "ok",
                    "bot": {"id": me.id, "username": me.username, "first_name": me.first_name},
                    "database_latency_ms": round(db_ms, 2),
                    "uptime_seconds": int(time.time() - START_TIME),
                    "active_tag_sessions": len(TAG_SESSIONS),
                    "active_games": len(ACTIVE_GAMES),
                }
            )
        except Exception as exc:
            return web.json_response({"status": "error", "error": str(exc)}, status=503)

    async def handle_leaderboard(_request: web.Request) -> web.Response:
        assert db.pool is not None
        async with db.pool.acquire() as conn:
            top_groups = await conn.fetch(
                "SELECT chat_id, title, username, xp, messages FROM krish_bot_groups ORDER BY xp DESC LIMIT 20"
            )
            top_users = await conn.fetch(
                "SELECT user_id, first_name, custom_name, xp, level, coins, aura FROM krish_bot_users ORDER BY xp DESC LIMIT 20"
            )
        return web.json_response(
            {
                "groups": [dict(r) for r in top_groups],
                "users": [dict(r) for r in top_users],
            }
        )

    web_app.router.add_get("/", handle_root)
    web_app.router.add_get("/health", handle_health)
    web_app.router.add_get("/api/leaderboard", handle_leaderboard)

    runner = web.AppRunner(web_app)
    await runner.setup()
    site = web.TCPSite(runner, "0.0.0.0", WEB_PORT)
    await site.start()
    logger.info("HTTP health/API server listening on 0.0.0.0:%s", WEB_PORT)
    return runner


# ==============================================================================
# MAIN LIFECYCLE WITH GRACEFUL SHUTDOWN
# ==============================================================================
async def main() -> None:
    await db.connect()
    bot = create_bot_client()
    register_handlers(bot)

    await bot.start()
    me = await bot.get_me()
    logger.info("Pyrogram bot connected as @%s (id=%s)", me.username, me.id)

    try:
        # Register up to 100 Telegram BotCommand entries cleanly
        await bot.set_bot_commands([BotCommand(cmd, desc[:256]) for cmd, desc in ALL_COMMAND_SPECS[:100]])
        logger.info("Synced %d Telegram bot commands.", min(100, len(ALL_COMMAND_SPECS)))
    except RPCError as exc:
        logger.warning("Could not sync bot commands: %s", exc)

    runner = await start_web_server(bot)

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    logger.info("%s is running. Press Ctrl+C to shut down gracefully.", BOT_TITLE)
    await stop_event.wait()

    logger.info("Shutting down %s gracefully...", BOT_TITLE)
    for sess in TAG_SESSIONS.values():
        sess["stop"] = True
    for task in list(BACKGROUND_TASKS):
        task.cancel()
    await runner.cleanup()
    await bot.stop()
    await db.close()
    logger.info("Shutdown complete.")


if __name__ == "__main__":
    asyncio.run(main())

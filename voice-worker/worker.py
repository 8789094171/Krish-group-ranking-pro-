"""
KRISH GROUP RANKING PRO — Production Telegram Voice Chat Worker (Pyrogram + PyTgCalls / NTgCalls)

Maintains real MTProto Telegram Group Voice Chat audio streams and exposes a
shared-secret HTTP API consumed exclusively by the KRISH GROUP RANKING PRO
Node.js backend.

Security & Honesty Guarantees:
- Ordinary Telegram Bot API tokens CANNOT join or stream in group voice chats.
- This worker requires server-side MTProto assistant credentials:
  TG_API_ID, TG_API_HASH, TG_ASSISTANT_SESSION, and MUSIC_WORKER_SECRET.
- /health NEVER reports ok=True or status="connected" unless Pyrogram has
  actually authenticated the assistant account (verified via get_me()) AND
  PyTgCalls has started cleanly.
- Never expose session strings, API hashes, or MUSIC_WORKER_SECRET in responses
  or logs.
"""

from __future__ import annotations

import asyncio
import collections
import hmac
import ipaddress
import logging
import os
import shutil
import socket
import time
from typing import Any, Deque, Dict, Optional
from urllib.parse import urlparse

import aiohttp
from aiohttp import web

try:
    from pyrogram import Client
    from pytgcalls import PyTgCalls
    from pytgcalls.types import MediaStream, StreamAudioEnded
    try:
        from pytgcalls.types import AudioQuality
    except ImportError:
        AudioQuality = None  # type: ignore[assignment]
    try:
        from pytgcalls.types.calls import Call
    except ImportError:
        Call = None  # type: ignore[assignment]
    PYTGCALLS_IMPORT_ERROR: Optional[str] = None
except Exception as import_exc:  # pragma: no cover
    Client = None  # type: ignore[assignment]
    PyTgCalls = None  # type: ignore[assignment]
    MediaStream = None  # type: ignore[assignment]
    StreamAudioEnded = None  # type: ignore[assignment]
    AudioQuality = None  # type: ignore[assignment]
    Call = None  # type: ignore[assignment]
    PYTGCALLS_IMPORT_ERROR = str(import_exc)

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO"),
    format="%(asctime)s [%(levelname)s] [KrishMusicWorker] %(message)s",
)
logger = logging.getLogger("krish-music-worker")

WORKER_PORT = int(os.environ.get("PORT", "8080"))
WORKER_SECRET = os.environ.get("MUSIC_WORKER_SECRET", "").strip()
BACKEND_CALLBACK_URL = os.environ.get("BACKEND_CALLBACK_URL", "").strip().rstrip("/")
BACKEND_HOST = urlparse(BACKEND_CALLBACK_URL).hostname if BACKEND_CALLBACK_URL else None

TG_API_ID = int(os.environ.get("TG_API_ID", "0") or "0")
TG_API_HASH = os.environ.get("TG_API_HASH", "").strip()
TG_ASSISTANT_SESSION = os.environ.get("TG_ASSISTANT_SESSION", "").strip()

started_at = time.time()
active_sessions: Dict[int, Dict[str, Any]] = {}
chat_locks: Dict[int, asyncio.Lock] = {}
recent_errors: Deque[Dict[str, Any]] = collections.deque(maxlen=30)

pyro_client: Optional[Any] = None
tgcalls: Optional[Any] = None
assistant_authorized = False
assistant_user: Optional[Dict[str, Any]] = None
worker_ready = False
worker_error: Optional[str] = None
ffmpeg_available = shutil.which("ffmpeg") is not None


def record_worker_error(event: str, message: str, chat_id: Optional[int] = None) -> None:
    entry = {
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "event": event,
        "chatId": str(chat_id) if chat_id is not None else None,
        "message": str(message)[:500],
    }
    recent_errors.appendleft(entry)
    logger.error("[%s] chat_id=%s %s", event, chat_id, message)


def get_chat_lock(chat_id: int) -> asyncio.Lock:
    lock = chat_locks.get(chat_id)
    if lock is None:
        lock = asyncio.Lock()
        chat_locks[chat_id] = lock
    return lock


def verify_secret(request: web.Request) -> bool:
    if not WORKER_SECRET:
        return False
    provided = request.headers.get("X-Music-Worker-Secret", "").strip()
    if not provided:
        return False
    return hmac.compare_digest(provided, WORKER_SECRET)


def validate_stream_url(raw_url: str) -> Optional[str]:
    """Validate stream URL against unsafe schemes, control chars, and internal SSRF targets."""
    if not raw_url or any(ch in raw_url for ch in ("\r", "\n", "\x00", " ")):
        return "Stream URL contains invalid whitespace or control characters."
    parsed = urlparse(raw_url)
    if parsed.scheme not in ("https", "http"):
        return "Stream URL must use https:// or http://."
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return "Stream URL is missing a valid hostname."

    # Explicitly allow the configured main backend host for signed private track streams
    if BACKEND_HOST and host == BACKEND_HOST.lower():
        return None

    if parsed.scheme != "https":
        return "External audio stream URLs must use HTTPS."
    if host in ("localhost", "metadata.google.internal", "169.254.169.254"):
        return "Local or cloud metadata hostnames are blocked."

    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            return "Private or internal IP addresses are blocked."
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None)
            for info in infos:
                resolved_ip = ipaddress.ip_address(info[4][0])
                if (
                    resolved_ip.is_private
                    or resolved_ip.is_loopback
                    or resolved_ip.is_link_local
                    or resolved_ip.is_reserved
                ):
                    return "Audio URL resolves to a blocked private network address."
        except socket.gaierror:
            return "Unable to resolve audio stream hostname."
    return None


def classify_voice_error(exc: Exception) -> str:
    name = type(exc).__name__
    msg = str(exc)
    combined = f"{name}: {msg}".lower()
    if "noactivegroupcall" in combined or "groupcallnotfound" in combined or "groupcall_invalid" in combined:
        return (
            "No active Voice Chat found in this Telegram group. "
            "Start a Group Voice Chat in Telegram first, then run /play again."
        )
    if "usernotparticipant" in combined or "channelprivate" in combined or "peeridinvalid" in combined:
        return (
            "The authorized Music Assistant account is not a member of this group. "
            "Add the assistant account to the group before starting playback."
        )
    if "chatadminrequired" in combined or "chat_write_forbidden" in combined:
        return (
            "The Music Assistant account lacks permission to join or speak in this group Voice Chat."
        )
    if "authkeyunregistered" in combined or "sessionrevoked" in combined or "userdeactivated" in combined:
        return "The Telegram Assistant session was revoked or expired. Re-authorize TG_ASSISTANT_SESSION."
    return f"{name}: {msg}" if msg else name


async def call_tgcalls_method(names: tuple[str, ...], *args: Any) -> Any:
    """Invoke PyTgCalls v2 method with automatic fallback across v2.0 / v2.1+ method names."""
    if tgcalls is None:
        raise RuntimeError("PyTgCalls engine is not initialized.")
    for method_name in names:
        fn = getattr(tgcalls, method_name, None)
        if callable(fn):
            return await fn(*args)
    raise AttributeError(f"Installed PyTgCalls version does not expose any of {names}.")


def build_media_stream(stream_url: str, seek_seconds: int) -> Any:
    ffmpeg_params = f"-ss {seek_seconds}" if seek_seconds > 0 else None
    kwargs: Dict[str, Any] = {}
    if AudioQuality is not None and hasattr(AudioQuality, "HIGH"):
        kwargs["audio_parameters"] = AudioQuality.HIGH
    elif hasattr(MediaStream, "AUDIO_HIGH"):
        kwargs["audio_parameters"] = getattr(MediaStream, "AUDIO_HIGH")

    if hasattr(MediaStream, "Flags") and hasattr(MediaStream.Flags, "IGNORE"):
        kwargs["video_flags"] = MediaStream.Flags.IGNORE

    if ffmpeg_params:
        kwargs["ffmpeg_parameters"] = ffmpeg_params

    return MediaStream(stream_url, **kwargs)


async def notify_backend(event: str, chat_id: int, extra: Optional[Dict[str, Any]] = None) -> None:
    if not BACKEND_CALLBACK_URL or not WORKER_SECRET:
        return
    payload = {"event": event, "telegramChatId": str(chat_id), **(extra or {})}
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
            async with session.post(
                f"{BACKEND_CALLBACK_URL}/api/music/worker/callback",
                json=payload,
                headers={"X-Music-Worker-Secret": WORKER_SECRET},
            ) as resp:
                if resp.status >= 400:
                    body = await resp.text()
                    record_worker_error(
                        "backend_callback_error",
                        f"Callback {event} returned HTTP {resp.status}: {body[:200]}",
                        chat_id,
                    )
    except Exception as exc:
        record_worker_error("backend_callback_failed", f"Callback {event} failed: {exc}", chat_id)


async def handle_live(_request: web.Request) -> web.Response:
    """Always-200 liveness probe for Google Cloud Run startup/liveness checks."""
    return web.json_response(
        {
            "alive": True,
            "service": "krish-music-worker",
            "uptimeSeconds": int(time.time() - started_at),
        },
        status=200,
    )


async def handle_health(_request: web.Request) -> web.Response:
    """
    Honest readiness & authorization health endpoint.
    NEVER reports ok=True or status='connected' without verified MTProto Assistant authorization.
    Returns HTTP 200 so Cloud Run health checks do not crash-loop while credentials are pending;
    callers inspect `ok` and `assistantAuthorized`.
    """
    creds_configured = bool(TG_API_ID and TG_API_HASH and TG_ASSISTANT_SESSION)
    secret_configured = bool(WORKER_SECRET)
    fully_connected = bool(
        worker_ready and assistant_authorized and secret_configured and ffmpeg_available
    )

    if fully_connected:
        status_label = "connected"
    elif not creds_configured or not secret_configured:
        status_label = "pending_authorization"
    else:
        status_label = "error"

    return web.json_response(
        {
            "ok": fully_connected,
            "status": status_label,
            "engine": "pytgcalls-ntgcalls",
            "assistantAuthorized": assistant_authorized,
            "assistantUser": assistant_user,
            "credentialsConfigured": creds_configured,
            "secretConfigured": secret_configured,
            "ffmpegAvailable": ffmpeg_available,
            "uptimeSeconds": int(time.time() - started_at),
            "activeChats": len(active_sessions),
            "activeChatIds": [str(cid) for cid in active_sessions.keys()],
            "error": None if fully_connected else (worker_error or "Assistant authorization pending."),
            "recentErrors": list(recent_errors)[:10],
        },
        status=200,
    )


async def handle_worker_status(request: web.Request) -> web.Response:
    if not verify_secret(request):
        return web.json_response({"ok": False, "error": "Unauthorized worker request."}, status=403)
    return web.json_response(
        {
            "ok": True,
            "assistantAuthorized": assistant_authorized,
            "assistantUser": assistant_user,
            "sessions": {str(k): v for k, v in active_sessions.items()},
        }
    )


async def handle_worker_logs(request: web.Request) -> web.Response:
    if not verify_secret(request):
        return web.json_response({"ok": False, "error": "Unauthorized worker request."}, status=403)
    return web.json_response(
        {
            "ok": True,
            "logs": list(recent_errors),
        }
    )


async def handle_play(request: web.Request) -> web.Response:
    if not verify_secret(request):
        return web.json_response({"ok": False, "error": "Unauthorized worker request."}, status=403)
    if not worker_ready or not assistant_authorized or tgcalls is None:
        return web.json_response(
            {
                "ok": False,
                "error": worker_error
                or "Telegram Assistant MTProto session is not authorized yet. Playback cannot start.",
            },
            status=503,
        )
    if not ffmpeg_available:
        return web.json_response(
            {"ok": False, "error": "ffmpeg is not installed in the voice worker container."},
            status=500,
        )

    try:
        data = await request.json()
        chat_id = int(data["telegramChatId"])
        stream_url = str(data["streamUrl"]).strip()
        seek_seconds = max(0, int(data.get("seekSeconds", 0) or 0))
        volume = max(1, min(200, int(data.get("volume", 100) or 100)))
    except Exception:
        return web.json_response(
            {"ok": False, "error": "Invalid JSON payload: telegramChatId and streamUrl required."},
            status=400,
        )

    url_err = validate_stream_url(stream_url)
    if url_err:
        return web.json_response({"ok": False, "error": url_err}, status=400)

    async with get_chat_lock(chat_id):
        try:
            stream = build_media_stream(stream_url, seek_seconds)
            await tgcalls.play(chat_id, stream)
            if volume != 100:
                try:
                    await call_tgcalls_method(("change_volume", "change_volume_call"), chat_id, volume)
                except Exception as vol_exc:
                    logger.warning("Volume set after play failed for chat %s: %s", chat_id, vol_exc)

            session_id = f"vc-{chat_id}-{int(time.time())}"
            active_sessions[chat_id] = {
                "status": "playing",
                "workerSessionId": session_id,
                "volume": volume,
                "muted": False,
                "startedAt": time.time() - seek_seconds,
                "title": str(data.get("title", ""))[:160],
            }
            logger.info("Playing real Telegram VC stream in chat_id=%s title=%s", chat_id, data.get("title", ""))
            return web.json_response(
                {
                    "ok": True,
                    "status": "playing",
                    "workerSessionId": session_id,
                    "volume": volume,
                }
            )
        except Exception as exc:
            friendly = classify_voice_error(exc)
            record_worker_error("play_failed", friendly, chat_id)
            return web.json_response({"ok": False, "error": friendly}, status=500)


async def handle_control(request: web.Request) -> web.Response:
    if not verify_secret(request):
        return web.json_response({"ok": False, "error": "Unauthorized worker request."}, status=403)
    if not worker_ready or not assistant_authorized or tgcalls is None:
        return web.json_response(
            {"ok": False, "error": worker_error or "Voice worker assistant is not authorized."},
            status=503,
        )

    action = request.match_info["action"]
    try:
        data = await request.json()
        chat_id = int(data["telegramChatId"])
    except Exception:
        return web.json_response({"ok": False, "error": "Valid telegramChatId required."}, status=400)

    async with get_chat_lock(chat_id):
        try:
            if action == "pause":
                await call_tgcalls_method(("pause", "pause_stream"), chat_id)
                if chat_id in active_sessions:
                    active_sessions[chat_id]["status"] = "paused"
            elif action == "resume":
                await call_tgcalls_method(("resume", "resume_stream"), chat_id)
                if chat_id in active_sessions:
                    active_sessions[chat_id]["status"] = "playing"
            elif action == "stop":
                try:
                    await call_tgcalls_method(("leave_call", "leave_group_call"), chat_id)
                finally:
                    active_sessions.pop(chat_id, None)
            elif action == "mute":
                await call_tgcalls_method(("mute", "mute_stream"), chat_id)
                if chat_id in active_sessions:
                    active_sessions[chat_id]["muted"] = True
            elif action == "unmute":
                await call_tgcalls_method(("unmute", "unmute_stream"), chat_id)
                if chat_id in active_sessions:
                    active_sessions[chat_id]["muted"] = False
            elif action == "volume":
                vol = max(1, min(200, int(data.get("volume", 100))))
                await call_tgcalls_method(("change_volume", "change_volume_call"), chat_id, vol)
                if chat_id in active_sessions:
                    active_sessions[chat_id]["volume"] = vol
            else:
                return web.json_response({"ok": False, "error": f"Unsupported action: {action}"}, status=400)

            return web.json_response({"ok": True, "action": action, "chatId": str(chat_id)})
        except Exception as exc:
            friendly = classify_voice_error(exc)
            record_worker_error(f"control_{action}_failed", friendly, chat_id)
            return web.json_response({"ok": False, "error": friendly}, status=500)


async def start_mtproto_client() -> None:
    global pyro_client, tgcalls, worker_ready, worker_error, assistant_authorized, assistant_user

    if PYTGCALLS_IMPORT_ERROR:
        worker_ready = False
        assistant_authorized = False
        worker_error = f"PyTgCalls/Pyrogram dependencies unavailable: {PYTGCALLS_IMPORT_ERROR}"
        record_worker_error("startup_import_error", worker_error)
        return

    if not WORKER_SECRET:
        worker_ready = False
        assistant_authorized = False
        worker_error = "MUSIC_WORKER_SECRET is not set. Configure it in Secret Manager before enabling playback."
        logger.warning(worker_error)
        return

    if not (TG_API_ID and TG_API_HASH and TG_ASSISTANT_SESSION):
        worker_ready = False
        assistant_authorized = False
        worker_error = (
            "Assistant authorization pending: set TG_API_ID, TG_API_HASH, and TG_ASSISTANT_SESSION "
            "via Google Cloud Secret Manager."
        )
        logger.warning(worker_error)
        return

    try:
        pyro_client = Client(
            name="krish_music_assistant",
            api_id=TG_API_ID,
            api_hash=TG_API_HASH,
            session_string=TG_ASSISTANT_SESSION,
            in_memory=True,
        )
        tgcalls = PyTgCalls(pyro_client)

        @tgcalls.on_update()
        async def on_call_update(_client: Any, update: Any) -> None:
            if StreamAudioEnded is not None and isinstance(update, StreamAudioEnded):
                chat_id = update.chat_id
                logger.info("Track ended in chat_id=%s; triggering backend queue advance.", chat_id)
                active_sessions.pop(chat_id, None)
                await notify_backend("track_ended", chat_id)
            elif Call is not None and isinstance(update, Call):
                status = getattr(update, "status", None)
                idle_status = getattr(getattr(Call, "Status", None), "IDLE", None)
                if idle_status is not None and status == idle_status:
                    active_sessions.pop(update.chat_id, None)
                    await notify_backend("call_ended", update.chat_id)

        await tgcalls.start()
        me = await pyro_client.get_me()
        assistant_authorized = True
        assistant_user = {
            "id": int(me.id),
            "username": getattr(me, "username", None),
            "firstName": getattr(me, "first_name", "") or "Assistant",
        }
        worker_ready = True
        worker_error = None
        logger.info(
            "PyTgCalls MTProto worker connected as @%s (id=%s)",
            assistant_user["username"] or "no_username",
            assistant_user["id"],
        )
    except Exception as exc:
        assistant_authorized = False
        assistant_user = None
        worker_ready = False
        worker_error = classify_voice_error(exc)
        record_worker_error("mtproto_startup_failed", worker_error)


watchdog_task: Optional[asyncio.Task[Any]] = None


async def monitor_mtproto_health() -> None:
    """Crash-recovery watchdog: restarts MTProto client if credentials are set and connection drops."""
    backoff_seconds = 10
    while True:
        await asyncio.sleep(30)
        creds_ready = bool(WORKER_SECRET and TG_API_ID and TG_API_HASH and TG_ASSISTANT_SESSION)
        if not creds_ready or PYTGCALLS_IMPORT_ERROR:
            continue
        is_connected = bool(pyro_client is not None and getattr(pyro_client, "is_connected", False))
        if worker_ready and assistant_authorized and is_connected:
            backoff_seconds = 10
            continue
        record_worker_error(
            "mtproto_watchdog_reconnect",
            f"MTProto voice worker disconnected; attempting automatic recovery (backoff {backoff_seconds}s).",
        )
        active_sessions.clear()
        await start_mtproto_client()
        if not worker_ready:
            await asyncio.sleep(backoff_seconds)
            backoff_seconds = min(120, backoff_seconds * 2)


async def on_worker_startup(_app: web.Application) -> None:
    global watchdog_task
    await start_mtproto_client()
    watchdog_task = asyncio.create_task(monitor_mtproto_health())


async def cleanup_worker(_app: web.Application) -> None:
    global tgcalls, pyro_client, worker_ready, assistant_authorized, watchdog_task
    logger.info("Gracefully shutting down Krish Music Worker...")
    worker_ready = False
    if watchdog_task is not None:
        watchdog_task.cancel()
        try:
            await watchdog_task
        except asyncio.CancelledError:
            pass
        watchdog_task = None
    for chat_id in list(active_sessions.keys()):
        try:
            if tgcalls is not None:
                await call_tgcalls_method(("leave_call", "leave_group_call"), chat_id)
            await notify_backend("call_ended", chat_id)
        except Exception:
            pass
    active_sessions.clear()
    if pyro_client is not None:
        try:
            await pyro_client.stop()
        except Exception:
            pass
    assistant_authorized = False


def create_app() -> web.Application:
    app = web.Application()
    app.router.add_get("/live", handle_live)
    app.router.add_get("/health", handle_health)
    app.router.add_get("/voice/status", handle_worker_status)
    app.router.add_get("/voice/logs", handle_worker_logs)
    app.router.add_post("/voice/play", handle_play)
    app.router.add_post("/voice/{action}", handle_control)
    app.on_startup.append(on_worker_startup)
    app.on_cleanup.append(cleanup_worker)
    return app


if __name__ == "__main__":
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    application = create_app()
    web.run_app(application, host="0.0.0.0", port=WORKER_PORT)

"""
KRISH GROUP RANKING PRO — Production Telegram Voice Worker
Stack: Python + Pyrogram/pyrogrammod + PyTgCalls 3.0.0 + NTgCalls 3.x + yt-dlp + FastAPI

Endpoints:
- GET  /health
- GET  /worker/status        (authenticated)
- GET  /queue                (authenticated, ?chat_id=...)
- POST /resolve              (authenticated)
- POST /play                 (authenticated)
- POST /pause                (authenticated)
- POST /resume               (authenticated)
- POST /skip                 (authenticated)
- POST /stop                 (authenticated)
- POST /volume               (authenticated)
- POST /shuffle              (authenticated)
- POST /loop                 (authenticated)
- POST /autoplay             (authenticated)
- POST /remove               (authenticated)
- POST /clearqueue           (authenticated)
- POST /voice/control        (authenticated unified dispatcher)
"""

import asyncio
import base64
import hmac
import importlib.metadata
import ipaddress
import json
import logging
import os
import random
import re
import shutil
import socket
import struct
import time
import urllib.parse
import urllib.request
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from youtube_api import (
    DownloadFailedError,
    SongNotFoundError,
    YouTubeError,
    is_playlist_url,
    is_youtube_url,
    youtube_api,
)

logging.basicConfig(
    level=os.environ.get("LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s [%(levelname)s] krish-voice-worker: %(message)s",
)
logger = logging.getLogger("krish-voice-worker")

PORT = int(os.environ.get("PORT", "8080") or "8080")
WORKER_SECRET = (
    os.environ.get("WORKER_SECRET") or os.environ.get("MUSIC_WORKER_SECRET") or ""
).strip()
TG_API_ID = int(
    os.environ.get("TG_API_ID") or os.environ.get("TELEGRAM_API_ID") or "0" or "0"
)
TG_API_HASH = (
    os.environ.get("TG_API_HASH") or os.environ.get("TELEGRAM_API_HASH") or ""
).strip()
TG_ASSISTANT_SESSION = (
    os.environ.get("TG_ASSISTANT_SESSION")
    or os.environ.get("PYROGRAM_SESSION_STRING")
    or ""
).strip()

STARTED_AT = time.time()
MAX_QUEUE_SIZE = 50


def _pkg_version(name: str) -> Optional[str]:
    try:
        return importlib.metadata.version(name)
    except Exception:
        return None


@dataclass
class QueueTrack:
    title: str
    source_ref: str
    artist: str = "Unknown Artist"
    video_id: Optional[str] = None
    webpage_url: Optional[str] = None
    thumbnail: Optional[str] = None
    file_path: Optional[str] = None
    stream_url: Optional[str] = None
    requested_by: Optional[str] = None
    duration_seconds: int = 0
    source: str = "youtube"
    fallback_note: Optional[str] = None
    started_at: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "title": self.title,
            "artist": self.artist,
            "sourceRef": self.source_ref,
            "videoId": self.video_id,
            "url": self.webpage_url,
            "thumbnail": self.thumbnail,
            "requestedBy": self.requested_by,
            "durationSeconds": self.duration_seconds,
            "source": self.source,
            "fallbackNote": self.fallback_note,
            "startedAt": self.started_at,
        }


@dataclass
class ChatVoiceState:
    chat_id: int
    status: Literal["idle", "playing", "paused", "stopped"] = "idle"
    current: Optional[QueueTrack] = None
    queue: List[QueueTrack] = field(default_factory=list)
    volume: int = 100
    shuffle: bool = False
    loop: Literal["off", "track", "queue"] = "off"
    autoplay: bool = False
    played_ids: List[str] = field(default_factory=list)
    last_error: Optional[str] = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def to_dict(self) -> Dict[str, Any]:
        elapsed = 0
        if self.current and self.current.started_at and self.status in ("playing", "paused"):
            elapsed = max(0, int(time.time() - self.current.started_at))
        return {
            "chatId": self.chat_id,
            "status": self.status,
            "current": self.current.to_dict() if self.current else None,
            "queue": [t.to_dict() for t in self.queue],
            "queueLength": len(self.queue),
            "volume": self.volume,
            "shuffle": self.shuffle,
            "loop": self.loop,
            "autoplay": self.autoplay,
            "elapsedSeconds": elapsed,
            "lastError": self.last_error,
        }


CHAT_STATES: Dict[int, ChatVoiceState] = {}

pyro_client: Optional[Any] = None
tgcalls_client: Optional[Any] = None
assistant_username: Optional[str] = None
assistant_user_id: Optional[int] = None
assistant_authorized: bool = False
init_error: Optional[str] = None


def _get_chat_state(chat_id: int) -> ChatVoiceState:
    if chat_id not in CHAT_STATES:
        CHAT_STATES[chat_id] = ChatVoiceState(chat_id=chat_id)
    return CHAT_STATES[chat_id]


def _extract_secret(
    x_worker_secret: Optional[str], authorization: Optional[str]
) -> str:
    if x_worker_secret and x_worker_secret.strip():
        return x_worker_secret.strip()
    if authorization and authorization.strip().lower().startswith("bearer "):
        return authorization.strip()[7:].strip()
    return ""


async def require_worker_auth(
    x_worker_secret: Optional[str] = Header(default=None, alias="X-Worker-Secret"),
    authorization: Optional[str] = Header(default=None, alias="Authorization"),
) -> None:
    if not WORKER_SECRET:
        raise HTTPException(
            status_code=503,
            detail="WORKER_SECRET is not configured on the voice worker.",
        )
    candidate = _extract_secret(x_worker_secret, authorization)
    if not candidate or not hmac.compare_digest(candidate, WORKER_SECRET):
        raise HTTPException(status_code=401, detail="Unauthorized worker secret.")


def _validate_public_url(raw_url: str) -> str:
    parsed = urlparse(raw_url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Only valid http:// or https:// stream URLs are allowed.")
    host = parsed.hostname.strip().lower().strip("[]")
    if host in ("localhost", "0.0.0.0", "::", "::1") or host.endswith(
        (".localhost", ".local", ".internal")
    ):
        raise ValueError("Loopback and internal hostnames are blocked.")
    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            addr_str = str(info[4][0]).split("%")[0]
            ip = ipaddress.ip_address(addr_str)
            if (
                ip.is_private
                or ip.is_loopback
                or ip.is_link_local
                or ip.is_reserved
                or ip.is_multicast
                or ip.is_unspecified
            ):
                raise ValueError("Private, loopback, or metadata IP targets are blocked.")
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(f"Unable to resolve external media host: {type(exc).__name__}") from exc
    return raw_url


LOCAL_LIBRARY_AUDIO_RE = re.compile(r"^http://127\.0\.0\.1:(\d+)/api/music/audio/\d+$")
MAIN_APP_PORT = str(os.environ.get("MAIN_APP_PORT") or "3000").strip()


def _is_trusted_local_media_url(raw_url: str) -> bool:
    m = LOCAL_LIBRARY_AUDIO_RE.fullmatch(raw_url.strip())
    return bool(m and m.group(1) == MAIN_APP_PORT)


def _http_get_json_sync(url: str) -> Optional[Dict[str, Any]]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "KRISH-VOICE-WORKER/3.0"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=8.0) as resp:
        if resp.status != 200:
            return None
        return json.loads(resp.read().decode("utf-8", errors="ignore"))


async def _search_audius_stream(query: str) -> Optional[QueueTrack]:
    encoded = urllib.parse.quote(query)
    try:
        data = await asyncio.to_thread(
            _http_get_json_sync,
            f"https://discoveryprovider.audius.co/v1/tracks/search?query={encoded}&app_name=krish",
        )
        tracks = (data or {}).get("data") or []
        for tr in tracks[:3]:
            tid = tr.get("id")
            if tid and tr.get("is_streamable", True):
                stream_url = f"https://discoveryprovider.audius.co/v1/tracks/{tid}/stream?app_name=krish"
                _validate_public_url(stream_url)
                user = tr.get("user") or {}
                return QueueTrack(
                    title=str(tr.get("title") or query)[:140],
                    artist=str(user.get("name") or "Audius Artist")[:90],
                    source_ref=query,
                    stream_url=stream_url,
                    duration_seconds=int(tr.get("duration") or 0),
                    source="audius",
                )
    except Exception:
        return None
    return None


async def _prepare_track_media(track: QueueTrack) -> str:
    """
    Resolve and prepare a playable local audio file or validated audio stream URL for PyTgCalls.
    Populates rich metadata on `track` and returns the media path/URL to pass into MediaStream.
    """
    ref = (track.webpage_url or track.source_ref or track.title or "").strip()
    if not ref:
        raise ValueError("Missing audio URL or search query.")

    if track.file_path and os.path.isfile(track.file_path) and os.path.getsize(track.file_path) > 2048:
        return track.file_path

    if _is_trusted_local_media_url(ref):
        track.stream_url = ref
        track.source = "library"
        return ref

    is_url = ref.startswith(("http://", "https://"))
    if is_url and not is_youtube_url(ref):
        _validate_public_url(ref)
        path_lower = urlparse(ref).path.lower()
        if any(
            path_lower.endswith(ext)
            for ext in (".mp3", ".ogg", ".wav", ".m4a", ".flac", ".aac", ".opus", ".m3u8")
        ) or "/api/music/audio/" in path_lower:
            track.stream_url = ref
            track.source = "direct_url"
            return ref

    # YouTube search / YouTube watch URL / yt_dlp downloadable page
    yt_err: Optional[str] = None
    try:
        dl_res = await youtube_api.download_song(ref)
        track.title = dl_res.title or track.title
        track.artist = dl_res.artist or track.artist
        track.video_id = dl_res.video_id or track.video_id
        track.webpage_url = dl_res.webpage_url or track.webpage_url
        track.thumbnail = dl_res.thumbnail or track.thumbnail
        if dl_res.duration_seconds:
            track.duration_seconds = dl_res.duration_seconds
        track.file_path = dl_res.file_path
        track.stream_url = dl_res.stream_url
        track.source = dl_res.source
        track.fallback_note = dl_res.fallback_note
        media_target = dl_res.file_path or dl_res.stream_url
        if media_target:
            return media_target
    except YouTubeError as exc:
        yt_err = str(exc)
    except Exception as exc:
        yt_err = str(exc)

    if not is_url:
        audius = await _search_audius_stream(ref)
        if audius and audius.stream_url:
            track.title = audius.title
            track.artist = audius.artist
            track.duration_seconds = audius.duration_seconds
            track.stream_url = audius.stream_url
            track.source = "audius_fallback"
            track.fallback_note = yt_err
            return audius.stream_url

    raise RuntimeError(yt_err or f'Song not found or download failed for "{ref[:80]}".')


async def _call_tgcalls(method_names: tuple[str, ...], *args: Any) -> Any:
    if tgcalls_client is None:
        raise RuntimeError(init_error or "PyTgCalls client is not initialized.")
    for name in method_names:
        fn = getattr(tgcalls_client, name, None)
        if fn is not None:
            return await fn(*args)
    raise RuntimeError(f"PyTgCalls method unavailable: {method_names[0]}")


def _require_ready_client() -> None:
    if not assistant_authorized or pyro_client is None or tgcalls_client is None:
        raise HTTPException(
            status_code=503,
            detail=init_error or "Telegram Assistant session is not authorized.",
        )


def _format_vc_error(exc: Exception) -> str:
    err_name = type(exc).__name__
    msg = str(exc)
    if "NoActiveGroupCall" in err_name or "GroupCallNotFound" in err_name or "NoActiveGroupCall" in msg:
        return "Voice chat unavailable: no active Voice Chat in this group. Start a Voice Chat first, then retry /play."
    if "ChatAdminRequired" in err_name or "ChatAdminRequired" in msg or "RightForbidden" in err_name:
        return "Permission denied: Assistant account lacks Voice Chat permissions in this group."
    if "PeerIdInvalid" in err_name or "ChannelPrivate" in err_name or "ChatWriteForbidden" in err_name or "UserNotParticipant" in err_name:
        return f"Assistant (@{assistant_username or 'assistant'}) is not a member of this group or cannot access it."
    return msg[:220] or err_name


async def _ensure_peer_cached(chat_id: int) -> None:
    assert pyro_client is not None
    assert tgcalls_client is not None
    try:
        await pyro_client.get_chat(chat_id)
        return
    except Exception:
        try:
            async for _dialog in pyro_client.get_dialogs(limit=150):
                pass
        except Exception:
            pass
    try:
        await pyro_client.get_chat(chat_id)
    except Exception as peer_exc:
        raise RuntimeError(
            f"Assistant @{assistant_username or 'account'} cannot access chat {chat_id}. Add the Assistant to this group first ({type(peer_exc).__name__})."
        ) from peer_exc


async def _start_track_in_vc(state: ChatVoiceState, track: QueueTrack) -> QueueTrack:
    _require_ready_client()
    assert pyro_client is not None
    assert tgcalls_client is not None

    from pytgcalls.types import AudioQuality, MediaStream

    await _ensure_peer_cached(state.chat_id)

    media_source = await _prepare_track_media(track)
    try:
        await tgcalls_client.play(
            state.chat_id,
            MediaStream(
                media_source,
                audio_parameters=AudioQuality.HIGH,
                video_flags=MediaStream.Flags.IGNORE,
            ),
        )
        if state.volume != 100:
            try:
                await _call_tgcalls(
                    ("change_volume_call", "change_volume"), state.chat_id, state.volume
                )
            except Exception as vol_exc:
                logger.warning("Volume sync failed for chat %s: %s", state.chat_id, vol_exc)
    except Exception as play_exc:
        friendly = _format_vc_error(play_exc)
        state.last_error = friendly
        raise RuntimeError(f"Playback connection failed: {friendly}") from play_exc

    track.started_at = time.time()
    if track.video_id and track.video_id not in state.played_ids:
        state.played_ids.append(track.video_id)
        if len(state.played_ids) > 50:
            state.played_ids = state.played_ids[-50:]
    state.current = track
    state.status = "playing"
    state.last_error = track.fallback_note
    return track


async def _leave_vc_safely(chat_id: int) -> None:
    if tgcalls_client is None:
        return
    try:
        await tgcalls_client.leave_call(chat_id)
    except Exception:
        pass


async def _advance_or_leave(chat_id: int) -> Dict[str, Any]:
    state = _get_chat_state(chat_id)
    async with state.lock:
        prev = state.current
        if prev and state.loop == "track":
            played = await _start_track_in_vc(state, prev)
            return {
                "ok": True,
                "status": "playing",
                "message": f'Looping track in Voice Chat: "{played.title}"',
                "state": state.to_dict(),
            }

        if prev and state.loop == "queue":
            state.queue.append(
                QueueTrack(
                    title=prev.title,
                    artist=prev.artist,
                    source_ref=prev.source_ref,
                    video_id=prev.video_id,
                    webpage_url=prev.webpage_url,
                    thumbnail=prev.thumbnail,
                    requested_by=prev.requested_by,
                    duration_seconds=prev.duration_seconds,
                    source=prev.source,
                )
            )

        last_err: Optional[str] = None
        while state.queue:
            idx = random.randrange(len(state.queue)) if state.shuffle else 0
            next_track = state.queue.pop(idx)
            try:
                played = await _start_track_in_vc(state, next_track)
                return {
                    "ok": True,
                    "status": "playing",
                    "message": f'Skipped to next track in Voice Chat: "{played.title}".',
                    "state": state.to_dict(),
                }
            except Exception as exc:
                last_err = str(exc)
                logger.warning("Queued track failed in chat %s (%s): %s", chat_id, next_track.title, last_err)

        # Optional real related-track Autoplay when queue empties and loop == off
        if state.autoplay and prev:
            try:
                seed = prev.video_id or prev.webpage_url or prev.title
                recs = await youtube_api.get_autoplay(
                    seed,
                    exclude_ids=set(state.played_ids),
                    limit=3,
                )
                for rec in recs:
                    ap_track = QueueTrack(
                        title=rec["title"],
                        artist=rec.get("artist") or "YouTube Autoplay",
                        source_ref=rec["url"],
                        video_id=rec.get("videoId"),
                        webpage_url=rec["url"],
                        thumbnail=rec.get("thumbnail"),
                        requested_by="Autoplay",
                        duration_seconds=int(rec.get("durationSeconds") or 0),
                    )
                    try:
                        played = await _start_track_in_vc(state, ap_track)
                        return {
                            "ok": True,
                            "status": "playing",
                            "message": f'Autoplay started next track: "{played.title}".',
                            "state": state.to_dict(),
                        }
                    except Exception as ap_exc:
                        last_err = str(ap_exc)
            except Exception as ap_outer:
                last_err = str(ap_outer)

        await _leave_vc_safely(chat_id)
        state.current = None
        state.status = "stopped"
        state.last_error = last_err
        return {
            "ok": True,
            "status": "stopped",
            "message": "Queue finished; Assistant left Voice Chat."
            + (f" ({last_err})" if last_err else ""),
            "state": state.to_dict(),
        }


async def _on_stream_ended_callback(_client: Any, update: Any) -> None:
    chat_id = getattr(update, "chat_id", None)
    if chat_id is None:
        return
    try:
        await _advance_or_leave(int(chat_id))
    except Exception as exc:
        logger.warning("Auto-advance failed for chat %s: %s", chat_id, exc)


def _normalize_pyrogram_session(raw_session: str, api_id: int) -> str:
    s = (raw_session or "").strip()
    if not s:
        raise ValueError("TG_ASSISTANT_SESSION is empty.")
    padded = s + "=" * (-len(s) % 4)
    try:
        decoded = base64.urlsafe_b64decode(padded)
    except Exception:
        decoded = b""

    if len(decoded) == 271:
        return s

    # Telethon StringSession conversion if provided
    if s.startswith("1") and len(s) > 300:
        try:
            body = s[1:]
            raw_tel = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))
            if len(raw_tel) in (263, 275):
                dc_id = raw_tel[0]
                auth_key = raw_tel[-256:]
                packed = struct.pack(">BI?256sQ?", dc_id, api_id, False, auth_key, 0, False)
                return base64.urlsafe_b64encode(packed).decode("ascii").rstrip("=")
        except Exception:
            pass

    if len(decoded) not in (262, 267, 271):
        raise ValueError(
            f"TG_ASSISTANT_SESSION is not a valid Pyrogram session string (decoded {len(decoded)} bytes)."
        )
    return s


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global pyro_client, tgcalls_client, assistant_username, assistant_user_id, assistant_authorized, init_error
    if not (TG_API_ID and TG_API_HASH and TG_ASSISTANT_SESSION):
        init_error = (
            "Missing TG_API_ID, TG_API_HASH, or TG_ASSISTANT_SESSION in environment."
        )
        logger.warning("Voice worker started in standby: %s", init_error)
        yield
        return

    try:
        from pyrogram import Client
        from pytgcalls import PyTgCalls
        from pytgcalls import filters as tg_filters

        normalized_session = _normalize_pyrogram_session(TG_ASSISTANT_SESSION, TG_API_ID)

        pyro_client = Client(
            "krish_voice_assistant",
            api_id=TG_API_ID,
            api_hash=TG_API_HASH,
            session_string=normalized_session,
            in_memory=True,
        )
        tgcalls_client = PyTgCalls(pyro_client)

        stream_end_filter = getattr(tg_filters, "stream_end", None)
        if callable(stream_end_filter) and hasattr(tgcalls_client, "on_update"):
            tgcalls_client.on_update(stream_end_filter())(_on_stream_ended_callback)

        await tgcalls_client.start()
        me = await pyro_client.get_me()
        assistant_username = me.username or str(me.id)
        assistant_user_id = int(me.id)
        assistant_authorized = True
        init_error = None
        logger.info("PyTgCalls Assistant authorized (id=%s)", assistant_user_id)
    except Exception as exc:
        assistant_authorized = False
        init_error = f"{type(exc).__name__}: {exc}"
        logger.error("Failed to initialize Pyrogram/PyTgCalls assistant: %s", init_error)

    try:
        yield
    finally:
        for chat_id in list(CHAT_STATES.keys()):
            await _leave_vc_safely(chat_id)
        if pyro_client is not None:
            try:
                await pyro_client.stop()
            except Exception:
                pass


app = FastAPI(
    title="KRISH GROUP RANKING PRO — Telegram Voice Worker",
    version="3.2.0",
    lifespan=lifespan,
)


class ChatRequest(BaseModel):
    chat_id: Optional[int] = None
    chatId: Optional[int | str] = None

    def resolve_chat_id(self) -> int:
        raw = self.chat_id if self.chat_id is not None else self.chatId
        if raw is None:
            raise HTTPException(status_code=400, detail="chat_id is required.")
        try:
            cid = int(raw)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Invalid numeric chat_id.") from exc
        if cid == 0:
            raise HTTPException(status_code=400, detail="chat_id cannot be 0.")
        return cid


class PlayRequest(ChatRequest):
    url: Optional[str] = None
    streamUrl: Optional[str] = None
    title: Optional[str] = None
    artist: Optional[str] = None
    volume: Optional[int] = Field(default=None, ge=1, le=200)
    enqueue: bool = True
    requestedBy: Optional[str] = None


class ResolveRequest(BaseModel):
    query: str


class VolumeRequest(ChatRequest):
    volume: int = Field(ge=1, le=200)


class LoopRequest(ChatRequest):
    mode: Optional[Literal["off", "track", "queue"]] = None


class AutoplayRequest(ChatRequest):
    enabled: Optional[bool] = None


class RemoveRequest(ChatRequest):
    position: int = Field(ge=1)


class ControlRequest(ChatRequest):
    action: str
    url: Optional[str] = None
    streamUrl: Optional[str] = None
    title: Optional[str] = None
    artist: Optional[str] = None
    volume: Optional[int] = None
    value: Optional[str | int | bool] = None
    enqueue: Optional[bool] = None
    requestedBy: Optional[str] = None


@app.get("/health")
async def health():
    ffmpeg_ok = shutil.which("ffmpeg") is not None
    ready = bool(assistant_authorized and tgcalls_client is not None and ffmpeg_ok)
    active_count = sum(1 for st in CHAT_STATES.values() if st.status in ("playing", "paused"))
    return {
        "status": "ok" if ready else "pending_authorization",
        "ready": ready,
        "assistantAuthorized": assistant_authorized,
        "assistantUsername": assistant_username,
        "assistant": assistant_username,
        "ffmpegAvailable": ffmpeg_ok,
        "pytgcallsVersion": _pkg_version("py-tgcalls"),
        "ntgcallsVersion": _pkg_version("ntgcalls"),
        "pyrogramVersion": _pkg_version("pyrogram") or _pkg_version("pyrogrammod"),
        "ytdlpVersion": _pkg_version("yt-dlp"),
        "youtubeCookiesConfigured": bool(youtube_api.cookies_file),
        "youtubeBlockReason": youtube_api.last_youtube_block_reason,
        "activeChats": active_count,
        "active_chats": active_count,
        "uptimeSeconds": int(time.time() - STARTED_AT),
        "detail": init_error or ("Ready for Group Voice Chats" if ready else "Waiting for authorization"),
    }


@app.get("/worker/status", dependencies=[Depends(require_worker_auth)])
async def worker_status():
    ffmpeg_ok = shutil.which("ffmpeg") is not None
    ready = bool(assistant_authorized and tgcalls_client is not None and ffmpeg_ok)
    active_sessions = [st.to_dict() for st in CHAT_STATES.values() if st.status in ("playing", "paused")]
    return {
        "ok": True,
        "ready": ready,
        "engine": "Pyrogram + PyTgCalls 3.0.0 + NTgCalls + YouTubeAPI",
        "assistantAuthorized": assistant_authorized,
        "assistantUsername": assistant_username,
        "assistantUserId": assistant_user_id,
        "ffmpegAvailable": ffmpeg_ok,
        "pytgcallsVersion": _pkg_version("py-tgcalls"),
        "ntgcallsVersion": _pkg_version("ntgcalls"),
        "ytdlpVersion": _pkg_version("yt-dlp"),
        "youtubeCookiesConfigured": bool(youtube_api.cookies_file),
        "youtubeBlockReason": youtube_api.last_youtube_block_reason,
        "uptimeSeconds": int(time.time() - STARTED_AT),
        "activeChats": len(active_sessions),
        "sessions": active_sessions,
        "detail": init_error or ("Ready" if ready else "Standby"),
    }


@app.get("/queue", dependencies=[Depends(require_worker_auth)])
async def get_queue(chat_id: Optional[int] = Query(default=None)):
    if chat_id is not None:
        st = _get_chat_state(chat_id)
        return {"ok": True, **st.to_dict()}
    return {
        "ok": True,
        "chats": [st.to_dict() for st in CHAT_STATES.values()],
    }


@app.post("/resolve", dependencies=[Depends(require_worker_auth)])
async def resolve_query(req: ResolveRequest):
    q = (req.query or "").strip()
    if not q:
        raise HTTPException(status_code=400, detail="query is required.")
    try:
        if is_playlist_url(q):
            items = await youtube_api.playlist(q, limit=25)
            return {"ok": True, "isPlaylist": True, "items": items}
        details, vid = await youtube_api.track(q)
        return {"ok": True, "isPlaylist": False, "item": details, "videoId": vid}
    except SongNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _handle_play(req: PlayRequest) -> Dict[str, Any]:
    _require_ready_client()
    chat_id = req.resolve_chat_id()
    source_ref = (req.url or req.streamUrl or req.title or "").strip()
    if not source_ref:
        raise HTTPException(status_code=400, detail="Provide a valid song query or stream URL.")

    state = _get_chat_state(chat_id)

    # Playlist handling
    if is_playlist_url(source_ref):
        try:
            pl_items = await youtube_api.playlist(source_ref, limit=25)
        except SongNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Playlist load failed: {exc}") from exc

        async with state.lock:
            if req.volume is not None:
                state.volume = max(1, min(200, int(req.volume)))
            remaining_slots = max(0, MAX_QUEUE_SIZE - len(state.queue))
            if remaining_slots == 0:
                raise HTTPException(status_code=400, detail="Voice Chat queue is already full (max 50 tracks).")

            tracks = [
                QueueTrack(
                    title=item["title"],
                    artist=item.get("artist") or "YouTube",
                    source_ref=item["url"],
                    video_id=item.get("videoId"),
                    webpage_url=item["url"],
                    thumbnail=item.get("thumbnail"),
                    requested_by=req.requestedBy,
                    duration_seconds=int(item.get("durationSeconds") or 0),
                )
                for item in pl_items[: remaining_slots + 1]
            ]

            if state.status in ("playing", "paused") and state.current is not None:
                added = tracks[:remaining_slots]
                state.queue.extend(added)
                return {
                    "ok": True,
                    "status": "queued",
                    "queued": True,
                    "playlistCount": len(added),
                    "message": f"Added {len(added)} playlist tracks to Voice Chat queue.",
                    "state": state.to_dict(),
                }

            first = tracks[0]
            rest = tracks[1:][:remaining_slots]
            try:
                played = await _start_track_in_vc(state, first)
            except Exception as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            state.queue.extend(rest)
            return {
                "ok": True,
                "status": f"playing: {played.title}",
                "queued": False,
                "playlistCount": 1 + len(rest),
                "message": f'Joined Voice Chat and playing "{played.title}" (+{len(rest)} queued from playlist).',
                "state": state.to_dict(),
            }

    # Single track: if already playing/paused, resolve fast metadata before enqueuing
    async with state.lock:
        if req.volume is not None:
            state.volume = max(1, min(200, int(req.volume)))

        already_active = req.enqueue and state.status in ("playing", "paused") and state.current is not None
        if already_active:
            if len(state.queue) >= MAX_QUEUE_SIZE:
                raise HTTPException(status_code=400, detail="Voice Chat queue is full (max 50 tracks).")

            title = (req.title or source_ref)[:140]
            artist = (req.artist or "YouTube")[:90]
            vid: Optional[str] = None
            webpage_url: Optional[str] = source_ref if source_ref.startswith("http") else None
            thumbnail: Optional[str] = None
            dur_sec = 0

            if not _is_trusted_local_media_url(source_ref) and (
                not source_ref.startswith("http") or is_youtube_url(source_ref)
            ):
                try:
                    t, _d_str, dur_sec, thumbnail, vid, artist, webpage_url = await youtube_api.details(source_ref)
                    title = t
                except SongNotFoundError as exc:
                    raise HTTPException(status_code=404, detail=f"Song not found: {exc}") from exc
                except Exception:
                    pass

            track = QueueTrack(
                title=title,
                artist=artist,
                source_ref=webpage_url or source_ref,
                video_id=vid,
                webpage_url=webpage_url,
                thumbnail=thumbnail,
                requested_by=req.requestedBy,
                duration_seconds=dur_sec,
            )
            state.queue.append(track)
            return {
                "ok": True,
                "status": "queued",
                "queued": True,
                "position": len(state.queue),
                "message": f'Added "{track.title}" to Voice Chat queue at #{len(state.queue)}.',
                "state": state.to_dict(),
            }

        track = QueueTrack(
            title=(req.title or source_ref)[:140],
            artist=(req.artist or "YouTube")[:90],
            source_ref=source_ref,
            requested_by=req.requestedBy,
        )
        try:
            played = await _start_track_in_vc(state, track)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        extra_note = f" ({played.fallback_note})" if played.fallback_note else ""
        return {
            "ok": True,
            "status": f"playing: {played.title}",
            "queued": False,
            "message": f'Joined Voice Chat and playing "{played.title}"{extra_note}.',
            "state": state.to_dict(),
        }


async def _handle_pause(chat_id: int) -> Dict[str, Any]:
    _require_ready_client()
    state = _get_chat_state(chat_id)
    async with state.lock:
        if state.status != "playing" or state.current is None:
            raise HTTPException(status_code=400, detail="No active Voice Chat playback to pause.")
        try:
            await _call_tgcalls(("pause", "pause_stream"), chat_id)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=_format_vc_error(exc)) from exc
        state.status = "paused"
        return {
            "ok": True,
            "status": "paused",
            "message": f'Paused "{state.current.title}" in Voice Chat.',
            "state": state.to_dict(),
        }


async def _handle_resume(chat_id: int) -> Dict[str, Any]:
    _require_ready_client()
    state = _get_chat_state(chat_id)
    async with state.lock:
        if state.status != "paused" or state.current is None:
            raise HTTPException(status_code=400, detail="Voice Chat playback is not paused.")
        try:
            await _call_tgcalls(("resume", "resume_stream"), chat_id)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=_format_vc_error(exc)) from exc
        state.status = "playing"
        return {
            "ok": True,
            "status": "playing",
            "message": f'Resumed "{state.current.title}" in Voice Chat.',
            "state": state.to_dict(),
        }


async def _handle_skip(chat_id: int) -> Dict[str, Any]:
    _require_ready_client()
    state = _get_chat_state(chat_id)
    if state.status not in ("playing", "paused") and not state.queue and state.current is None:
        raise HTTPException(status_code=400, detail="Queue is empty and nothing is currently playing.")
    try:
        return await _advance_or_leave(chat_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


async def _handle_stop(chat_id: int) -> Dict[str, Any]:
    _require_ready_client()
    assert tgcalls_client is not None
    state = _get_chat_state(chat_id)
    async with state.lock:
        was_active = state.status in ("playing", "paused") or state.current is not None or len(state.queue) > 0
        try:
            await tgcalls_client.leave_call(chat_id)
        except Exception as exc:
            if not was_active:
                raise HTTPException(status_code=400, detail="Assistant is not currently in a Voice Chat.") from exc
        state.queue.clear()
        state.current = None
        state.status = "stopped"
        state.last_error = None
        return {
            "ok": True,
            "status": "stopped",
            "message": "Stopped Voice Chat playback, cleared queue, and left Voice Chat.",
            "state": state.to_dict(),
        }


async def _handle_volume(chat_id: int, volume: int) -> Dict[str, Any]:
    _require_ready_client()
    vol = max(1, min(200, int(volume)))
    state = _get_chat_state(chat_id)
    async with state.lock:
        if state.status not in ("playing", "paused"):
            raise HTTPException(status_code=400, detail="Join Voice Chat with /play before changing volume.")
        try:
            await _call_tgcalls(("change_volume_call", "change_volume"), chat_id, vol)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=_format_vc_error(exc)) from exc
        state.volume = vol
        return {
            "ok": True,
            "status": f"volume={vol}",
            "message": f"Voice Chat volume set to {vol}%.",
            "state": state.to_dict(),
        }


async def _handle_remove(chat_id: int, position: int) -> Dict[str, Any]:
    _require_ready_client()
    state = _get_chat_state(chat_id)
    async with state.lock:
        if not state.queue:
            raise HTTPException(status_code=400, detail="Queue is empty.")
        if position < 1 or position > len(state.queue):
            raise HTTPException(
                status_code=400,
                detail=f"Invalid position #{position}. Queue has {len(state.queue)} upcoming track(s).",
            )
        removed = state.queue.pop(position - 1)
        return {
            "ok": True,
            "status": "removed",
            "removedTitle": removed.title,
            "message": f'Removed "{removed.title}" (#{position}) from Voice Chat queue.',
            "state": state.to_dict(),
        }


async def _handle_clearqueue(chat_id: int) -> Dict[str, Any]:
    _require_ready_client()
    state = _get_chat_state(chat_id)
    async with state.lock:
        count = len(state.queue)
        state.queue.clear()
        return {
            "ok": True,
            "status": "cleared",
            "clearedCount": count,
            "message": (
                f"Cleared {count} upcoming track(s) from Voice Chat queue."
                if count > 0
                else "Upcoming Voice Chat queue is already empty."
            ),
            "state": state.to_dict(),
        }


@app.post("/play", dependencies=[Depends(require_worker_auth)])
async def route_play(req: PlayRequest):
    return await _handle_play(req)


@app.post("/pause", dependencies=[Depends(require_worker_auth)])
async def route_pause(req: ChatRequest):
    return await _handle_pause(req.resolve_chat_id())


@app.post("/resume", dependencies=[Depends(require_worker_auth)])
async def route_resume(req: ChatRequest):
    return await _handle_resume(req.resolve_chat_id())


@app.post("/skip", dependencies=[Depends(require_worker_auth)])
async def route_skip(req: ChatRequest):
    return await _handle_skip(req.resolve_chat_id())


@app.post("/stop", dependencies=[Depends(require_worker_auth)])
async def route_stop(req: ChatRequest):
    return await _handle_stop(req.resolve_chat_id())


@app.post("/volume", dependencies=[Depends(require_worker_auth)])
async def route_volume(req: VolumeRequest):
    return await _handle_volume(req.resolve_chat_id(), req.volume)


@app.post("/remove", dependencies=[Depends(require_worker_auth)])
async def route_remove(req: RemoveRequest):
    return await _handle_remove(req.resolve_chat_id(), req.position)


@app.post("/clearqueue", dependencies=[Depends(require_worker_auth)])
async def route_clearqueue(req: ChatRequest):
    return await _handle_clearqueue(req.resolve_chat_id())


@app.post("/autoplay", dependencies=[Depends(require_worker_auth)])
async def route_autoplay(req: AutoplayRequest):
    _require_ready_client()
    chat_id = req.resolve_chat_id()
    state = _get_chat_state(chat_id)
    async with state.lock:
        state.autoplay = not state.autoplay if req.enabled is None else bool(req.enabled)
        return {
            "ok": True,
            "status": "autoplay_on" if state.autoplay else "autoplay_off",
            "message": f"YouTube Mix Autoplay {'ENABLED' if state.autoplay else 'DISABLED'}.",
            "state": state.to_dict(),
        }


@app.post("/shuffle", dependencies=[Depends(require_worker_auth)])
async def route_shuffle(req: ChatRequest):
    _require_ready_client()
    chat_id = req.resolve_chat_id()
    state = _get_chat_state(chat_id)
    async with state.lock:
        state.shuffle = not state.shuffle
        return {
            "ok": True,
            "status": "shuffle_on" if state.shuffle else "shuffle_off",
            "message": f"Voice Chat shuffle {'ENABLED' if state.shuffle else 'DISABLED'}.",
            "state": state.to_dict(),
        }


@app.post("/loop", dependencies=[Depends(require_worker_auth)])
async def route_loop(req: LoopRequest):
    _require_ready_client()
    chat_id = req.resolve_chat_id()
    state = _get_chat_state(chat_id)
    async with state.lock:
        if req.mode:
            state.loop = req.mode
        else:
            state.loop = "track" if state.loop == "off" else "queue" if state.loop == "track" else "off"
        return {
            "ok": True,
            "status": f"loop={state.loop}",
            "message": f"Voice Chat loop mode set to {state.loop.upper()}.",
            "state": state.to_dict(),
        }


@app.post("/voice/control", dependencies=[Depends(require_worker_auth)])
async def route_voice_control(req: ControlRequest):
    chat_id = req.resolve_chat_id()
    act = req.action.strip().lower()
    if act == "play":
        return await _handle_play(
            PlayRequest(
                chat_id=chat_id,
                url=req.url,
                streamUrl=req.streamUrl,
                title=req.title,
                artist=req.artist,
                volume=req.volume,
                enqueue=req.enqueue if req.enqueue is not None else True,
                requestedBy=req.requestedBy,
            )
        )
    if act == "pause":
        return await _handle_pause(chat_id)
    if act == "resume":
        return await _handle_resume(chat_id)
    if act == "skip":
        return await _handle_skip(chat_id)
    if act in ("stop", "end"):
        return await _handle_stop(chat_id)
    if act == "volume":
        try:
            vol = int(req.volume if req.volume is not None else (req.value or 100))
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Volume must be an integer between 1 and 200.") from exc
        return await _handle_volume(chat_id, vol)
    if act == "shuffle":
        return await route_shuffle(ChatRequest(chat_id=chat_id))
    if act == "loop":
        raw_mode = str(req.value).lower() if isinstance(req.value, str) else None
        mode: Optional[Literal["off", "track", "queue"]] = (
            raw_mode if raw_mode in ("off", "track", "queue") else None
        )
        return await route_loop(LoopRequest(chat_id=chat_id, mode=mode))
    if act == "autoplay":
        enabled_val = req.value if isinstance(req.value, bool) else None
        return await route_autoplay(AutoplayRequest(chat_id=chat_id, enabled=enabled_val))
    if act == "remove":
        try:
            pos = int(req.value) if req.value is not None else 0
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Queue position must be a positive integer.") from exc
        return await _handle_remove(chat_id, pos)
    if act in ("clear", "clearqueue"):
        return await _handle_clearqueue(chat_id)
    if act in ("queue", "nowplaying"):
        state = _get_chat_state(chat_id)
        return {"ok": True, "status": state.status, "state": state.to_dict()}
    raise HTTPException(status_code=400, detail=f"Unsupported action: {act}")


@app.exception_handler(HTTPException)
async def http_exception_handler(_request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"ok": False, "error": exc.detail})

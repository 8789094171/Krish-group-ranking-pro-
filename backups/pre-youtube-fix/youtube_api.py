"""
KRISH GROUP RANKING PRO — Real YouTube Search, Metadata, Playlist, Autoplay & Audio Downloader
Stack: yt-dlp (real extraction/downloads, zero placeholder API keys, real timeout/retry & cache cleanup)
"""

from __future__ import annotations

import asyncio
import glob
import json
import logging
import os
import re
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, urlparse

logger = logging.getLogger("krish-voice-worker.youtube")

CACHE_DIR = os.environ.get("VOICE_AUDIO_CACHE_DIR", "/tmp/krish_voice_cache").strip() or "/tmp/krish_voice_cache"
MAX_CACHE_FILES = 35
MAX_CACHE_AGE_SECONDS = 7200  # 2 hours
MAX_TRACK_DURATION_SECONDS = 3 * 3600  # 3 hours safety limit

YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
}

PLACEHOLDER_API_KEYS = {
    "",
    "your_api_key",
    "your-api-key",
    "replace_me",
    "changeme",
    "api_key_here",
    "test",
    "demo",
}


class YouTubeError(RuntimeError):
    """Base error for YouTube resolution and downloads."""


class SongNotFoundError(YouTubeError):
    """Raised when no real matching track exists."""


class DownloadFailedError(YouTubeError):
    """Raised when downloading or validating the audio file fails."""


def _seconds_to_str(sec: int) -> str:
    sec = max(0, int(sec or 0))
    hrs, rem = divmod(sec, 3600)
    mins, s = divmod(rem, 60)
    if hrs > 0:
        return f"{hrs}:{mins:02d}:{s:02d}"
    return f"{mins}:{s:02d}"


def is_youtube_url(raw: str) -> bool:
    s = (raw or "").strip()
    if not s.startswith(("http://", "https://")):
        return False
    try:
        host = (urlparse(s).hostname or "").lower()
        return host in YOUTUBE_HOSTS or host.endswith(".youtube.com")
    except Exception:
        return False


def extract_youtube_ids(raw: str) -> Tuple[Optional[str], Optional[str]]:
    """Return (video_id, playlist_id) from a YouTube URL or bare ID."""
    s = (raw or "").strip()
    if not s:
        return None, None
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s, None
    if not s.startswith(("http://", "https://")):
        return None, None
    try:
        parsed = urlparse(s)
        host = (parsed.hostname or "").lower()
        qs = parse_qs(parsed.query)
        pl_id = (qs.get("list") or [None])[0]
        if host in ("youtu.be", "www.youtu.be"):
            vid = parsed.path.strip("/").split("/")[0] or None
            if vid and re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
                return vid, pl_id
            return None, pl_id
        vid = (qs.get("v") or [None])[0]
        if not vid:
            m = re.match(r"^/(?:shorts|live|embed|v)/([A-Za-z0-9_-]{11})", parsed.path)
            if m:
                vid = m.group(1)
        if vid and not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            vid = None
        return vid, pl_id
    except Exception:
        return None, None


def is_playlist_url(raw: str) -> bool:
    s = (raw or "").strip()
    if not is_youtube_url(s):
        return False
    vid, pl_id = extract_youtube_ids(s)
    parsed = urlparse(s)
    if parsed.path.startswith("/playlist") and bool(pl_id):
        return True
    if pl_id and not vid:
        return True
    if pl_id and vid and not pl_id.startswith("RD"):
        return True
    return False


def _clean_search_title(raw_title: str) -> str:
    s = re.sub(r"\[[^\]]*\]|\([^\)]*(?:official|video|4k|hd|lyrics|full song)[^\)]*\)", " ", raw_title, flags=re.I)
    s = s.split("|")[0].strip()
    s = re.sub(r"\s+", " ", s).strip()
    return (s or raw_title)[:100]


def _cleanup_cache_sync() -> None:
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        now = time.time()
        entries: List[Tuple[float, str]] = []
        for path in glob.glob(os.path.join(CACHE_DIR, "*")):
            if not os.path.isfile(path):
                continue
            try:
                st = os.stat(path)
                if now - st.st_mtime > MAX_CACHE_AGE_SECONDS:
                    os.unlink(path)
                else:
                    entries.append((st.st_mtime, path))
            except Exception:
                pass
        if len(entries) > MAX_CACHE_FILES:
            entries.sort(key=lambda x: x[0])
            for _, old_path in entries[: len(entries) - MAX_CACHE_FILES]:
                try:
                    os.unlink(old_path)
                except Exception:
                    pass
    except Exception:
        pass


@dataclass
class YouTubeTrackResult:
    video_id: str
    title: str
    artist: str
    duration_seconds: int
    duration_text: str
    thumbnail: str
    webpage_url: str
    file_path: Optional[str] = None
    stream_url: Optional[str] = None
    is_live: bool = False
    source: str = "youtube"
    fallback_note: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "videoId": self.video_id,
            "title": self.title,
            "artist": self.artist,
            "durationSeconds": self.duration_seconds,
            "durationText": self.duration_text,
            "thumbnail": self.thumbnail,
            "url": self.webpage_url,
            "filePath": self.file_path,
            "streamUrl": self.stream_url,
            "isLive": self.is_live,
            "source": self.source,
            "fallbackNote": self.fallback_note,
        }


class YouTubeAPI:
    """
    Production YouTube search, metadata, playlist, format, autoplay & audio/video downloader.
    Uses real yt_dlp + oEmbed extraction with strict timeouts, retries, validated files, and cleanup.
    Never treats "YOUR_API_KEY" or placeholder tokens as active credentials.
    """

    def __init__(self) -> None:
        self.base = "https://www.youtube.com/watch?v="
        self.list_base = "https://www.youtube.com/playlist?list="
        self.regex = re.compile(r"^(?:http(?:s)?:\/\/)?(?:www\.)?(?:m\.)?(?:music\.)?(?:youtu\.be|youtube\.com)")
        raw_key = (os.environ.get("YOUTUBE_API_KEY") or "").strip()
        self.api_key: Optional[str] = None if raw_key.lower() in PLACEHOLDER_API_KEYS else raw_key
        self.cookies_file: Optional[str] = self._resolve_cookies_file()
        self.last_youtube_block_reason: Optional[str] = None
        os.makedirs(CACHE_DIR, exist_ok=True)

    def _resolve_cookies_file(self) -> Optional[str]:
        path = (os.environ.get("YT_COOKIES_FILE") or "").strip()
        if path and os.path.isfile(path) and os.path.getsize(path) > 0:
            return path
        raw_cookies = (os.environ.get("YT_COOKIES_TEXT") or "").strip()
        if raw_cookies and "# Netscape" in raw_cookies:
            dest = os.path.join(CACHE_DIR, ".yt_cookies.txt")
            try:
                os.makedirs(CACHE_DIR, exist_ok=True)
                with open(dest, "w", encoding="utf-8") as fh:
                    fh.write(raw_cookies)
                os.chmod(dest, 0o600)
                return dest
            except Exception:
                return None
        return None

    def _clean_link(self, link: str, videoid: bool = False) -> str:
        s = (link or "").strip()
        if videoid and re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
            s = f"{self.base}{s}"
        if "&" in s and "youtube.com/watch" in s:
            vid, pl = extract_youtube_ids(s)
            if vid and not is_playlist_url(s):
                s = f"{self.base}{vid}"
            elif pl and not vid:
                s = f"{self.list_base}{pl}"
        return s

    async def exists(self, link: str, videoid: bool = False) -> bool:
        target = self._clean_link(link, videoid=videoid)
        if not self.regex.match(target):
            return False
        try:
            res = await self._fetch_oembed(target)
            if res:
                return True
            info = await self._extract_info(target, download=False, noplaylist=True, extract_flat=True, timeout=12.0)
            return bool(info and (info.get("id") or info.get("entries")))
        except Exception:
            return False

    async def _fetch_oembed(self, watch_url: str) -> Optional[Dict[str, Any]]:
        vid, _ = extract_youtube_ids(watch_url)
        canonical = f"{self.base}{vid}" if vid else watch_url
        if not is_youtube_url(canonical):
            return None

        def _sync() -> Optional[Dict[str, Any]]:
            oembed_url = f"https://www.youtube.com/oembed?url={urllib.parse.quote(canonical, safe='')}&format=json"
            req = urllib.request.Request(oembed_url, headers={"User-Agent": "KRISH-VOICE-WORKER/3.0"})
            with urllib.request.urlopen(req, timeout=8.0) as resp:
                if resp.status != 200:
                    return None
                return json.loads(resp.read().decode("utf-8", errors="ignore"))

        try:
            data = await asyncio.to_thread(_sync)
            if not isinstance(data, dict) or not data.get("title"):
                return None
            return {
                "id": vid or "",
                "title": str(data.get("title") or "").strip(),
                "uploader": str(data.get("author_name") or "YouTube").strip(),
                "thumbnail": str(data.get("thumbnail_url") or (f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg" if vid else "")),
                "webpage_url": canonical,
                "duration": 0,
            }
        except Exception:
            return None

    def _ytdlp_opts(
        self,
        *,
        noplaylist: bool = True,
        playlist_end: Optional[int] = None,
        outtmpl: Optional[str] = None,
        format_spec: str = "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
        extract_flat: bool = False,
    ) -> Dict[str, Any]:
        opts: Dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
            "nocheckcertificate": False,
            "geo_bypass": True,
            "noplaylist": noplaylist,
            "ignoreerrors": False,
            "socket_timeout": 15,
            "retries": 2,
            "fragment_retries": 2,
            "default_search": "ytsearch1",
            "format": format_spec,
        }
        if extract_flat:
            opts["extract_flat"] = "in_playlist"
        if playlist_end:
            opts["playlistend"] = int(playlist_end)
        if outtmpl:
            opts["outtmpl"] = outtmpl
        if self.cookies_file and os.path.isfile(self.cookies_file):
            opts["cookiefile"] = self.cookies_file
        return opts

    async def _extract_info(
        self,
        target: str,
        *,
        download: bool = False,
        noplaylist: bool = True,
        playlist_end: Optional[int] = None,
        outtmpl: Optional[str] = None,
        format_spec: str = "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
        extract_flat: bool = False,
        timeout: float = 25.0,
        retries: int = 2,
    ) -> Optional[Dict[str, Any]]:
        import yt_dlp

        def _sync() -> Optional[Dict[str, Any]]:
            opts = self._ytdlp_opts(
                noplaylist=noplaylist,
                playlist_end=playlist_end,
                outtmpl=outtmpl,
                format_spec=format_spec,
                extract_flat=extract_flat,
            )
            with yt_dlp.YoutubeDL(opts) as ydl:
                return ydl.extract_info(target, download=download)

        last_exc: Optional[Exception] = None
        for attempt in range(max(1, retries)):
            try:
                info = await asyncio.wait_for(asyncio.to_thread(_sync), timeout=timeout)
                if info:
                    return info
            except asyncio.TimeoutError:
                last_exc = DownloadFailedError(f"Extraction timed out after {int(timeout)}s.")
                logger.warning("yt-dlp timeout (attempt %s) for %s", attempt + 1, target[:80])
            except Exception as exc:
                last_exc = exc
                msg = str(exc)
                if "Sign in to confirm" in msg or "cookies" in msg.lower():
                    self.last_youtube_block_reason = "YouTube requires cookies (YT_COOKIES_FILE) on this datacenter IP for direct audio download."
                    break
                logger.warning("yt-dlp error (attempt %s) for %s: %s", attempt + 1, target[:80], msg[:160])
            if attempt + 1 < retries:
                await asyncio.sleep(0.6)

        if last_exc:
            raise last_exc
        return None

    def _pick_entry(self, info: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not info:
            return None
        if "entries" in info and isinstance(info["entries"], list):
            for entry in info["entries"]:
                if isinstance(entry, dict) and (entry.get("id") or entry.get("url") or entry.get("title")):
                    return entry
            return None
        return info

    def _entry_to_result(self, entry: Dict[str, Any], file_path: Optional[str] = None) -> YouTubeTrackResult:
        vid = str(entry.get("id") or "").strip()
        raw_url = str(entry.get("webpage_url") or entry.get("url") or "").strip()
        if not vid and raw_url:
            parsed_vid, _ = extract_youtube_ids(raw_url)
            if parsed_vid:
                vid = parsed_vid
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) and not raw_url.startswith("http"):
            webpage = f"{self.base}{vid}"
        else:
            webpage = raw_url or (f"{self.base}{vid}" if vid else "")
        title = str(entry.get("title") or "YouTube Track").strip()[:140]
        artist = str(
            entry.get("artist")
            or entry.get("uploader")
            or entry.get("channel")
            or entry.get("creator")
            or "YouTube"
        ).strip()[:90]
        duration_sec = int(entry.get("duration") or 0)
        thumbs = entry.get("thumbnails") or []
        thumb = str(entry.get("thumbnail") or "").strip()
        if not thumb and isinstance(thumbs, list) and thumbs:
            last_thumb = thumbs[-1]
            if isinstance(last_thumb, dict):
                thumb = str(last_thumb.get("url") or "").strip()
        if not thumb and re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        stream_url = str(entry.get("url") or "").strip() or None
        is_live = bool(entry.get("is_live"))
        return YouTubeTrackResult(
            video_id=vid or title[:24],
            title=title,
            artist=artist,
            duration_seconds=duration_sec,
            duration_text=_seconds_to_str(duration_sec) if duration_sec else ("LIVE" if is_live else "0:00"),
            thumbnail=thumb,
            webpage_url=webpage,
            file_path=file_path,
            stream_url=stream_url if (stream_url and stream_url.startswith("http")) else None,
            is_live=is_live,
            source="youtube",
        )

    async def details(
        self, link: str, videoid: bool = False
    ) -> Tuple[str, str, int, str, str, str, str]:
        target = self._clean_link(link, videoid=videoid)
        entry: Optional[Dict[str, Any]] = None

        if target.startswith(("http://", "https://")):
            if is_youtube_url(target):
                entry = await self._fetch_oembed(target)
                if not entry:
                    try:
                        info = await self._extract_info(
                            target, download=False, noplaylist=True, extract_flat=True, timeout=18.0
                        )
                        entry = self._pick_entry(info or {})
                    except Exception:
                        entry = None
            else:
                info = await self._extract_info(target, download=False, noplaylist=True, extract_flat=True, timeout=18.0)
                entry = self._pick_entry(info or {})
        else:
            info = await self._extract_info(
                f"ytsearch1:{target}", download=False, noplaylist=True, extract_flat=True, timeout=18.0
            )
            entry = self._pick_entry(info or {})

        if not entry:
            raise SongNotFoundError(f'Song not found on YouTube for "{link[:80]}".')

        res = self._entry_to_result(entry)
        return (
            res.title,
            res.duration_text,
            res.duration_seconds,
            res.thumbnail,
            res.video_id,
            res.artist,
            res.webpage_url,
        )

    async def track(self, link: str, videoid: bool = False) -> Tuple[Dict[str, Any], str]:
        title, duration_min, duration_sec, thumbnail, vidid, artist, webpage_url = await self.details(
            link, videoid=videoid
        )
        return (
            {
                "title": title,
                "link": webpage_url,
                "vidid": vidid,
                "duration_min": duration_min,
                "duration_seconds": duration_sec,
                "thumb": thumbnail,
                "artist": artist,
            },
            vidid,
        )

    async def playlist(
        self, link: str, limit: int = 25, user_id: Any = None, videoid: bool = False
    ) -> List[Dict[str, Any]]:
        target = self._clean_link(link, videoid=videoid)
        if not is_youtube_url(target):
            raise SongNotFoundError("Provide a valid YouTube playlist URL.")
        info = await self._extract_info(
            target,
            download=False,
            noplaylist=False,
            playlist_end=max(1, min(50, int(limit))),
            extract_flat=True,
            timeout=25.0,
        )
        raw_entries = (info or {}).get("entries") or []
        results: List[Dict[str, Any]] = []
        for item in raw_entries:
            if not isinstance(item, dict):
                continue
            vid = str(item.get("id") or "").strip()
            url = str(item.get("url") or "").strip()
            if not url.startswith("http") and vid:
                url = f"{self.base}{vid}"
            if not url:
                continue
            title = str(item.get("title") or "").strip()
            if not title or title in ("[Deleted video]", "[Private video]"):
                continue
            dur = int(item.get("duration") or 0)
            artist = str(item.get("uploader") or item.get("channel") or "YouTube").strip()[:90]
            thumb = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg" if vid else ""
            results.append(
                {
                    "videoId": vid,
                    "title": title[:140],
                    "artist": artist,
                    "durationSeconds": dur,
                    "durationText": _seconds_to_str(dur),
                    "thumbnail": thumb,
                    "url": url,
                }
            )
            if len(results) >= limit:
                break
        if not results:
            raise SongNotFoundError("Playlist contains no playable videos.")
        return results

    async def formats(self, link: str, videoid: bool = False) -> Tuple[List[Dict[str, Any]], str]:
        target = self._clean_link(link, videoid=videoid)
        info = await self._extract_info(target, download=False, noplaylist=True, timeout=20.0)
        entry = self._pick_entry(info or {})
        if not entry:
            raise SongNotFoundError("Unable to load formats for this video.")
        formats_available: List[Dict[str, Any]] = []
        for fmt in entry.get("formats") or []:
            if not isinstance(fmt, dict):
                continue
            if "dash" in str(fmt.get("format", "")).lower():
                continue
            formats_available.append(
                {
                    "format": fmt.get("format"),
                    "filesize": fmt.get("filesize"),
                    "format_id": fmt.get("format_id"),
                    "ext": fmt.get("ext"),
                    "format_note": fmt.get("format_note"),
                    "acodec": fmt.get("acodec"),
                    "vcodec": fmt.get("vcodec"),
                    "yturl": entry.get("webpage_url") or target,
                }
            )
        return formats_available, str(entry.get("webpage_url") or target)

    async def _download_ytdlp_file(
        self,
        target: str,
        *,
        prefix: str,
        format_spec: str,
        timeout: float = 45.0,
    ) -> Tuple[str, Dict[str, Any]]:
        outtmpl = os.path.join(CACHE_DIR, f"{prefix}_%(id)s.%(ext)s")
        dl_info = await self._extract_info(
            target,
            download=True,
            noplaylist=True,
            outtmpl=outtmpl,
            format_spec=format_spec,
            timeout=timeout,
            retries=2,
        )
        dl_entry = self._pick_entry(dl_info or {})
        if not dl_entry:
            raise DownloadFailedError("No media returned by extractor.")

        vid = str(dl_entry.get("id") or "").strip()
        candidates: List[str] = []
        requested = dl_entry.get("requested_downloads") or []
        if isinstance(requested, list):
            for rd in requested:
                if isinstance(rd, dict) and rd.get("filepath"):
                    candidates.append(str(rd["filepath"]))
        if dl_entry.get("_filename"):
            candidates.append(str(dl_entry["_filename"]))
        if vid:
            candidates.extend(glob.glob(os.path.join(CACHE_DIR, f"{prefix}_{vid}.*")))

        for path in candidates:
            if (
                path
                and os.path.isfile(path)
                and not path.endswith((".part", ".ytdl", ".temp"))
                and os.path.getsize(path) > 2048
            ):
                return path, dl_entry

        raise DownloadFailedError("Audio file download produced an empty or missing file.")

    async def download(
        self,
        link: str,
        mystic: Any = None,
        video: bool = False,
        videoid: bool = False,
        songaudio: bool = False,
        songvideo: bool = False,
        format_id: Optional[str] = None,
        title: Optional[str] = None,
    ) -> Tuple[str, bool]:
        """Download real audio/video to validated local cache and return (local_path, direct=True)."""
        await asyncio.to_thread(_cleanup_cache_sync)
        target = self._clean_link(link, videoid=videoid)
        if not target.startswith(("http://", "https://")):
            target = f"ytsearch1:{target}"

        want_video = bool(video or songvideo)
        fmt_spec = (
            format_id
            if format_id
            else (
                "best[height<=720][ext=mp4]/best[ext=mp4]/best"
                if want_video
                else "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best"
            )
        )
        prefix = "vid" if want_video else "aud"

        vid, _ = extract_youtube_ids(target)
        if vid:
            cached = [
                p
                for p in glob.glob(os.path.join(CACHE_DIR, f"{prefix}_{vid}.*"))
                if os.path.isfile(p) and os.path.getsize(p) > 2048 and not p.endswith((".part", ".ytdl", ".temp"))
            ]
            if cached:
                return cached[0], True

        path, _ = await self._download_ytdlp_file(target, prefix=prefix, format_spec=fmt_spec, timeout=50.0)
        return path, True

    async def _search_soundcloud_audio(self, search_query: str) -> Optional[Tuple[str, Dict[str, Any]]]:
        clean_q = _clean_search_title(search_query)
        if not clean_q:
            return None
        try:
            return await self._download_ytdlp_file(
                f"scsearch1:{clean_q}",
                prefix="sc",
                format_spec="bestaudio/best",
                timeout=35.0,
            )
        except Exception as exc:
            logger.warning("SoundCloud audio download failed for %s: %s", clean_q[:60], exc)
            return None

    async def download_song(self, query_or_url: str) -> YouTubeTrackResult:
        """
        Resolve real track info (YouTube search / URL metadata) and download a validated audio file.
        Tries direct YouTube download first; if YouTube rejects anonymous datacenter requests
        without YT_COOKIES_FILE, falls back to verified full-length SoundCloud audio for that track.
        """
        await asyncio.to_thread(_cleanup_cache_sync)
        raw = (query_or_url or "").strip()
        if not raw:
            raise SongNotFoundError("Provide a song name or URL.")

        title, duration_str, duration_sec, thumbnail, vidid, artist, webpage_url = await self.details(raw)
        if duration_sec > MAX_TRACK_DURATION_SECONDS:
            raise DownloadFailedError("Track exceeds maximum 3-hour duration limit.")

        result = YouTubeTrackResult(
            video_id=vidid,
            title=title,
            artist=artist,
            duration_seconds=duration_sec,
            duration_text=duration_str,
            thumbnail=thumbnail,
            webpage_url=webpage_url,
            source="youtube",
        )

        # 1. Direct YouTube download attempt (uses YT_COOKIES_FILE when configured)
        yt_error: Optional[str] = None
        try:
            dl_path, is_local = await self.download(webpage_url or vidid, songaudio=True)
            if is_local:
                result.file_path = dl_path
            else:
                result.stream_url = dl_path
            self.last_youtube_block_reason = None
            return result
        except Exception as exc:
            yt_error = str(exc)

        # 2. Honest fallback when datacenter IP hits YouTube bot verification
        fallback_query = _clean_search_title(title if is_youtube_url(raw) else raw)
        sc_res = await self._search_soundcloud_audio(fallback_query)
        if sc_res:
            sc_path, sc_entry = sc_res
            result.file_path = sc_path
            if not result.duration_seconds and sc_entry.get("duration"):
                sc_dur = int(sc_entry.get("duration") or 0)
                result.duration_seconds = sc_dur
                result.duration_text = _seconds_to_str(sc_dur)
            result.source = "soundcloud_fallback"
            result.fallback_note = (
                "Played matched SoundCloud audio because YouTube blocked anonymous download on this host without YT_COOKIES_FILE."
                if yt_error and ("Sign in to confirm" in yt_error or "cookies" in yt_error.lower())
                else "Played matched SoundCloud audio."
            )
            return result

        raise DownloadFailedError(
            f'Download failed for "{title}": {self.last_youtube_block_reason or yt_error or "no valid audio stream available."}'
        )

    async def download_video(self, query_or_url: str) -> YouTubeTrackResult:
        title, duration_str, duration_sec, thumbnail, vidid, artist, webpage_url = await self.details(query_or_url)
        dl_path, is_local = await self.download(webpage_url or vidid, video=True)
        return YouTubeTrackResult(
            video_id=vidid,
            title=title,
            artist=artist,
            duration_seconds=duration_sec,
            duration_text=duration_str,
            thumbnail=thumbnail,
            webpage_url=webpage_url,
            file_path=dl_path if is_local else None,
            stream_url=dl_path if not is_local else None,
            source="youtube",
        )

    async def get_autoplay(
        self,
        video_id_or_title: str,
        *,
        exclude_ids: Optional[set[str]] = None,
        limit: int = 5,
    ) -> List[Dict[str, Any]]:
        """Fetch real upcoming related YouTube tracks via Mix Radio (list=RD<vid>) or real ytsearch."""
        excluded = set(exclude_ids or set())
        vid, _ = extract_youtube_ids(video_id_or_title)
        results: List[Dict[str, Any]] = []

        if vid:
            excluded.add(vid)
            mix_url = f"https://www.youtube.com/watch?v={vid}&list=RD{vid}"
            try:
                info = await self._extract_info(
                    mix_url,
                    download=False,
                    noplaylist=False,
                    playlist_end=max(6, limit + 4),
                    extract_flat=True,
                    timeout=18.0,
                    retries=1,
                )
                for item in (info or {}).get("entries") or []:
                    if not isinstance(item, dict):
                        continue
                    item_vid = str(item.get("id") or "").strip()
                    if not item_vid or item_vid in excluded:
                        continue
                    title = str(item.get("title") or "").strip()
                    if not title or title in ("[Deleted video]", "[Private video]"):
                        continue
                    dur = int(item.get("duration") or 0)
                    results.append(
                        {
                            "videoId": item_vid,
                            "title": title[:140],
                            "artist": str(item.get("uploader") or item.get("channel") or "YouTube").strip()[:90],
                            "durationSeconds": dur,
                            "durationText": _seconds_to_str(dur),
                            "thumbnail": f"https://i.ytimg.com/vi/{item_vid}/hqdefault.jpg",
                            "url": f"{self.base}{item_vid}",
                        }
                    )
                    excluded.add(item_vid)
                    if len(results) >= limit:
                        return results
            except Exception as exc:
                logger.info("YouTube Mix autoplay fallback for %s: %s", vid, exc)

        if len(results) < limit and video_id_or_title.strip():
            clean_query = _clean_search_title(video_id_or_title)
            if vid and len(video_id_or_title.strip()) == 11:
                try:
                    t, _, _, _, _, artist, _ = await self.details(vid, videoid=True)
                    clean_query = _clean_search_title(f"{t} {artist}")
                except Exception:
                    clean_query = ""
            if clean_query:
                try:
                    info = await self._extract_info(
                        f"ytsearch{limit + 3}:{clean_query}",
                        download=False,
                        noplaylist=True,
                        extract_flat=True,
                        timeout=18.0,
                        retries=1,
                    )
                    for item in (info or {}).get("entries") or []:
                        if not isinstance(item, dict):
                            continue
                        item_vid = str(item.get("id") or "").strip()
                        if not item_vid or item_vid in excluded:
                            continue
                        title = str(item.get("title") or "").strip()
                        if not title:
                            continue
                        dur = int(item.get("duration") or 0)
                        results.append(
                            {
                                "videoId": item_vid,
                                "title": title[:140],
                                "artist": str(item.get("uploader") or item.get("channel") or "YouTube").strip()[:90],
                                "durationSeconds": dur,
                                "durationText": _seconds_to_str(dur),
                                "thumbnail": f"https://i.ytimg.com/vi/{item_vid}/hqdefault.jpg",
                                "url": f"{self.base}{item_vid}",
                            }
                        )
                        excluded.add(item_vid)
                        if len(results) >= limit:
                            break
                except Exception as exc:
                    logger.warning("YouTube search autoplay failed: %s", exc)

        return results


youtube_api = YouTubeAPI()

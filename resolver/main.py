"""Ultimate Downloader - resolver service (FastAPI + yt-dlp).

Contract with the Cloudflare Worker (see src/downloader/resolver.ts):
  GET  /health        no auth, instant      -> 200 {"status": "ok", ...}
  GET  /auth-check    auth                  -> 200 {"ok": true} | 401 | 503
  POST /resolve       auth {url, platform}  -> {"ok": true, formats: [...]} | {"ok": false, "error": "..."}
  POST /download      auth {source_url, format_id, platform, max_bytes} -> media bytes | 413 | 5xx

Designed for a small (free-tier) instance: bounded concurrency, in-memory result cache,
single-flight de-duplication of identical in-flight requests, and strict SSRF validation.
"""

from __future__ import annotations

import asyncio
import hmac
import ipaddress
import mimetypes
import os
import re
import shutil
import tempfile
import time
from collections import OrderedDict
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlparse

import yt_dlp
from fastapi import FastAPI, Header, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

VERSION = "2.0.0"
API_KEY = os.getenv("RESOLVER_API_KEY", "").strip()
MIN_KEY_LEN = 32
HAS_FFMPEG = shutil.which("ffmpeg") is not None

# Tunables (environment variables override the defaults).
EXTRACT_SLOTS = int(os.getenv("EXTRACT_SLOTS", "2"))  # concurrent yt-dlp extractions
DOWNLOAD_SLOTS = int(os.getenv("DOWNLOAD_SLOTS", "1"))  # concurrent media downloads (disk/CPU heavy)
EXTRACT_TIMEOUT = float(os.getenv("EXTRACT_TIMEOUT", "17"))  # the Worker gives up at 20 s
QUEUE_WAIT = float(os.getenv("QUEUE_WAIT", "6"))  # max wait for a free extraction slot
DOWNLOAD_QUEUE_WAIT = float(os.getenv("DOWNLOAD_QUEUE_WAIT", "25"))
DOWNLOAD_TIMEOUT = float(os.getenv("DOWNLOAD_TIMEOUT", "150"))
DOWNLOAD_TIMEOUT_X = float(os.getenv("DOWNLOAD_TIMEOUT_X", "470"))  # the Worker allows 8 minutes for X
CACHE_TTL = float(os.getenv("CACHE_TTL", "600"))
NEGATIVE_CACHE_TTL = float(os.getenv("NEGATIVE_CACHE_TTL", "90"))
CACHE_MAX_ITEMS = int(os.getenv("CACHE_MAX_ITEMS", "256"))
MAX_VIDEO_FORMATS = 8

PLATFORM_HOSTS: dict[str, tuple[str, ...]] = {
    "tiktok": ("tiktok.com", "tiktokv.com"),
    "instagram": ("instagram.com", "instagr.am"),
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "facebook": ("facebook.com", "fb.watch", "fb.com"),
    "x": ("x.com", "twitter.com"),
    "pinterest": ("pinterest.com", "pin.it"),
    "reddit": ("reddit.com", "redd.it"),
    "snapchat": ("snapchat.com",),
    "threads": ("threads.net", "threads.com"),
    "vimeo": ("vimeo.com",),
    "dailymotion": ("dailymotion.com", "dai.ly"),
    "twitch": ("twitch.tv",),
}

# Errors that will not change within a minute are cached briefly so dead links cannot hammer the service.
STABLE_ERRORS = {"not_found", "login_required", "no_media"}
FORMAT_ID_RE = re.compile(r"^[A-Za-z0-9._+\-]{1,64}$")


class ApiError(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


class FileTooLarge(Exception):
    pass


class TTLCache:
    """Tiny LRU cache with per-item expiry (monotonic clock)."""

    def __init__(self, max_items: int) -> None:
        self._data: OrderedDict[str, tuple[float, Any]] = OrderedDict()
        self._max = max_items

    def get(self, key: str) -> Any | None:
        item = self._data.get(key)
        if item is None:
            return None
        expires, value = item
        if expires < time.monotonic():
            self._data.pop(key, None)
            return None
        self._data.move_to_end(key)
        return value

    def put(self, key: str, value: Any, ttl: float) -> None:
        self._data[key] = (time.monotonic() + ttl, value)
        self._data.move_to_end(key)
        while len(self._data) > self._max:
            self._data.popitem(last=False)

    def __len__(self) -> int:
        return len(self._data)


CACHE = TTLCache(CACHE_MAX_ITEMS)
_inflight: dict[str, asyncio.Future[Any]] = {}
_extract_sem: asyncio.Semaphore | None = None
_download_sem: asyncio.Semaphore | None = None


def extract_sem() -> asyncio.Semaphore:
    global _extract_sem
    if _extract_sem is None:
        _extract_sem = asyncio.Semaphore(EXTRACT_SLOTS)
    return _extract_sem


def download_sem() -> asyncio.Semaphore:
    global _download_sem
    if _download_sem is None:
        _download_sem = asyncio.Semaphore(DOWNLOAD_SLOTS)
    return _download_sem


# --------------------------------------------------------------------------- validation


def check_auth(authorization: str | None, x_api_key: str | None) -> None:
    if len(API_KEY) < MIN_KEY_LEN:
        raise ApiError(503, "resolver_not_configured")
    supplied = ""
    if authorization and authorization.lower().startswith("bearer "):
        supplied = authorization[7:].strip()
    elif x_api_key:
        supplied = x_api_key.strip()
    if not hmac.compare_digest(supplied.encode(), API_KEY.encode()):
        raise ApiError(401, "unauthorized")


def _host_matches(host: str, domains: tuple[str, ...]) -> bool:
    return any(host == d or host.endswith("." + d) for d in domains)


def infer_platform(raw: str) -> str | None:
    host = (urlparse(raw).hostname or "").lower().rstrip(".")
    for name, domains in PLATFORM_HOSTS.items():
        if _host_matches(host, domains):
            return name
    return None


def validate_url(raw: str, platform: str) -> str:
    """https only, no credentials, no IP literals, no custom ports, host must belong to the platform."""
    try:
        parsed = urlparse(raw)
        host = (parsed.hostname or "").lower().rstrip(".")
        if parsed.scheme != "https" or not host or parsed.username or parsed.password:
            raise ValueError("scheme/host")
        if parsed.port not in (None, 443):
            raise ValueError("port")
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass  # not an IP literal: good
        else:
            raise ValueError("ip literal")
        if not _host_matches(host, PLATFORM_HOSTS[platform]):
            raise ValueError("host")
        return raw
    except (ValueError, KeyError):
        raise ApiError(400, "unsupported") from None


# --------------------------------------------------------------------------- yt-dlp


def base_opts() -> dict[str, Any]:
    return {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 10,
        "retries": 1,
        "extractor_retries": 1,
        "fragment_retries": 1,
        "cachedir": False,
        "check_formats": False,
        "ignoreerrors": False,
    }


def extract(raw: str) -> dict[str, Any]:
    options = base_opts() | {"skip_download": True, "format": "best[acodec!=none][vcodec!=none]/best"}
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(raw, download=False)
    if not info or info.get("_type") == "playlist":
        raise ValueError("no_media")
    return info


def _has(codec: Any) -> bool:
    return codec not in (None, "none")


def _is_direct(item: dict[str, Any]) -> bool:
    return str(item.get("protocol") or "https") in ("https", "http")


def _size(item: dict[str, Any]) -> int | None:
    size = item.get("filesize") or item.get("filesize_approx")
    try:
        return int(size) if size and int(size) > 0 else None
    except (TypeError, ValueError):
        return None


def format_result(info: dict[str, Any], platform: str = "") -> dict[str, Any]:
    """Builds the JSON the Worker expects: the best format per height (plus one audio track)."""
    allow_hls = platform == "x" and HAS_FFMPEG
    single = not info.get("formats")
    items = list(info.get("formats") or [info])
    videos: list[dict[str, Any]] = []
    audios: list[dict[str, Any]] = []
    for item in items:
        media_url = item.get("url")
        if not media_url or not str(media_url).startswith("https://"):
            continue
        direct = _is_direct(item)
        if not direct and not (allow_hls and str(item.get("protocol") or "").startswith("m3u8")):
            continue
        if _has(item.get("vcodec")) and _has(item.get("acodec")):
            videos.append(item)
        elif not _has(item.get("vcodec")) and _has(item.get("acodec")) and direct:
            if str(item.get("ext") or "").lower() in ("m4a", "mp3"):  # the only audio types Telegram plays
                audios.append(item)
        elif single and item.get("vcodec") is None and item.get("acodec") is None and direct:
            videos.append(item)  # single-format extractors that do not report codecs

    def watermarked(it: dict[str, Any]) -> bool:
        return "watermark" in str(it.get("format_note") or "").lower()

    if any(not watermarked(v) for v in videos):
        videos = [v for v in videos if not watermarked(v)]

    def rank(it: dict[str, Any]) -> tuple[int, float]:
        return (int(it.get("height") or 0), float(it.get("tbr") or 0))

    videos.sort(key=rank, reverse=True)
    best_per_height: list[dict[str, Any]] = []
    seen_heights: set[int] = set()
    for v in videos:
        height = int(v.get("height") or 0)
        if height and height in seen_heights:
            continue
        seen_heights.add(height)
        best_per_height.append(v)
        if len(best_per_height) == MAX_VIDEO_FORMATS:
            break

    formats: list[dict[str, Any]] = []
    for v in best_per_height:
        fmt: dict[str, Any] = {
            "id": str(v.get("format_id") or len(formats))[:48],
            "kind": "video",
            "url": v["url"],
            "ext": str(v.get("ext") or "mp4")[:12],
        }
        if v.get("height"):
            fmt["height"] = int(v["height"])
        size = _size(v)
        if size:
            fmt["size"] = size
        formats.append(fmt)
    if audios:
        a = max(audios, key=lambda it: float(it.get("abr") or it.get("tbr") or 0))
        afmt: dict[str, Any] = {
            "id": str(a.get("format_id") or "audio")[:48],
            "kind": "audio",
            "url": a["url"],
            "ext": str(a.get("ext") or "m4a")[:12],
        }
        asize = _size(a)
        if asize:
            afmt["size"] = asize
        formats.append(afmt)
    if not any(f["kind"] == "video" for f in formats):
        raise ValueError("no_media")

    thumbnail = str(info.get("thumbnail") or "")
    duration = info.get("duration")
    return {
        "ok": True,
        "title": str(info.get("title") or "Media")[:300],
        "author": str(info.get("uploader") or info.get("channel") or "")[:120],
        "thumbnail": thumbnail if thumbnail.startswith("https://") else None,
        "duration": int(duration) if duration else None,
        "contentType": "video",
        "formats": formats,
    }


def classify_error(exc: Exception) -> str:
    msg = str(exc).lower()
    if any(w in msg for w in ("login", "sign in", "private", "authentication", "cookies", "age-restricted", "confirm your age")):
        return "login_required"
    if any(w in msg for w in ("not available", "unavailable", "removed", "deleted", "does not exist", "404", "not found")):
        return "not_found"
    return "no_media"


def _consume(task: asyncio.Future[Any]) -> None:
    if not task.cancelled():
        task.exception()  # mark retrieved: nobody may be awaiting a timed-out job


async def _acquire(sem: asyncio.Semaphore, wait: float) -> None:
    try:
        await asyncio.wait_for(sem.acquire(), timeout=wait)
    except asyncio.TimeoutError:
        raise ApiError(429, "busy") from None


async def _extract_job(url: str, platform: str) -> dict[str, Any]:
    await _acquire(extract_sem(), QUEUE_WAIT)
    thread = asyncio.ensure_future(asyncio.to_thread(extract, url))

    def _release(t: asyncio.Future[Any]) -> None:
        _consume(t)
        extract_sem().release()  # held until the worker thread really ends, even after a timeout

    thread.add_done_callback(_release)
    try:
        info = await asyncio.wait_for(asyncio.shield(thread), timeout=EXTRACT_TIMEOUT)
    except asyncio.TimeoutError:
        raise ApiError(504, "timeout") from None
    except yt_dlp.utils.DownloadError as exc:
        return {"ok": False, "error": classify_error(exc)}
    except ValueError:
        return {"ok": False, "error": "no_media"}
    try:
        return format_result(info, platform)
    except ValueError:
        return {"ok": False, "error": "no_media"}


async def resolve_cached(url: str, platform: str) -> dict[str, Any]:
    key = f"{platform}|{url}"
    hit = CACHE.get(key)
    if hit is not None:
        return hit
    fut = _inflight.get(key)
    if fut is None:
        fut = asyncio.ensure_future(_extract_job(url, platform))
        _inflight[key] = fut

        def _finished(t: asyncio.Future[Any], k: str = key) -> None:
            _inflight.pop(k, None)
            _consume(t)

        fut.add_done_callback(_finished)
    result = await asyncio.shield(fut)
    if result.get("ok"):
        CACHE.put(key, result, CACHE_TTL)
    elif result.get("error") in STABLE_ERRORS:
        CACHE.put(key, result, NEGATIVE_CACHE_TTL)
    return result


class _Capture:
    """yt-dlp logger that only remembers messages (used to detect the max-filesize skip)."""

    def __init__(self) -> None:
        self.text = ""

    def _add(self, msg: Any) -> None:
        self.text += f"{msg}\n"

    debug = info = warning = error = _add


def fetch_media(url: str, format_id: str, max_bytes: int, workdir: str) -> str:
    log = _Capture()
    options = base_opts() | {
        "format": format_id,
        "outtmpl": os.path.join(workdir, "media.%(ext)s"),
        "max_filesize": max_bytes,
        "merge_output_format": "mp4",
        "concurrent_fragment_downloads": 4,
        "noprogress": True,
        "overwrites": True,
        "logger": log,
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        ydl.extract_info(url, download=True)
    if "larger than max-filesize" in log.text:
        raise FileTooLarge()
    names = [n for n in os.listdir(workdir) if not n.endswith((".part", ".ytdl", ".temp"))]
    if not names:
        raise FileNotFoundError("no file produced")
    path = os.path.join(workdir, sorted(names)[0])
    if os.path.getsize(path) > max_bytes:
        raise FileTooLarge()
    return path


# --------------------------------------------------------------------------- API


def _warm() -> None:
    try:
        with yt_dlp.YoutubeDL(base_opts()) as ydl:
            for name in ("TikTok", "Instagram", "Facebook"):
                ydl.get_info_extractor(name)
    except Exception:  # noqa: BLE001 - warm-up is best effort
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    asyncio.get_running_loop().run_in_executor(None, _warm)  # pre-import extractors: faster first request
    yield


app = FastAPI(title="Ultimate Downloader Resolver", version=VERSION, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(ApiError)
async def api_error_handler(_request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(status_code=exc.status, content={"ok": False, "error": exc.code})


class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    platform: str | None = Field(default=None, min_length=2, max_length=24)


class DownloadRequest(BaseModel):
    source_url: str = Field(min_length=8, max_length=2048)
    format_id: str = Field(min_length=1, max_length=64)
    platform: str = Field(default="tiktok", min_length=2, max_length=24)
    max_bytes: int = Field(ge=1024, le=100 * 1024 * 1024)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "service": "resolver", "version": VERSION, "ffmpeg": HAS_FFMPEG, "cached": len(CACHE)}


@app.get("/auth-check")
async def auth_check(authorization: str | None = Header(default=None), x_api_key: str | None = Header(default=None)) -> dict[str, bool]:
    check_auth(authorization, x_api_key)
    return {"ok": True}


@app.post("/resolve")
async def resolve(req: ResolveRequest, authorization: str | None = Header(default=None), x_api_key: str | None = Header(default=None)) -> Any:
    check_auth(authorization, x_api_key)
    platform = (req.platform or infer_platform(req.url) or "").lower()
    if platform not in PLATFORM_HOSTS:
        return {"ok": False, "error": "unsupported"}
    url = validate_url(req.url, platform)
    return await resolve_cached(url, platform)


@app.post("/download")
async def download(req: DownloadRequest, authorization: str | None = Header(default=None), x_api_key: str | None = Header(default=None)) -> Any:
    check_auth(authorization, x_api_key)
    platform = req.platform.lower()
    if platform not in PLATFORM_HOSTS:
        raise ApiError(400, "unsupported")
    url = validate_url(req.source_url, platform)
    if not FORMAT_ID_RE.match(req.format_id):
        raise ApiError(400, "bad_format")

    await _acquire(download_sem(), DOWNLOAD_QUEUE_WAIT)
    workdir = tempfile.mkdtemp(prefix="dl-")
    thread = asyncio.ensure_future(asyncio.to_thread(fetch_media, url, req.format_id, req.max_bytes, workdir))

    def _release(t: asyncio.Future[Any]) -> None:
        _consume(t)
        download_sem().release()

    thread.add_done_callback(_release)

    def _cleanup(_t: Any = None) -> None:
        shutil.rmtree(workdir, ignore_errors=True)

    timeout = DOWNLOAD_TIMEOUT_X if platform == "x" else DOWNLOAD_TIMEOUT
    try:
        path = await asyncio.wait_for(asyncio.shield(thread), timeout=timeout)
    except asyncio.TimeoutError:
        thread.add_done_callback(_cleanup)  # the worker thread may still be writing: clean up when it ends
        raise ApiError(504, "timeout") from None
    except FileTooLarge:
        _cleanup()
        raise ApiError(413, "too_large") from None
    except yt_dlp.utils.DownloadError as exc:
        _cleanup()
        code = classify_error(exc)
        raise ApiError(410 if code == "not_found" else 502, code) from None
    except Exception:  # noqa: BLE001
        _cleanup()
        raise ApiError(502, "download_failed") from None

    media_type = mimetypes.guess_type(path)[0] or "application/octet-stream"
    return FileResponse(path, media_type=media_type, filename=os.path.basename(path), background=BackgroundTask(_cleanup))

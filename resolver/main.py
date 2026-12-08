from __future__ import annotations

import glob
import hmac
import contextlib
import httpx
import ipaddress
import os
import socket
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from concurrent.futures import Future
from typing import Any
from urllib.parse import urlsplit

import yt_dlp
import imageio_ffmpeg
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

# --- Performance / stability tunables (all optional environment variables) -----------------
EXTRACT_SLOTS = int(os.getenv("EXTRACT_SLOTS", "2"))  # concurrent yt-dlp extractions (small instance: keep low)
EXTRACT_QUEUE_WAIT = float(os.getenv("EXTRACT_QUEUE_WAIT", "6"))  # seconds to wait for a free slot before 429
DOWNLOAD_SLOTS = int(os.getenv("DOWNLOAD_SLOTS", "2"))  # concurrent media downloads (bytes are held in memory)
DOWNLOAD_QUEUE_WAIT = float(os.getenv("DOWNLOAD_QUEUE_WAIT", "25"))
RESULT_TTL = float(os.getenv("RESULT_TTL", "600"))  # successful /resolve results
NEGATIVE_TTL = float(os.getenv("NEGATIVE_TTL", "90"))  # stable failures (deleted/private/no media)
RESULT_CACHE_MAX = int(os.getenv("RESULT_CACHE_MAX", "256"))
DNS_TTL = float(os.getenv("DNS_TTL", "300"))
FOLLOWER_WAIT = float(os.getenv("FOLLOWER_WAIT", "45"))  # max wait for an identical in-flight request
STABLE_ERRORS = {"unavailable", "login_required", "no_media", "drm"}  # never cache resolver_error

_extract_sem = threading.BoundedSemaphore(EXTRACT_SLOTS)
_download_sem = threading.BoundedSemaphore(DOWNLOAD_SLOTS)
_cache_lock = threading.Lock()
_result_cache: "OrderedDict[str, tuple[float, dict[str, Any]]]" = OrderedDict()
_inflight_lock = threading.Lock()
_inflight: "dict[str, Future[dict[str, Any]]]" = {}
_dns_lock = threading.Lock()
_dns_ok: dict[str, float] = {}


def _warm() -> None:
    """Pre-import the heavy extractors in the background so the first real request is faster."""
    try:
        with yt_dlp.YoutubeDL({"quiet": True, "cachedir": False}) as ydl:
            for name in ("TikTok", "Instagram", "Facebook"):
                ydl.get_info_extractor(name)
    except Exception:
        pass


@contextlib.asynccontextmanager
async def _lifespan(_app: FastAPI):
    threading.Thread(target=_warm, daemon=True).start()
    yield


app = FastAPI(title="Ultimate Downloader Resolver", version="1.1.0", lifespan=_lifespan)
API_KEY = os.getenv("RESOLVER_API_KEY", "").strip()
MAX_FORMATS = 40
PLATFORM_HOSTS = {
    "tiktok": ("tiktok.com", "tiktokv.com"),
    "instagram": ("instagram.com",),
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "x": ("x.com", "twitter.com"),
    "facebook": ("facebook.com", "fb.watch", "fb.com"),
    "pinterest": ("pinterest.com", "pin.it"),
    "reddit": ("reddit.com", "redd.it"),
    "snapchat": ("snapchat.com",),
    "threads": ("threads.net", "threads.com"),
    "vimeo": ("vimeo.com",),
    "dailymotion": ("dailymotion.com", "dai.ly"),
    "twitch": ("twitch.tv",),
}

class DownloadRequest(BaseModel):
    source_url: str = Field(min_length=12, max_length=2048)
    format_id: str = Field(min_length=1, max_length=64)
    max_bytes: int = Field(default=50 * 1024 * 1024, ge=1024, le=100 * 1024 * 1024)

class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    platform: str = Field(min_length=1, max_length=20)

def require_api_key(authorization: str | None = Header(default=None)) -> None:
    if len(API_KEY) < 32:
        raise HTTPException(status_code=503, detail="resolver key is not configured")
    expected = "Bearer " + API_KEY
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(status_code=401, detail="unauthorized")

def require_public_dns(host: str) -> None:
    now = time.monotonic()
    with _dns_lock:
        verified_until = _dns_ok.get(host)
    if verified_until is not None and verified_until > now:
        return  # this host was verified as public moments ago (CDN hosts repeat across formats)
    try:
        addresses = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError("host_unresolved") from exc
    if not addresses:
        raise ValueError("host_unresolved")
    for entry in addresses:
        address = ipaddress.ip_address(entry[4][0])
        if not address.is_global:
            raise ValueError("non_public_host")
    with _dns_lock:
        if len(_dns_ok) > 512:
            _dns_ok.clear()
        _dns_ok[host] = now + DNS_TTL

def validate_target(raw_url: str, platform: str) -> str:
    try:
        parsed = urlsplit(raw_url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError()
        host = parsed.hostname.lower().rstrip(".")
        if parsed.port not in (None, 443):
            raise ValueError()
        allowed = PLATFORM_HOSTS.get(platform)
        if not allowed or not any(host == domain or host.endswith("." + domain) for domain in allowed):
            raise ValueError()
        require_public_dns(host)
        return raw_url
    except Exception:
        raise HTTPException(status_code=400, detail="URL does not match a public supported platform") from None

@contextlib.contextmanager
def x_cookie_file(platform: str):
    """Optionally provide an owner-supplied Netscape cookie jar for age-gated X posts."""
    raw = os.getenv("X_COOKIES", "").strip() if platform == "x" else ""
    if not raw:
        yield None
        return
    path = ""
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", prefix="ultimate-x-cookies-", suffix=".txt", delete=False) as cookie_file:
            cookie_file.write(raw)
            path = cookie_file.name
        yield path
    finally:
        if path:
            try:
                os.unlink(path)
            except OSError:
                pass


def _safe_format(fmt: dict[str, Any], index: int) -> dict[str, Any] | None:
    media_url = fmt.get("url")
    if not isinstance(media_url, str) or not media_url.startswith("https://"):
        return None
    try:
        parsed = urlsplit(media_url)
        if not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 443):
            return None
        require_public_dns(parsed.hostname)
    except (ValueError, OSError):
        return None

    vcodec, acodec = fmt.get("vcodec"), fmt.get("acodec")
    # TikTok commonly exposes a direct video stream without an audio track.
    # Do not discard it: Telegram can deliver it as a video, and audio is optional.
    if vcodec and vcodec != "none":
        kind = "video"
    elif acodec and acodec != "none":
        kind = "audio"
    else:
        return None

    item: dict[str, Any] = {
        "id": str(fmt.get("format_id") or index)[:64],
        "kind": kind,
        "url": media_url,
        "ext": str(fmt.get("ext") or "")[:10],
    }
    height = fmt.get("height")
    if isinstance(height, (int, float)) and 0 < height <= 8000:
        item["height"] = int(height)
        item["quality"] = f"{int(height)}p"
    size = fmt.get("filesize") or fmt.get("filesize_approx")
    if isinstance(size, (int, float)) and 0 <= size <= 10**12:
        item["size"] = int(size)
    if kind == "audio":
        item["mime"] = "audio/" + str(fmt.get("ext") or "m4a")
    else:
        item["mime"] = "video/" + str(fmt.get("ext") or "mp4")
    return item

@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "ultimate-downloader-resolver"}

@app.get("/auth-check")
def auth_check(_: None = Depends(require_api_key)) -> dict[str, bool | str]:
    """Confirms the caller's API key without running a media extraction."""
    return {"status": "ok", "authenticated": True}


def _cache_get(key: str) -> dict[str, Any] | None:
    with _cache_lock:
        item = _result_cache.get(key)
        if item is None:
            return None
        expires, value = item
        if expires < time.monotonic():
            _result_cache.pop(key, None)
            return None
        _result_cache.move_to_end(key)
        return value


def _cache_put(key: str, result: dict[str, Any]) -> None:
    if result.get("ok"):
        ttl = RESULT_TTL
    elif result.get("error") in STABLE_ERRORS:
        ttl = NEGATIVE_TTL
    else:
        return  # resolver_error and unknown outcomes are transient: never cached
    with _cache_lock:
        _result_cache[key] = (time.monotonic() + ttl, result)
        _result_cache.move_to_end(key)
        while len(_result_cache) > RESULT_CACHE_MAX:
            _result_cache.popitem(last=False)


@app.post("/resolve")
def resolve(body: ResolveRequest, _: None = Depends(require_api_key)) -> dict[str, Any]:
    platform = body.platform.strip().lower()
    url = validate_target(body.url.strip(), platform)
    key = f"{platform}|{url}"
    cached = _cache_get(key)
    if cached is not None:
        return cached
    with _inflight_lock:
        pending = _inflight.get(key)
        leader = pending is None
        if leader:
            pending = Future()
            _inflight[key] = pending
    assert pending is not None
    if not leader:
        # Identical request already running: share its result instead of extracting twice.
        try:
            return pending.result(timeout=FOLLOWER_WAIT)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=504, detail="resolver timeout") from None
    try:
        if not _extract_sem.acquire(timeout=EXTRACT_QUEUE_WAIT):
            raise HTTPException(status_code=429, detail="resolver busy")
        try:
            result = _resolve_uncached(platform, url)
        finally:
            _extract_sem.release()
        _cache_put(key, result)
        pending.set_result(result)
        return result
    except BaseException as exc:
        pending.set_exception(exc)
        raise
    finally:
        with _inflight_lock:
            _inflight.pop(key, None)


def _resolve_uncached(platform: str, url: str) -> dict[str, Any]:
    options = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        "socket_timeout": 15,
        "retries": 1,
        "extractor_retries": 1,
        "ignoreerrors": False,
        "cachedir": False,
        "format": "best[protocol^=http]/best",
    }
    try:
        # YouTube increasingly challenges datacenter IPs on its default WEB client.
        # Retry with public, non-account player clients before declaring the video gated.
        client_attempts: list[dict[str, Any]] = [{}]
        if platform == "youtube":
            client_attempts.extend([
                {"extractor_args": {"youtube": {"player_client": ["tv"]}}},
                {"extractor_args": {"youtube": {"player_client": ["android_vr"]}}},
            ])
        info = None
        last_download_error: Exception | None = None
        with x_cookie_file(platform) as cookie_path:
            if cookie_path:
                options["cookiefile"] = cookie_path
            for attempt_options in client_attempts:
                try:
                    with yt_dlp.YoutubeDL({**options, **attempt_options}) as ydl:
                        info = ydl.extract_info(url, download=False)
                    if isinstance(info, dict):
                        break
                except yt_dlp.utils.DownloadError as exc:
                    last_download_error = exc
                    # Only continue client fallback for YouTube access challenges.
                    message = str(exc).lower()
                    if platform != "youtube" or not any(
                        marker in message for marker in ("not a bot", "sign in", "confirm you're")
                    ):
                        raise
        if not isinstance(info, dict) and last_download_error is not None:
            raise last_download_error
    except yt_dlp.utils.DownloadError as exc:
        message = str(exc).lower()
        if any(word in message for word in ("private", "login", "sign in", "authentication", "cookies", "not a bot")):
            error = "login_required"
        elif any(word in message for word in ("removed", "not available", "unavailable", "deleted", "does not exist")):
            error = "unavailable"
        elif "drm" in message:
            error = "drm"
        elif any(word in message for word in (
            "timed out", "timeout", "connection reset", "connection refused",
            "temporary failure", "network is unreachable", "name or service not known",
            "http error 429", "http error 5", "502", "503", "504",
            "unable to download webpage",
        )):
            error = "resolver_error"
        else:
            error = "no_media"
        return {"ok": False, "error": error}
    except Exception:
        # Unexpected resolver/runtime faults must never be mislabeled as deleted media.
        # The Worker treats resolver_error as retryable and will wake/retry the job.
        return {"ok": False, "error": "resolver_error"}

    if not isinstance(info, dict) or info.get("_type") == "playlist":
        return {"ok": False, "error": "no_media"}

    raw_formats = info.get("formats") or ([info] if info.get("url") else [])
    formats: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, fmt in enumerate(raw_formats):
        if not isinstance(fmt, dict):
            continue
        item = _safe_format(fmt, index)
        if item and item["url"] not in seen:
            seen.add(item["url"])
            formats.append(item)
        if len(formats) >= MAX_FORMATS:
            break
    if not formats:
        return {"ok": False, "error": "no_media"}

    result: dict[str, Any] = {
        "ok": True,
        "title": str(info.get("title") or "Media")[:300],
        "author": str(info.get("uploader") or info.get("channel") or "")[:100],
        "formats": formats,
        "contentType": "video" if any(f["kind"] == "video" for f in formats) else "audio",
    }
    thumbnail = info.get("thumbnail")
    if isinstance(thumbnail, str) and thumbnail.startswith("https://"):
        result["thumbnail"] = thumbnail[:2048]
    duration = info.get("duration")
    if isinstance(duration, (int, float)) and 0 <= duration <= 259200:
        result["duration"] = int(duration)
    return result


def _download_media_with_ytdlp(source_url: str, platform: str, format_id: str, max_bytes: int) -> tuple[bytes, str]:
    """Download a selected TikTok/X format with extractor headers and normalize it to MP4."""
    options = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "cachedir": False,
        "socket_timeout": 30,
        "retries": 2,
        "fragment_retries": 2,
        "extractor_retries": 2,
        "format": format_id,
        "max_filesize": max_bytes,
        "outtmpl": os.path.join(tempfile.gettempdir(), "unused"),
    }
    if platform == "x":
        # Only X needs remuxing; preserve the existing TikTok download options unchanged.
        options["ffmpeg_location"] = imageio_ffmpeg.get_ffmpeg_exe()
        options["merge_output_format"] = "mp4"
        options["postprocessors"] = [{"key": "FFmpegVideoRemuxer", "preferedformat": "mp4"}]
    with tempfile.TemporaryDirectory(prefix=f"ultimate-{platform}-") as directory:
        options["outtmpl"] = os.path.join(directory, "media.%(ext)s")
        try:
            with x_cookie_file(platform) as cookie_path:
                if cookie_path:
                    options["cookiefile"] = cookie_path
                with yt_dlp.YoutubeDL(options) as ydl:
                    info = ydl.extract_info(source_url, download=True)
                if not isinstance(info, dict):
                    raise ValueError("no_media")
                candidates = glob.glob(os.path.join(directory, "media.*"))
                if not candidates:
                    requested = info.get("requested_downloads") or []
                    filepath = requested[0].get("filepath") if requested and isinstance(requested[0], dict) else None
                    if isinstance(filepath, str) and os.path.isfile(filepath):
                        candidates = [filepath]
                if len(candidates) != 1:
                    raise ValueError("download_output_missing")
                path = candidates[0]
                # X may expose modern/fragmented codecs that Telegram's Android players
                # cannot decode reliably. Re-encode X only to baseline H.264/AAC MP4.
                # TikTok keeps its existing remux/download behavior untouched.
                if platform == "x":
                    normalized_path = os.path.join(directory, "playable.mp4")
                    subprocess.run(
                        [
                            imageio_ffmpeg.get_ffmpeg_exe(),
                            "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                            "-i", path,
                            "-map", "0:v:0", "-map", "0:a?",
                            "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
                            "-movflags", "+faststart", normalized_path,
                        ],
                        check=True,
                        timeout=120,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.PIPE,
                    )
                    if not os.path.isfile(normalized_path):
                        raise ValueError("x_normalized_output_missing")
                    path = normalized_path
                size = os.path.getsize(path)
                if size <= 0:
                    raise ValueError("empty_media")
                if size > max_bytes:
                    raise HTTPException(status_code=413, detail="media exceeds configured size limit")
                with open(path, "rb") as media_file:
                    payload = media_file.read(max_bytes + 1)
                if len(payload) > max_bytes:
                    raise HTTPException(status_code=413, detail="media exceeds configured size limit")
                ext = os.path.splitext(path)[1].lower()
                content_type = "video/mp4" if ext in {".mp4", ".m4v"} else "video/webm" if ext == ".webm" else "application/octet-stream"
                return payload, content_type
        except HTTPException:
            raise
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=504, detail="X video normalization timed out") from None
        except Exception as exc:
            # Keep diagnostics useful without returning signed URLs, query strings, or secrets.
            reason = type(exc).__name__
            raise HTTPException(status_code=502, detail=f"yt-dlp media download failed ({reason})") from None

def _download_limited(source_url: str, platform: str, format_id: str, max_bytes: int) -> tuple[bytes, str]:
    if not _download_sem.acquire(timeout=DOWNLOAD_QUEUE_WAIT):
        # 503 (not 429): the Worker treats 5xx media-proxy failures as retryable and tries again.
        raise HTTPException(status_code=503, detail="resolver busy")
    try:
        return _download_media_with_ytdlp(source_url, platform, format_id, max_bytes)
    finally:
        _download_sem.release()


@app.post("/download")
async def download_media(body: DownloadRequest, _: None = Depends(require_api_key)) -> Response:
    """Download a TikTok/X video with yt-dlp, normalize its container to MP4, and return bounded bytes."""
    host = (urlsplit(body.source_url).hostname or "").lower().rstrip(".")
    platform = next((name for name in ("tiktok", "x") if any(host == domain or host.endswith("." + domain) for domain in PLATFORM_HOSTS[name])), None)
    if platform is None:
        raise HTTPException(status_code=400, detail="URL does not match a supported video platform")
    source_url = validate_target(body.source_url, platform)
    if not body.format_id or not all(ch.isalnum() or ch in "_.-" for ch in body.format_id) or len(body.format_id) > 64:
        raise HTTPException(status_code=400, detail="invalid format id")
    payload, content_type = await run_in_threadpool(
        _download_limited, source_url, platform, body.format_id, body.max_bytes
    )
    return Response(
        content=payload,
        media_type=content_type,
        headers={"Cache-Control": "no-store", "Content-Length": str(len(payload))},
    )

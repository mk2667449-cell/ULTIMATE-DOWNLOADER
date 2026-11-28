from __future__ import annotations

import hmac
import httpx
import ipaddress
import os
import socket
from typing import Any
from urllib.parse import urlsplit

import yt_dlp
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

app = FastAPI(title="Ultimate Downloader Resolver", version="1.0.3")
API_KEY = os.getenv("RESOLVER_API_KEY", "").strip()
MAX_FORMATS = 40
PLATFORM_HOSTS = {
    "tiktok": ("tiktok.com", "tiktokv.com"),
    "instagram": ("instagram.com",),
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "facebook": ("facebook.com", "fb.watch"),
}

class DownloadRequest(BaseModel):
    url: str = Field(min_length=12, max_length=8192)
    max_bytes: int = Field(default=50 * 1024 * 1024, ge=1024, le=100 * 1024 * 1024)

class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    platform: str = Field(min_length=2, max_length=20)

def require_api_key(authorization: str | None = Header(default=None)) -> None:
    if len(API_KEY) < 32:
        raise HTTPException(status_code=503, detail="resolver key is not configured")
    expected = "Bearer " + API_KEY
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(status_code=401, detail="unauthorized")

def require_public_dns(host: str) -> None:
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


@app.post("/resolve")
def resolve(body: ResolveRequest, _: None = Depends(require_api_key)) -> dict[str, Any]:
    platform = body.platform.strip().lower()
    url = validate_target(body.url.strip(), platform)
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
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as exc:
        message = str(exc).lower()
        if any(word in message for word in ("private", "login", "sign in", "authentication", "cookies")):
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


# Only TikTok's known media delivery domains are accepted by the binary proxy.
TIKTOK_MEDIA_SUFFIXES = (
    "tiktok.com", "tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokv.com",
    "byteoversea.com", "ibytedtos.com", "muscdn.com",
)

def validate_tiktok_media_url(raw_url: str) -> str:
    try:
        parsed = urlsplit(raw_url)
        host = (parsed.hostname or "").lower().rstrip(".")
        if parsed.scheme != "https" or not host or parsed.username or parsed.password:
            raise ValueError("invalid_url")
        if parsed.port not in (None, 443):
            raise ValueError("invalid_port")
        if not any(host == suffix or host.endswith("." + suffix) for suffix in TIKTOK_MEDIA_SUFFIXES):
            raise ValueError("media_host_not_allowed")
        require_public_dns(host)
        return raw_url
    except Exception:
        raise HTTPException(status_code=400, detail="media URL is not an allowed public TikTok CDN URL") from None

@app.post("/download")
async def download_media(body: DownloadRequest, _: None = Depends(require_api_key)) -> Response:
    """Fetch a bounded TikTok CDN object from the Resolver network for Worker-to-Telegram upload."""
    current = validate_tiktok_media_url(body.url)
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer": "https://www.tiktok.com/",
        "Origin": "https://www.tiktok.com",
        "Accept": "*/*",
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(45.0, connect=12.0), follow_redirects=False, trust_env=False) as client:
            for hop in range(4):
                async with client.stream("GET", current, headers=headers) as upstream:
                    if upstream.status_code in (301, 302, 303, 307, 308):
                        location = upstream.headers.get("location")
                        if not location:
                            raise HTTPException(status_code=502, detail="media redirect missing location")
                        from urllib.parse import urljoin
                        current = validate_tiktok_media_url(urljoin(current, location))
                        continue
                    if upstream.status_code != 200:
                        raise HTTPException(status_code=502, detail=f"media source returned {upstream.status_code}")
                    declared = int(upstream.headers.get("content-length", "0") or 0)
                    if declared > body.max_bytes:
                        raise HTTPException(status_code=413, detail="media exceeds configured size limit")
                    chunks: list[bytes] = []
                    total = 0
                    async for chunk in upstream.aiter_bytes(256 * 1024):
                        total += len(chunk)
                        if total > body.max_bytes:
                            raise HTTPException(status_code=413, detail="media exceeds configured size limit")
                        chunks.append(chunk)
                    if not total:
                        raise HTTPException(status_code=502, detail="empty media response")
                    content_type = upstream.headers.get("content-type", "application/octet-stream").split(";")[0]
                    return Response(content=b"".join(chunks), media_type=content_type, headers={"Cache-Control": "no-store", "Content-Length": str(total)})
            raise HTTPException(status_code=502, detail="too many media redirects")
    except HTTPException:
        raise
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="media source request failed") from None

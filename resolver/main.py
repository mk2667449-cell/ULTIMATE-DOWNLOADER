from __future__ import annotations

import hmac
import ipaddress
import os
import socket
from typing import Any
from urllib.parse import urlsplit

import yt_dlp
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="Ultimate Downloader Resolver", version="1.0.0")

API_KEY = os.getenv("RESOLVER_API_KEY", "")
MAX_FORMATS = 40
PLATFORM_HOSTS = {
    "tiktok": ("tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"),
    "instagram": ("instagram.com", "www.instagram.com", "m.instagram.com"),
    "youtube": ("youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtu.be", "youtube-nocookie.com"),
    "facebook": ("facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch", "www.fb.watch"),
}

class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    platform: str = Field(min_length=2, max_length=20)

def require_api_key(authorization: str | None = Header(default=None)) -> None:
    if len(API_KEY) < 32:
        raise HTTPException(status_code=503, detail="resolver key is not configured")
    expected = "Bearer " + API_KEY
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(status_code=401, detail="unauthorized")

def validate_target(raw_url: str, platform: str) -> str:
    try:
        parsed = urlsplit(raw_url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError()
        host = parsed.hostname.lower().rstrip(".")
        if parsed.port not in (None, 443):
            raise ValueError()
        allowed = PLATFORM_HOSTS.get(platform)
        if not allowed or not any(host == d or host.endswith("." + d) for d in allowed):
            raise ValueError()
        # Reject literal IPs and local/reserved names before yt-dlp sees the URL.
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            raise ValueError("literal IP hosts are not allowed")
        if host in {"localhost", "localhost.localdomain"} or host.endswith((".local", ".internal", ".test")):
            raise ValueError()
        return raw_url
    except Exception:
        raise HTTPException(status_code=400, detail="URL does not match the selected public platform") from None

def _safe_format(fmt: dict[str, Any], index: int) -> dict[str, Any] | None:
    url = fmt.get("url")
    if not isinstance(url, str) or not url.startswith("https://"):
        return None
    protocol = str(fmt.get("protocol") or "")
    if protocol not in {"https", "http", "m3u8_native", "http_dash_segments"}:
        return None
    vcodec = fmt.get("vcodec")
    acodec = fmt.get("acodec")
    if vcodec and vcodec != "none" and acodec and acodec != "none":
        kind = "video"
    elif acodec and acodec != "none" and (not vcodec or vcodec == "none"):
        kind = "audio"
    else:
        return None
    item: dict[str, Any] = {
        "id": str(fmt.get("format_id") or index)[:64],
        "kind": kind,
        "url": url,
        "ext": str(fmt.get("ext") or "")[:10],
    }
    height = fmt.get("height")
    if isinstance(height, (int, float)) and height > 0:
        item["height"] = int(height)
        item["quality"] = f"{int(height)}p"
    size = fmt.get("filesize") or fmt.get("filesize_approx")
    if isinstance(size, (int, float)) and size >= 0:
        item["size"] = int(size)
    if fmt.get("video_ext") and fmt.get("audio_ext"):
        item["mime"] = "video/" + str(fmt.get("ext") or "mp4")
    elif kind == "audio":
        item["mime"] = "audio/" + str(fmt.get("ext") or "m4a")
    return item

@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "ultimate-downloader-resolver"}

@app.post("/resolve")
def resolve(body: ResolveRequest, _: None = Depends(require_api_key)) -> dict[str, Any]:
    platform = body.platform.strip().lower()
    url = validate_target(body.url.strip(), platform)
    opts = {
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
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError:
        return {"ok": False, "error": "CONTENT_UNAVAILABLE", "message": "The content could not be resolved publicly."}
    except Exception:
        return {"ok": False, "error": "RESOLVER_FAILED", "message": "The platform could not resolve this link."}
    if not isinstance(info, dict):
        return {"ok": False, "error": "NO_MEDIA", "message": "No media was found."}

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
        return {"ok": False, "error": "NO_MEDIA", "message": "No direct public media formats were found."}

    result: dict[str, Any] = {
        "ok": True,
        "title": str(info.get("title") or "")[:300],
        "author": str(info.get("uploader") or info.get("channel") or "")[:100],
        "formats": formats,
    }
    thumbnail = info.get("thumbnail")
    if isinstance(thumbnail, str) and thumbnail.startswith("https://"):
        result["thumbnail"] = thumbnail[:2048]
    duration = info.get("duration")
    if isinstance(duration, (int, float)) and 0 <= duration <= 259200:
        result["duration"] = duration
    result["contentType"] = "video" if any(f["kind"] == "video" for f in formats) else "audio"
    return result

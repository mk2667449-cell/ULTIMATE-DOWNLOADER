from __future__ import annotations

import hmac
import ipaddress
import os
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from urllib.parse import urlparse

import yt_dlp
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="Ultimate Downloader Resolver", version="1.0.0")
POOL = ThreadPoolExecutor(max_workers=2)
API_KEY = os.environ.get("RESOLVER_API_KEY", "")
MAX_URL_LENGTH = 2048
MAX_FORMATS = 15

PLATFORM_HOSTS = {
    "tiktok": ("tiktok.com", "tiktokv.com"),
    "instagram": ("instagram.com",),
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "facebook": ("facebook.com", "fb.watch"),
}

class ResolveRequest(BaseModel):
    url: str = Field(min_length=12, max_length=MAX_URL_LENGTH)
    platform: str = Field(pattern=r"^(tiktok|instagram|youtube|facebook)$")

def host_allowed(host: str, platform: str) -> bool:
    host = host.lower().rstrip(".")
    return any(host == d or host.endswith("." + d) for d in PLATFORM_HOSTS[platform])

def public_https_url(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) > 4096:
        return None
    try:
        parsed = urlparse(value)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            return None
        host = parsed.hostname.lower().rstrip(".")
        try:
            ip = ipaddress.ip_address(host)
            if not ip.is_global:
                return None
        except ValueError:
            if not re.fullmatch(r"[a-z0-9.-]+", host) or host.startswith(".") or ".." in host:
                return None
        return value
    except Exception:
        return None

def extract_media(url: str, platform: str) -> dict[str, Any]:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname or not host_allowed(parsed.hostname, platform):
        return {"ok": False, "error": "unsupported"}

    opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        "extract_flat": False,
        "socket_timeout": 12,
        "retries": 1,
        "fragment_retries": 1,
        "ignoreerrors": False,
        "format": "best",
        "cachedir": False,
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as exc:
        msg = str(exc).lower()
        if any(x in msg for x in ("private", "login", "sign in", "authentication", "cookies")):
            return {"ok": False, "error": "login_required"}
        if any(x in msg for x in ("not available", "unavailable", "removed", "404")):
            return {"ok": False, "error": "unavailable"}
        return {"ok": False, "error": "no_media"}
    except Exception:
        return {"ok": False, "error": "no_media"}

    if not isinstance(info, dict) or info.get("_type") in ("playlist", "multi_video"):
        return {"ok": False, "error": "unsupported"}

    formats: list[dict[str, Any]] = []
    for f in info.get("formats") or []:
        media_url = public_https_url(f.get("url"))
        if not media_url:
            continue
        vcodec = f.get("vcodec")
        acodec = f.get("acodec")
        has_video = bool(vcodec and vcodec != "none")
        has_audio = bool(acodec and acodec != "none")
        if has_video:
            kind = "video"
        elif has_audio:
            kind = "audio"
        else:
            continue
        item: dict[str, Any] = {
            "id": str(f.get("format_id", ""))[:64],
            "kind": kind,
            "url": media_url,
            "ext": str(f.get("ext", ""))[:12],
        }
        if f.get("height") and has_video:
            item["height"] = int(f["height"])
            item["quality"] = f"{int(f['height'])}p"
        if f.get("filesize") or f.get("filesize_approx"):
            item["size"] = int(f.get("filesize") or f.get("filesize_approx"))
        formats.append(item)

    # Prefer formats with both video and audio; do not promise merging in Workers.
    formats.sort(key=lambda x: (x.get("kind") != "video", -(x.get("height") or 0)))
    unique: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in formats:
        key = item["url"]
        if key not in seen:
            seen.add(key)
            unique.append(item)
        if len(unique) >= MAX_FORMATS:
            break

    if not unique:
        return {"ok": False, "error": "no_media"}

    thumbnail = public_https_url(info.get("thumbnail"))
    result: dict[str, Any] = {
        "ok": True,
        "title": str(info.get("title") or "Media")[:300],
        "author": str(info.get("uploader") or info.get("channel") or "")[:120],
        "contentType": "video" if any(x["kind"] == "video" for x in unique) else "audio",
        "formats": unique,
    }
    if thumbnail:
        result["thumbnail"] = thumbnail
    if info.get("duration") is not None:
        result["duration"] = max(0, int(info["duration"]))
    return result

@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "ultimate-downloader-resolver"}

@app.post("/resolve")
def resolve(payload: ResolveRequest, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    if not API_KEY:
        raise HTTPException(status_code=503, detail="resolver authentication is not configured")
    supplied = authorization.removeprefix("Bearer ").strip() if authorization else ""
    if not hmac.compare_digest(supplied, API_KEY):
        raise HTTPException(status_code=401, detail="unauthorized")
    parsed = urlparse(payload.url)
    if parsed.scheme != "https" or not parsed.hostname or not host_allowed(parsed.hostname, payload.platform):
        raise HTTPException(status_code=400, detail="unsupported URL or platform")
    return extract_media(payload.url, payload.platform)

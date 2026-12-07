import asyncio
import os
import socket
from urllib.parse import urlparse

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
import yt_dlp

app = FastAPI(title="Ultimate Downloader Resolver", version="1.0.0")
API_KEY = os.getenv("RESOLVER_API_KEY", "").strip()
PLATFORM_HOSTS = {
    "tiktok": ("tiktok.com", "tiktokv.com"),
    "instagram": ("instagram.com",),
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "facebook": ("facebook.com", "fb.watch"),
}

class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    platform: str = Field(min_length=2, max_length=24)

def validate_url(raw: str, platform: str) -> str:
    try:
        parsed = urlparse(raw)
        host = (parsed.hostname or "").lower().rstrip(".")
        if parsed.scheme != "https" or not host or parsed.username or parsed.password:
            raise ValueError()
        if not any(host == d or host.endswith("." + d) for d in PLATFORM_HOSTS[platform]):
            raise ValueError()
        try:
            socket.inet_aton(host)
            raise ValueError()
        except OSError:
            pass
        return raw
    except Exception:
        raise HTTPException(status_code=400, detail={"ok": False, "error": "unsupported"})

def extract(raw: str) -> dict:
    options = {
        "quiet": True, "no_warnings": True, "noplaylist": True,
        "skip_download": True, "format": "best[acodec!=none][vcodec!=none]/best",
        "socket_timeout": 12, "retries": 1, "extractor_retries": 1,
        "ignoreerrors": False,
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(raw, download=False)
    if not info or info.get("_type") == "playlist":
        raise ValueError("no_media")
    return info

def format_result(info: dict) -> dict:
    formats = []
    seen = set()
    candidates = sorted(
        info.get("formats") or [info],
        key=lambda f: (
            f.get("vcodec") not in (None, "none") and f.get("acodec") not in (None, "none"),
            f.get("height") or 0, f.get("tbr") or 0,
        ),
        reverse=True,
    )
    for item in candidates:
        media_url = item.get("url")
        if not media_url or not media_url.startswith("https://"):
            continue
        if item.get("vcodec") in (None, "none") or item.get("acodec") in (None, "none"):
            continue
        key = (media_url, item.get("ext"))
        if key in seen:
            continue
        seen.add(key)
        fmt = {"id": str(item.get("format_id") or len(formats))[:48],
               "kind": "video", "url": media_url, "ext": str(item.get("ext") or "mp4")[:12]}
        if item.get("height"):
            fmt["height"] = int(item["height"])
        size = item.get("filesize") or item.get("filesize_approx")
        if size and int(size) > 0:
            fmt["size"] = int(size)
        formats.append(fmt)
        if len(formats) == 8:
            break
    if not formats:
        raise ValueError("no_media")
    return {
        "ok": True, "title": str(info.get("title") or "Media")[:300],
        "author": str(info.get("uploader") or info.get("channel") or "")[:120],
        "thumbnail": info.get("thumbnail") if str(info.get("thumbnail") or "").startswith("https://") else None,
        "duration": int(info["duration"]) if info.get("duration") else None,
        "contentType": "video", "formats": formats,
    }

@app.get("/health")
async def health():
    return {"status": "ok", "service": "resolver"}

@app.post("/resolve")
async def resolve(req: ResolveRequest, authorization: str | None = Header(default=None)):
    if not API_KEY:
        raise HTTPException(status_code=503, detail={"ok": False, "error": "resolver_not_configured"})
    if authorization != f"Bearer {API_KEY}":
        raise HTTPException(status_code=401, detail={"ok": False, "error": "unauthorized"})
    platform = req.platform.lower()
    if platform not in PLATFORM_HOSTS:
        return {"ok": False, "error": "unsupported"}
    url = validate_url(req.url, platform)
    try:
        info = await asyncio.wait_for(asyncio.to_thread(extract, url), timeout=24)
        return format_result(info)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail={"ok": False, "error": "timeout"})
    except yt_dlp.utils.DownloadError as exc:
        msg = str(exc).lower()
        if any(word in msg for word in ("login", "sign in", "private", "authentication")):
            return {"ok": False, "error": "login_required"}
        if any(word in msg for word in ("not available", "unavailable", "removed", "deleted")):
            return {"ok": False, "error": "unavailable"}
        return {"ok": False, "error": "no_media"}
    except ValueError:
        return {"ok": False, "error": "no_media"}
    except Exception:
        raise HTTPException(status_code=502, detail={"ok": False, "error": "resolver_failed"})

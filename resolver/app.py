import asyncio
import glob
import os
import socket
import subprocess
import tempfile
from urllib.parse import urlparse

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
import imageio_ffmpeg
import yt_dlp

app = FastAPI(title="Ultimate Downloader Resolver", version="1.1.0")
API_KEY = os.getenv("RESOLVER_API_KEY", "").strip()
PLATFORM_HOSTS = {
    "tiktok": ("tiktok.com", "tiktokv.com"),
    "instagram": ("instagram.com",),
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "facebook": ("facebook.com", "fb.watch"),
    "x": ("x.com", "twitter.com"),
}

class ResolveRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    platform: str = Field(min_length=1, max_length=24)

class DownloadRequest(BaseModel):
    source_url: str = Field(min_length=12, max_length=2048)
    format_id: str = Field(min_length=1, max_length=64)
    max_bytes: int = Field(default=50 * 1024 * 1024, ge=1024, le=100 * 1024 * 1024)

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

def platform_for_url(raw: str) -> str:
    host = (urlparse(raw).hostname or "").lower().rstrip(".")
    for platform in ("x", "tiktok"):
        if any(host == d or host.endswith("." + d) for d in PLATFORM_HOSTS[platform]):
            return platform
    raise HTTPException(status_code=400, detail="unsupported download host")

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

def download_selected(source_url: str, format_id: str, max_bytes: int, normalize_x: bool) -> tuple[bytes, str]:
    if not format_id or not all(ch.isalnum() or ch in "_.-" for ch in format_id):
        raise HTTPException(status_code=400, detail="invalid format id")
    with tempfile.TemporaryDirectory(prefix="ultimate-x-" if normalize_x else "ultimate-media-") as directory:
        output = os.path.join(directory, "media.%(ext)s")
        options = {
            "quiet": True, "no_warnings": True, "noplaylist": True,
            "cachedir": False, "socket_timeout": 30, "retries": 2,
            "fragment_retries": 2, "extractor_retries": 2,
            "format": format_id, "max_filesize": max_bytes, "outtmpl": output,
        }
        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                info = ydl.extract_info(source_url, download=True)
                if not isinstance(info, dict):
                    raise ValueError("no_media")
            candidates = [p for p in glob.glob(os.path.join(directory, "media.*")) if not p.endswith(".part")]
            if len(candidates) != 1:
                raise ValueError("download_output_missing")
            source_path = candidates[0]
            if normalize_x:
                # X can expose fragmented/modern codecs that Telegram's mobile players
                # may not decode consistently. Produce a conventional H.264/AAC MP4.
                target_path = os.path.join(directory, "playable.mp4")
                subprocess.run([
                    imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                    "-i", source_path, "-map", "0:v:0", "-map", "0:a?",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
                    "-movflags", "+faststart", target_path,
                ], check=True, timeout=120, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                source_path = target_path
            size = os.path.getsize(source_path)
            if size <= 0:
                raise ValueError("empty_media")
            if size > max_bytes:
                raise HTTPException(status_code=413, detail="media exceeds configured size limit")
            with open(source_path, "rb") as media_file:
                payload = media_file.read(max_bytes + 1)
            if len(payload) > max_bytes:
                raise HTTPException(status_code=413, detail="media exceeds configured size limit")
            ext = os.path.splitext(source_path)[1].lower()
            content_type = "video/mp4" if ext in {".mp4", ".m4v"} else "video/webm" if ext == ".webm" else "application/octet-stream"
            return payload, content_type
        except HTTPException:
            raise
        except subprocess.TimeoutExpired:
            raise HTTPException(status_code=504, detail="media normalization timed out") from None
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"media download failed ({type(exc).__name__})") from None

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

@app.post("/download")
async def download_media(body: DownloadRequest, authorization: str | None = Header(default=None)) -> Response:
    if not API_KEY:
        raise HTTPException(status_code=503, detail="resolver key is not configured")
    if authorization != f"Bearer {API_KEY}":
        raise HTTPException(status_code=401, detail="unauthorized")
    platform = platform_for_url(body.source_url)
    source_url = validate_url(body.source_url, platform)
    payload, content_type = await asyncio.to_thread(
        download_selected, source_url, body.format_id, body.max_bytes, platform == "x"
    )
    return Response(
        content=payload,
        media_type=content_type,
        headers={"Cache-Control": "no-store", "Content-Length": str(len(payload))},
    )

# Resolver service

Standalone HTTPS media resolver for the Cloudflare Worker. It supports public, non-DRM content only.

## Endpoints
- `GET /health`
- `POST /resolve` with `Authorization: Bearer $RESOLVER_API_KEY` and JSON `{"url":"https://...","platform":"tiktok"}`

Allowed platform IDs: `tiktok`, `instagram`, `youtube`, `facebook`.

## Render
- Runtime: Python
- Build command: `pip install -r resolver/requirements.txt`
- Start command: `uvicorn resolver.main:app --host 0.0.0.0 --port $PORT`
- Environment: set a strong random `RESOLVER_API_KEY` secret.

This service uses yt-dlp for public media metadata and direct format URLs. It does not bypass DRM, login walls, private content, or access controls. Some formats may be unavailable or expire; test each platform before enabling it in the bot.

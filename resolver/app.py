"""Compatibility shim: older Render/Docker start commands use `uvicorn app:app`.

The service itself lives in main.py (`uvicorn main:app`); both entry points serve the same app.
"""

from main import app  # noqa: F401

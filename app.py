"""Single WSGI entrypoint for the Harness labs web interface on Vercel."""

from __future__ import annotations

import json
import mimetypes
import os
import sys
import traceback
from http import HTTPStatus
from pathlib import Path
from typing import Any, Callable, Iterable
from urllib.parse import parse_qs
from wsgiref.simple_server import make_server

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api._common import labs_payload, run_payload  # noqa: E402

PUBLIC = (ROOT / "public").resolve()

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")


def _json(status: int, payload: dict[str, Any]) -> tuple[int, str, bytes]:
    body = json.dumps(payload, indent=2, sort_keys=True).encode("utf-8")
    return status, "application/json; charset=utf-8", body


def _static(path: str) -> tuple[int, str, bytes]:
    relative = path.lstrip("/")
    if relative.startswith("public/"):
        relative = relative[len("public/"):]
    if relative in ("", "index.html"):
        relative = "index.html"
    if "\x00" in relative or "\\" in relative:
        return _json(404, {"error": "not found"})
    parts = relative.split("/")
    if any(part in ("", ".", "..") or part.startswith(".") for part in parts):
        return _json(404, {"error": "not found"})
    target = PUBLIC.joinpath(*parts).resolve()
    if not target.is_relative_to(PUBLIC) or not target.is_file():
        return _json(404, {"error": "not found"})
    content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    if content_type.startswith("text/") or content_type == "application/javascript":
        content_type += "; charset=utf-8"
    return 200, content_type, target.read_bytes()


def _route(path: str, query: str) -> tuple[int, str, bytes]:
    is_prefixed = path == "/harness" or path.startswith("/harness/")
    if is_prefixed:
        path = path[len("/harness"):] or "/"
    if path == "/favicon.ico":
        return 204, "image/x-icon", b""
    if path in ("/api/labs", "/api/labs/"):
        return _json(200, labs_payload())
    if path in ("/api/run", "/api/run/"):
        values = parse_qs(query, keep_blank_values=True).get("lab")
        status, payload = run_payload(values[0] if values else None)
        return _json(status, payload)
    if path == "/api" or path.startswith("/api/"):
        return _json(404, {"error": "not found"})
    return _static(path)


def app(environ: dict[str, Any], start_response: Callable[..., Any]) -> Iterable[bytes]:
    method = environ.get("REQUEST_METHOD", "GET").upper()
    raw_path = environ.get("PATH_INFO", "/") or "/"
    try:
        path = raw_path.encode("latin-1").decode("utf-8")
    except (UnicodeEncodeError, UnicodeDecodeError):
        path = raw_path

    extra: list[tuple[str, str]] = []
    if method not in ("GET", "HEAD"):
        status, content_type, body = _json(405, {"error": "method not allowed; use GET or HEAD"})
        extra.append(("Allow", "GET, HEAD"))
    else:
        try:
            status, content_type, body = _route(path, environ.get("QUERY_STRING", ""))
        except Exception:
            traceback.print_exc()
            status, content_type, body = _json(500, {"error": "internal server error"})

    headers = [
        ("Content-Length", str(len(body))),
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        *extra,
    ]
    if status != 204:
        headers.insert(0, ("Content-Type", content_type))
    if content_type.startswith("application/json"):
        headers.append(("Access-Control-Allow-Origin", "*"))
    start_response(f"{status} {HTTPStatus(status).phrase}", headers)
    return [b"" if method == "HEAD" else body]


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    with make_server("127.0.0.1", port, app) as server:
        print(f"Serving Harness labs at http://127.0.0.1:{port}")
        server.serve_forever()

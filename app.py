"""Single WSGI entrypoint for the Harness Wizard and labs on Vercel."""

from __future__ import annotations

import json
import mimetypes
import os
import sys
import traceback
from http import HTTPStatus
from pathlib import Path
from typing import Any, Callable, Iterable
from wsgiref.simple_server import make_server

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from harnesslab.labs import run_all_labs  # noqa: E402
from harnesslab.site import render_chapter, render_index  # noqa: E402

WEB = (ROOT / "web").resolve()
API_DIR = (ROOT / "api").resolve()
LICENSE_FILE = (ROOT / "LICENSE").resolve()

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("text/plain", ".py")
mimetypes.add_type("text/plain", ".txt")

_LAB_CACHE: dict[str, tuple[str, bytes]] | None = None


def _get_lab_pages() -> dict[str, tuple[str, bytes]]:
    global _LAB_CACHE
    if _LAB_CACHE is not None:
        return _LAB_CACHE
    results = run_all_labs()
    pages: dict[str, tuple[str, bytes]] = {
        "labs": ("text/html; charset=utf-8", render_index(results).encode("utf-8")),
        "labs.html": ("text/html; charset=utf-8", render_index(results).encode("utf-8")),
        "results.json": (
            "application/json; charset=utf-8",
            (json.dumps([r.to_dict() for r in results], indent=2, sort_keys=True) + "\n").encode("utf-8"),
        ),
    }
    for r in results:
        html_bytes = render_chapter(r).encode("utf-8")
        json_bytes = (json.dumps(r.to_dict(), indent=2, sort_keys=True) + "\n").encode("utf-8")
        pages[r.chapter] = ("text/html; charset=utf-8", html_bytes)
        pages[f"{r.chapter}.html"] = ("text/html; charset=utf-8", html_bytes)
        pages[f"{r.chapter}.json"] = ("application/json; charset=utf-8", json_bytes)
    _LAB_CACHE = pages
    return pages


def _json(status: int, payload: dict[str, Any]) -> tuple[int, str, bytes]:
    body = json.dumps(payload, indent=2, sort_keys=True).encode("utf-8")
    return status, "application/json; charset=utf-8", body


def _serve_file(path: Path, force_type: str | None = None) -> tuple[int, str, bytes]:
    mime = force_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    if mime.startswith("text/") or mime in ("application/json", "image/svg+xml"):
        mime = f"{mime}; charset=utf-8"
    return 200, mime, path.read_bytes()


def _strip_base(raw_path: str) -> str:
    path = raw_path or "/"
    if path == "/harness":
        return "/"
    if path.startswith("/harness/"):
        return path[len("/harness"):]
    return path


def _dispatch(method: str, raw_path: str) -> tuple[int, str, bytes]:
    if method not in ("GET", "HEAD"):
        return _json(405, {"error": "method not allowed"})

    path = _strip_base(raw_path)
    rel = path.lstrip("/")

    if rel == "favicon.ico":
        return 204, "image/x-icon", b""

    if rel in ("", "index.html"):
        return _serve_file(WEB / "index.html", "text/html")

    if rel == "analysis-instruction.txt":
        return _serve_file(API_DIR / "analysis-instruction.txt", "text/plain")

    if rel == "LICENSE":
        if LICENSE_FILE.is_file():
            return _serve_file(LICENSE_FILE, "text/plain")
        return _json(404, {"error": "not found"})

    lab_pages = _get_lab_pages()
    if rel in lab_pages:
        mime, body = lab_pages[rel]
        return 200, mime, body

    if "\x00" in rel or "\\" in rel:
        return _json(404, {"error": "not found"})
    parts = rel.split("/")
    if any(part in ("", ".", "..") or part.startswith(".") for part in parts):
        return _json(404, {"error": "not found"})

    target = WEB.joinpath(*parts).resolve()
    if target.is_relative_to(WEB) and target.is_file():
        return _serve_file(target)

    return _json(404, {"error": "not found"})


def app(
    environ: dict[str, Any],
    start_response: Callable[[str, list[tuple[str, str]]], Any],
) -> Iterable[bytes]:
    method = environ.get("REQUEST_METHOD", "GET").upper()
    raw_path = environ.get("PATH_INFO", "/") or "/"
    try:
        status, content_type, body = _dispatch(method, raw_path)
    except Exception as exc:  # pragma: no cover
        status, content_type, body = _json(500, {"error": str(exc), "detail": traceback.format_exc()})

    reason = HTTPStatus(status).phrase
    headers = [
        ("Content-Type", content_type),
        ("Content-Length", str(len(body))),
        ("Cache-Control", "no-store" if content_type.startswith("application/json") else "public, max-age=300"),
    ]
    start_response(f"{status} {reason}", headers)
    return [b"" if method == "HEAD" else body]


if __name__ == "__main__":  # pragma: no cover
    port = int(os.environ.get("PORT", "8000"))
    print(f"Serving Harness Wizard at http://127.0.0.1:{port}/")
    make_server("127.0.0.1", port, app).serve_forever()

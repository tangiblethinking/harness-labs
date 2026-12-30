"""GET /api/labs - list the chapter labs with titles and descriptions."""

from __future__ import annotations

try:
    from api._common import JsonHandler, labs_payload
except ImportError:  # executed as a top-level module
    from _common import JsonHandler, labs_payload  # type: ignore


class handler(JsonHandler):
    def do_GET(self) -> None:  # noqa: N802
        try:
            self.send_json(200, labs_payload())
        except Exception as exc:  # pragma: no cover - defensive
            self.send_json(500, {"error": f"{type(exc).__name__}: {exc}"})

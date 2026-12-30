"""GET /api/run?lab=ch07 (or lab=all) - run a lab and return its LabResult as JSON."""

from __future__ import annotations

try:
    from api._common import JsonHandler, query_param, run_payload
except ImportError:  # executed as a top-level module
    from _common import JsonHandler, query_param, run_payload  # type: ignore


class handler(JsonHandler):
    def do_GET(self) -> None:  # noqa: N802
        try:
            status, payload = run_payload(query_param(self.path, "lab"))
        except Exception as exc:  # pragma: no cover - defensive
            status, payload = 500, {"error": f"{type(exc).__name__}: {exc}"}
        self.send_json(status, payload)

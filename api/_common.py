"""Shared helpers for the Vercel Python functions.

The chapter labs are imported statically (not only through
``importlib`` inside ``harnesslab.labs``) so Vercel's bundler always
includes every chapter module in the function bundle.
"""

from __future__ import annotations

import json
import os
import sys
from http.server import BaseHTTPRequestHandler
from typing import Any
from urllib.parse import parse_qs, urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import chapters.ch01.scenario  # noqa: E402,F401
import chapters.ch02.scenario  # noqa: E402,F401
import chapters.ch03.scenario  # noqa: E402,F401
import chapters.ch04.scenario  # noqa: E402,F401
import chapters.ch05.scenario  # noqa: E402,F401
import chapters.ch06.scenario  # noqa: E402,F401
import chapters.ch07.scenario  # noqa: E402,F401
import chapters.ch08.scenario  # noqa: E402,F401
import chapters.ch09.scenario  # noqa: E402,F401
import chapters.ch10.scenario  # noqa: E402,F401
from harnesslab.labs import CHAPTERS, run_all_labs, run_lab  # noqa: E402

# Short, plain-language descriptions of what each lab exercises.
DESCRIPTIONS: dict[str, str] = {
    "ch01": "Maps an unsafe shared-tool agent project onto a secure harness: blocks or escalates unsafe paths, checkpoints before privileged work, and shows governed hill climbing.",
    "ch02": "Graduated autonomy: low-risk work runs on its own, supervised actions wait for approval, budget exhaustion and secret access are blocked, and rollback runs for reversible actions.",
    "ch03": "Per-agent and per-task identities with short-lived, audience-bound credentials, delegation chains, revocation, pause/resume rotation, and least-privilege scope checks.",
    "ch04": "Intent contracts constrain tools, data, risk, and evidence; detects drift and stale resumes, rewrites unsafe calls, and requires purpose-bound reauthorization.",
    "ch05": "Context trust tiers and provenance: releases only fresh trusted context, quarantines external instructions, and blocks lethal-trifecta egress.",
    "ch06": "Memory as a security boundary: gates memory writes, records a state ledger, promotes safe handoffs, isolates tenants, expires records, and tombstones poisoned memory.",
    "ch07": "Observability and evals: redacted traces, sealed evidence, replay bundles, benchmark regression detection, and governed recursive improvement.",
    "ch08": "Runtime steering: observe, warn, pause, block, kill, quarantine, recover from checkpoint, replay, compensate, and expire bounded policy overlays.",
    "ch09": "Fleet coordination: tenant bulkheads, queues, quotas, rate-limit back-pressure, idempotent retries, compromised-worker quarantine, and capacity epochs.",
    "ch10": "Data governance: routes labeled data through approved model and tool profiles, blocks unsafe egress and residency drift, escalates secret leakage, and proves erasure.",
}


def labs_payload() -> dict[str, Any]:
    return {
        "count": len(CHAPTERS),
        "labs": [
            {
                "key": c.key,
                "chapter": int(c.key[2:]),
                "title": c.title,
                "description": DESCRIPTIONS.get(c.key, ""),
                "parameters": [],
            }
            for c in CHAPTERS
        ],
        "parameters_note": (
            "Each lab's run() takes no arguments; every lab executes a fixed, "
            "deterministic scenario. The only input is the lab selector."
        ),
    }


def run_payload(lab: str | None) -> tuple[int, dict[str, Any]]:
    if lab is None or not lab.strip():
        return 400, {"error": "missing required query parameter 'lab'", "example": "/api/run?lab=ch07"}
    key = lab.strip().lower()
    if key == "all":
        results = [r.to_dict() for r in run_all_labs()]
        return 200, {
            "lab": "all",
            "count": len(results),
            "passed": all(r["passed"] for r in results),
            "results": results,
        }
    known = {c.key for c in CHAPTERS}
    if key not in known:
        return 404, {"error": f"unknown lab {lab!r}", "known": sorted(known) + ["all"]}
    result = run_lab(key).to_dict()
    return 200, {"lab": key, "result": result}


def query_param(path: str, name: str) -> str | None:
    values = parse_qs(urlsplit(path).query, keep_blank_values=True).get(name)
    return values[0] if values else None


class JsonHandler(BaseHTTPRequestHandler):
    """Base class that writes JSON responses with permissive CORS for GET."""

    def send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, indent=2, sort_keys=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:  # noqa: N802
        self.send_json(405, {"error": "method not allowed; use GET"})

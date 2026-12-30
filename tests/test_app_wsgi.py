"""Tests for the single WSGI entrypoint (app.py)."""

from __future__ import annotations

import json
import unittest

import app as wsgi_app


def _call(path: str, method: str = "GET") -> tuple[int, dict[str, str], bytes]:
    captured: dict[str, object] = {}

    def start_response(status: str, headers: list[tuple[str, str]]) -> None:
        captured["status"] = int(status.split(" ", 1)[0])
        captured["headers"] = {k.lower(): v for k, v in headers}

    body = b"".join(wsgi_app.app({"REQUEST_METHOD": method, "PATH_INFO": path}, start_response))
    return captured["status"], captured["headers"], body


class WsgiAppTest(unittest.TestCase):
    def test_front_page_and_credits(self) -> None:
        status, headers, body = _call("/")
        self.assertEqual(status, 200)
        self.assertIn("text/html", headers["content-type"])
        html = body.decode("utf-8")
        self.assertIn("Harness Wizard", html)
        self.assertIn("Ken Huang", html)
        self.assertIn("Apache-2.0", html)
        self.assertIn("/LICENSE", html)

    def test_harness_base_path_works(self) -> None:
        for path in ("/harness", "/harness/", "/harness/app.js", "/harness/LICENSE"):
            status, _, _ = _call(path)
            self.assertEqual(status, 200, f"failed on {path}")

    def test_assets_and_license_served(self) -> None:
        for path, snippet in (
            ("/app.js", "makeFiles"),
            ("/core.js", "export function makeFiles"),
            ("/check_rules.py", "def run_check"),
            ("/install.py", "def main"),
            ("/analysis-instruction.txt", "rule"),
            ("/LICENSE", "Apache License"),
        ):
            status, _, body = _call(path)
            self.assertEqual(status, 200, f"failed on {path}")
            self.assertIn(snippet, body.decode("utf-8"), f"missing {snippet} in {path}")

    def test_labs_and_results_json(self) -> None:
        status, _, body = _call("/labs")
        self.assertEqual(status, 200)
        self.assertIn("ch01", body.decode("utf-8"))
        self.assertIn("Ken Huang", body.decode("utf-8"))

        status, _, body = _call("/results.json")
        self.assertEqual(status, 200)
        data = json.loads(body.decode("utf-8"))
        self.assertEqual(len(data), 10)

        status, _, body = _call("/ch01")
        self.assertEqual(status, 200)
        self.assertIn("ch01", body.decode("utf-8"))

    def test_favicon_and_404(self) -> None:
        status, _, _ = _call("/favicon.ico")
        self.assertEqual(status, 204)
        status, _, _ = _call("/does-not-exist.txt")
        self.assertEqual(status, 404)



    def test_ai_proxy_validation_and_never_echoes_key(self) -> None:
        import io
        captured: dict[str, object] = {}

        def start_response(status: str, headers: list[tuple[str, str]]) -> None:
            captured["status"] = int(status.split(" ", 1)[0])
            captured["headers"] = {k.lower(): v for k, v in headers}

        payload = json.dumps({"provider": "unknown", "apiKey": "SECRET-KEY-SHOULD-NOT-ECHO", "model": "x", "user": "hi"}).encode("utf-8")
        env = {
            "REQUEST_METHOD": "POST",
            "PATH_INFO": "/api/ai",
            "CONTENT_LENGTH": str(len(payload)),
            "wsgi.input": io.BytesIO(payload),
        }
        body = b"".join(wsgi_app.app(env, start_response)).decode("utf-8")
        self.assertEqual(captured["status"], 400)
        self.assertNotIn("SECRET-KEY-SHOULD-NOT-ECHO", body)

        # GET on /api/ai is 405
        status, _, _ = _call("/api/ai", "GET")
        self.assertEqual(status, 405)


if __name__ == "__main__":
    unittest.main()

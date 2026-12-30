from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

from api import labs as labs_api
from api import run as run_api
from api._common import labs_payload, run_payload
from harnesslab.labs import CHAPTERS


class _Router(run_api.handler):
    """Serve /api/labs and /api/run from one local server for the test."""

    def do_GET(self) -> None:  # noqa: N802
        if self.path.split("?")[0].endswith("/api/labs"):
            labs_api.handler.do_GET(self)
        else:
            run_api.handler.do_GET(self)


class ApiPayloadTest(unittest.TestCase):
    def test_labs_payload_lists_every_chapter(self) -> None:
        payload = labs_payload()
        self.assertEqual(payload["count"], len(CHAPTERS))
        self.assertEqual([lab["key"] for lab in payload["labs"]], [c.key for c in CHAPTERS])
        for lab in payload["labs"]:
            self.assertTrue(lab["title"])
            self.assertTrue(lab["description"])

    def test_run_each_lab(self) -> None:
        for chapter in CHAPTERS:
            with self.subTest(chapter=chapter.key):
                status, payload = run_payload(chapter.key)
                self.assertEqual(status, 200)
                self.assertEqual(payload["result"]["chapter"], chapter.key)
                self.assertTrue(payload["result"]["passed"])
                self.assertTrue(payload["result"]["decisions"])

    def test_run_all(self) -> None:
        status, payload = run_payload("all")
        self.assertEqual(status, 200)
        self.assertEqual(payload["count"], len(CHAPTERS))
        self.assertTrue(payload["passed"])

    def test_errors(self) -> None:
        self.assertEqual(run_payload(None)[0], 400)
        self.assertEqual(run_payload("")[0], 400)
        self.assertEqual(run_payload("ch99")[0], 404)


class ApiHttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _Router)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def get(self, path: str) -> tuple[int, dict]:
        try:
            with urllib.request.urlopen(self.base + path, timeout=30) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_http_labs(self) -> None:
        status, payload = self.get("/api/labs")
        self.assertEqual(status, 200)
        self.assertEqual(len(payload["labs"]), 10)

    def test_http_run_every_lab(self) -> None:
        for chapter in CHAPTERS:
            with self.subTest(chapter=chapter.key):
                status, payload = self.get(f"/api/run?lab={chapter.key}")
                self.assertEqual(status, 200)
                self.assertEqual(payload["result"]["chapter"], chapter.key)
        status, payload = self.get("/api/run?lab=all")
        self.assertEqual(status, 200)
        self.assertEqual(len(payload["results"]), 10)

    def test_http_errors(self) -> None:
        self.assertEqual(self.get("/api/run")[0], 400)
        self.assertEqual(self.get("/api/run?lab=nope")[0], 404)


if __name__ == "__main__":
    unittest.main()

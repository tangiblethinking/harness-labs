from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from wsgiref.simple_server import WSGIRequestHandler, make_server

from app import app

from api._common import labs_payload, run_payload
from harnesslab.labs import CHAPTERS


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
        class QuietHandler(WSGIRequestHandler):
            def log_message(self, format, *args):
                pass

        cls.server = make_server("127.0.0.1", 0, app, handler_class=QuietHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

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


    def test_http_pages_and_prefixed_routes(self) -> None:
        expected = (Path(__file__).resolve().parents[1] / "public" / "index.html").read_bytes()
        for path in ("/", "/index.html", "/harness", "/harness/", "/harness/index.html"):
            with self.subTest(path=path):
                with urllib.request.urlopen(self.base + path, timeout=30) as res:
                    self.assertEqual(res.status, 200)
                    self.assertEqual(res.headers.get_content_type(), "text/html")
                    self.assertEqual(res.read(), expected)
        status, payload = self.get("/harness/api/labs")
        self.assertEqual(status, 200)
        self.assertEqual(len(payload["labs"]), 10)
        status, payload = self.get("/harness/api/run?lab=ch07")
        self.assertEqual(status, 200)
        self.assertEqual(payload["result"]["chapter"], "ch07")

    def test_http_head_and_rejected_requests(self) -> None:
        req = urllib.request.Request(self.base + "/", method="HEAD")
        with urllib.request.urlopen(req, timeout=30) as res:
            self.assertEqual(res.status, 200)
            self.assertEqual(res.read(), b"")
        for path in ("/LICENSE", "/app.py", "/api/unknown", "/harness/api/unknown", "/%2e%2e/LICENSE", "/public/../LICENSE"):
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 404)
        req = urllib.request.Request(self.base + "/api/run?lab=ch01", method="POST")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(req, timeout=30)
        self.assertEqual(caught.exception.code, 405)
        caught.exception.close()

if __name__ == "__main__":
    unittest.main()

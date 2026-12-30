from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from harnesslab.labs import CHAPTERS
from harnesslab.site import build


class SiteBuildTest(unittest.TestCase):
    def test_build_writes_every_chapter(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)
            build(output)
            for name in ("index.html", "app.js", "app.css", "ai.js", "core.js", "check_rules.py", "install.py", "analysis-instruction.txt"):
                self.assertTrue((output / name).is_file(), name)
            index = (output / "labs.html").read_text(encoding="utf-8")
            for chapter in CHAPTERS:
                with self.subTest(chapter=chapter.key):
                    self.assertIn(f'href="/{chapter.key}"', index)
                    self.assertTrue((output / f"{chapter.key}.html").is_file())
                    data = json.loads((output / f"{chapter.key}.json").read_text(encoding="utf-8"))
                    self.assertTrue(data["passed"])
            self.assertEqual(len(json.loads((output / "results.json").read_text(encoding="utf-8"))), len(CHAPTERS))


if __name__ == "__main__":
    unittest.main()

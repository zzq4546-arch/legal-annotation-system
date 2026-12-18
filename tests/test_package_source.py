import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from scripts.package_source import verify


class PackageTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "source.zip"

    def test_missing_entry(self):
        with ZipFile(self.path, "w") as archive:
            archive.writestr("README.md", "demo")
        with self.assertRaisesRegex(ValueError, "缺少入口"):
            verify(self.path)

    def test_reject_private_files_even_if_tracked(self):
        for bad in (".local/pilot/feedback.jsonl", "docs/sources/original.docx", "apps/web/.env",
                    "db.properties", "cert.p12", "../other", "apps/web/node_modules/foo.js", ".LOCAL/records.json"):
            with self.subTest(bad=bad):
                with ZipFile(self.path, "w") as archive:
                    for name in ("start-pilot.cmd", "scripts/pilot.ps1", "apps/web/pilot.mjs",
                                 "apps/web/package-lock.json", "apps/api/mvnw.cmd", "apps/api/pom.xml",
                                 "docs/ACCEPTANCE.md", "docs/RELEASE.md", "docs/PILOT.md"):
                        archive.writestr(name, "demo")
                self.assertEqual(verify(self.path), 9)
                with ZipFile(self.path, "a") as archive:
                    archive.writestr(bad, "demo")
                with self.assertRaisesRegex(ValueError, "不应随包"):
                    verify(self.path)

from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from inheritance_gate import collect, compare


class InheritanceGate(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = "packages/analysis/test/a.test.ts"
        self.suite = dict(name=str(self.root / self.file), status="passed",
                          assertionResults=[dict(fullName="same", status="passed") for _ in range(2)])
        self.data = dict(testResults=[self.suite], success=True, numTotalTests=2, numFailedTests=0)

    def read(self, files=None):
        report = self.root / "report.json"
        report.write_text(json.dumps(self.data))
        return collect(self.root, [report], files or {self.file})

    def test_duplicate_names_and_skips(self):
        base = self.read()
        self.assertEqual(compare(base, base)["paired"], 2)
        self.suite["assertionResults"][1]["status"] = "pending"
        changes = compare(base, self.read())["changes"]
        self.assertEqual([(r["occurrence"], r["after"]) for r in changes], [(2, "pending")])

    def test_existing_failures_stay_visible(self):
        self.suite.update(status="failed")
        self.suite["assertionResults"][0]["status"] = "failed"
        self.data.update(success=False, numFailedTests=1)
        self.assertEqual(len(compare(self.read(), self.read())["changes"]), 1)

    def test_lost_case_file_or_shard_is_not_a_pass(self):
        base = self.read()
        with self.assertRaises(ValueError):
            self.read({self.file, "missing.test.ts"})
        self.suite["assertionResults"].pop()
        with self.assertRaises(ValueError):
            self.read()
        self.data["numTotalTests"] = 1
        with self.assertRaises(ValueError):
            compare(base, self.read())

    def test_duplicate_file_or_collection_error(self):
        self.data["testResults"].append(deepcopy(self.suite))
        with self.assertRaises(ValueError):
            self.read()
        self.data["testResults"].pop()
        self.suite["status"] = "failed"
        with self.assertRaises(ValueError):
            self.read()

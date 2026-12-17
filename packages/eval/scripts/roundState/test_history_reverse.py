from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from history_reverse import apply_reverse, candidates


class HistoryReverse(TestCase):
    def test_apply_in_disposable_directory_changes_only_target(self):
        patch = (b"diff --git a/rule.ts b/rule.ts\n--- a/rule.ts\n+++ b/rule.ts\n"
                 b"@@ -1 +1 @@\n-const x = false;\n+const x = true;\n")
        with TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            path = root / "rule.ts"
            fixed = "const x = true;\n"
            path.write_text(fixed)
            self.assertTrue(apply_reverse(root, patch, dry=True))
            self.assertEqual(path.read_text(), fixed)
            self.assertTrue(apply_reverse(root, patch))
            self.assertEqual(path.read_text(), "const x = false;\n")
            self.assertFalse(apply_reverse(root, patch, dry=True))

    def test_requires_existing_passing_assertions_bound_to_the_commit(self):
        sha = "a" * 40
        tickets = {"T1": {"state": "published", "landed": [sha]}}
        path = "packages/analysis/test/fixture.test.ts"
        row = dict(工单="T1", 提交=sha, 文件=path, 旧版="passed", 依据="断言", 名称="n", 索引="i")
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertFalse(candidates(tickets, [row], root))
            (root / path).parent.mkdir(parents=True)
            (root / path).touch()
            for excluded in [dict(row, 旧版="failed"), dict(row, 依据="声明"),
                             dict(row, 文件="packages/analysis/../../outside.test.ts")]:
                self.assertFalse(candidates(tickets, [excluded], root))
            self.assertEqual(candidates(tickets, [row], root)["T1"][sha], [[path, "n", "i"]])
            with self.assertRaises(ValueError):
                candidates(tickets, [dict(row, 提交="b" * 40)], root)

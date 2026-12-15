from hashlib import sha256
from unittest import TestCase

from history_prevention import boundary_status, classify, inventory, primary, score


class HistoryPrevention(TestCase):
    def test_classification_uses_actual_source_paths(self):
        ticket = dict(state="published", title="cooldown", landed=[], source=[], impact="not-production")
        audit = {"T270b": ticket, "T99": dict(ticket, state="draft")}
        rows = inventory(audit, {}, {}, {"T270b": []})
        self.assertEqual(rows[0]["归类"], "无可比源码")
        self.assertEqual(rows[0]["实验"], "未实验")
        self.assertEqual(len(rows), 1)
        self.assertEqual(primary(classify(["packages/eval/scripts/cooldowns.ts"])), "验证与评测")
        self.assertEqual(primary(classify([
            "packages/analysis/src/utils/cooldowns.ts",
            "packages/analysis/src/utils/advancedActions.ts",
        ])), "跨机制")
        with self.assertRaises(ValueError):
            inventory(audit, {}, {}, {})

    def test_only_assertions_count_and_exact_old_binding_matters(self):
        old = ("old.test.ts", "same", 1)
        new = ("new.test.ts", "same", 1)
        clean = {old: "passed", new: "passed"}
        failed = {old: "failed", new: "failed"}
        keywords = dict(linked={(old[0], sha256(b"same").hexdigest()[:20])}, added={new[0]})
        verdict, counts = score(clean, failed, {old: True, new: True}, **keywords)
        self.assertEqual(verdict, "新旧均检出")
        self.assertEqual(counts, {"added": 1, "linked": 1})
        self.assertEqual(score(clean, failed, {old: True, new: False}, **keywords)[0], "运行错误或混合失败")
        self.assertEqual(score(clean, {old: "passed", new: "failed"}, {new: True}, **keywords)[0],
                         "仅新增测试检出")
        self.assertEqual(score(clean, failed, {old: True, new: True}, set(), {new[0]})[1]["other"], 1)
        self.assertEqual(score(clean, clean, {}, **keywords)[0], "所选测试未检出")

    def test_missing_skipped_or_inconsistent_runs_never_pass(self):
        key = ("old.test.ts", "a", 1)
        good, bad = {key: "passed"}, {key: "failed"}
        for before, after in [(good, {}), (bad, good), (good, bad), (good, {key: "pending"})]:
            with self.assertRaises(ValueError):
                score(before, after, {}, set(), set())

    def test_only_net_changes_to_a_ticket_survive(self):
        site = dict(file="one.ts", rule="raw-history", symbol="auraEvents", signature="a")
        entry = dict(sha="a", file=site["file"], priorStatements=[site], fixedStatements=[],
                     baselineViolations=[], reverseViolations=["change"])
        undo = dict(entry, sha="b", priorStatements=[], fixedStatements=[site])
        self.assertEqual(boundary_status([entry], ["a"])["增加点"], 1)
        self.assertEqual(boundary_status([undo], ["b"])["减少点"], 1)
        self.assertEqual(boundary_status([entry, undo], ["a", "b"])["回退边界"], "工单内抵消")
        edit = dict(undo, fixedStatements=[dict(site, signature="b")])
        self.assertEqual(boundary_status([entry, edit], ["a", "b"])["回退边界"], "仅签名变化")
        different = dict(undo, file="two.ts", fixedStatements=[dict(site, file="two.ts")])
        self.assertEqual(boundary_status([entry, different], ["a", "b"])["增加点"], 1)
        with self.assertRaises(ValueError):
            boundary_status([entry], ["b"])

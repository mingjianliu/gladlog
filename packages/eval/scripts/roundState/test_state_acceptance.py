from unittest import TestCase

from state_acceptance import verdict


class StateAcceptance(TestCase):
    def setUp(self):
        self.after = dict(run="a", revision="x", version="v", stats=dict(options={"conditional": 1}))
        self.paired = dict(run="a", baseline="b", paired=dict(views=1, windows=1, actions=1),
                           transitions={"unknown -> conditional": 1}, lostConditional=[])
        self.challenge = dict(run="a", views=1, windows=1, sampled=1, caught={"tampered": 1})
        self.trace = dict(run="a", revision="x", version="v", scope="all",
                          counts=dict(views=1, windows=1), statuses={"conditional": 1}, failures={})

    def result(self):
        return verdict(self.after, self.paired, self.challenge, self.trace)

    def test_complete_and_broken_provenance(self):
        self.assertTrue(self.result()["passed"])
        self.trace["failures"]["missing-line"] = 1
        self.assertFalse(self.result()["passed"])

    def test_lost_detail_cannot_be_omitted(self):
        self.paired["transitions"] = {"conditional -> unknown": 1}
        self.trace["statuses"] = self.after["stats"]["options"] = {"unknown": 1}
        with self.assertRaisesRegex(ValueError, "Missing lost"):
            self.result()
        self.paired["lostConditional"] = [dict(status="unknown")]
        self.assertFalse(self.result()["passed"])

    def test_mixed_shards_and_uncaught_mutations(self):
        for k in ["run", "scope", "version", "revision"]:
            original = self.trace[k]
            self.trace[k] = "other"
            with self.assertRaises(ValueError):
                self.result()
            self.trace[k] = original
        self.challenge["caught"]["tampered"] = 0
        with self.assertRaisesRegex(ValueError, "Missed mutation"):
            self.result()

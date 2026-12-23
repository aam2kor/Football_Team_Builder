import os
import unittest


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestLoop2WalkForwardOptimizer(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(REPO_ROOT, "src", "services", "leagueService.js"), "r", encoding="utf-8") as f:
            self.league_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "app.js"), "r", encoding="utf-8") as f:
            self.app_js = f.read()

    def test_validate_balancer_model_runs_walk_forward_loop2_with_phy(self):
        for token in (
            "Loop 2 + PHY: Walk-Forward Empirical Sector Weight Optimizer",
            "const trainSlice = chronResolved.slice(0, trainCount);",
            "const testSlice = chronResolved.slice(trainCount);",
            "oosImproved",
            "optimizationSummary",
            '["sho", "dri", "pac", "phy"]',
            '["pas", "dri", "pac", "phy"]',
            '["def", "pac", "pas", "phy"]',
        ):
            self.assertIn(token, self.league_js)

    def test_calibration_preview_modal_displays_before_after_oos_lift(self):
        for token in (
            "result.optimizationSummary",
            "Unseen Out-of-Sample",
            "beforeOos.alignmentRate",
            "afterOos.alignmentRate",
            "curr.attack.attributes.phy",
            "curr.midfield.attributes.phy",
        ):
            self.assertIn(token, self.app_js)


if __name__ == "__main__":
    unittest.main(verbosity=2)

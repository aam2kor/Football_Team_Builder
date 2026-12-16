import os
import unittest


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestPureAiSquadSelectionV2(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(REPO_ROOT, "src", "services", "leagueService.js"), "r", encoding="utf-8") as f:
            self.league_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "ai", "geminiClient.js"), "r", encoding="utf-8") as f:
            self.gemini_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "ai", "ollamaClient.js"), "r", encoding="utf-8") as f:
            self.ollama_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "app.js"), "r", encoding="utf-8") as f:
            self.app_js = f.read()

    def test_active_squad_dossier_includes_required_inputs_and_excludes_jersey_fatigue(self):
        start = self.league_js.index("export function buildActiveSquadAiDossier(")
        dossier_fn = self.league_js[start:]
        for token in (
            "secondaryPosition",
            "preferredFoot",
            "notes",
            "gkRole",
            "getPlayerMetricScore",
            "computePositionPlayerRankings",
            "activeGoldenDuos",
            "activeCursedDuos",
            "activeRivalries",
            "Balance Feedback:",
        ):
            self.assertIn(token, dossier_fn)
        # Per user feedback: Jersey Rotation / Fatigue alerts must NOT be included
        self.assertNotIn("computeJerseyRotationStats", dossier_fn)
        self.assertNotIn("Jersey Rotation", dossier_fn)

    def test_gemini_and_ollama_pure_ai_support_dossier_insights_and_self_correction(self):
        for src in (self.gemini_js, self.ollama_js):
            for token in (
                "context.dossierText",
                "context.auditFeedback",
                "insightsApplied",
                "positiveChemistry",
                "negativeChemistryAvoided",
                "gkAndFitnessPlan",
                "balanceSummary",
                "GK_ONLY",
                "OUTFIELD_ONLY",
            ):
                self.assertIn(token, src)

    def test_app_js_wires_closed_loop_audit_gate_and_insights_rendering(self):
        for token in (
            "buildActiveSquadAiDossier",
            "scoreTeamBalance",
            "deltas.attack > 2.5",
            "deltas.midfield > 2.5",
            "deltas.defense > 2.5",
            "fairnessScore < 88",
            "1ms local parity polish",
            "wasAutoRefined",
            "ai-insights-applied-box",
            "Auto-refined for ATT/MID/DEF parity",
            "Pure AI could not complete:",
        ):
            self.assertIn(token, self.app_js)


if __name__ == "__main__":
    unittest.main(verbosity=2)

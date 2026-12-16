import os
import unittest


REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestPreMatchBuildUp(unittest.TestCase):
    def setUp(self):
        with open(os.path.join(REPO_ROOT, "index.html"), "r", encoding="utf-8") as f:
            self.index_html = f.read()
        with open(os.path.join(REPO_ROOT, "src", "services", "leagueService.js"), "r", encoding="utf-8") as f:
            self.league_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "ai", "geminiClient.js"), "r", encoding="utf-8") as f:
            self.gemini_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "ai", "ollamaClient.js"), "r", encoding="utf-8") as f:
            self.ollama_js = f.read()
        with open(os.path.join(REPO_ROOT, "src", "app.js"), "r", encoding="utf-8") as f:
            self.app_js = f.read()

    def test_ui_elements_present_in_index_html(self):
        for token in (
            'id="btn-pre-match-buildup"',
            'id="pre-match-buildup-card"',
            'id="btn-copy-buildup-whatsapp"',
            'id="buildup-headline"',
            'id="buildup-banter-list"',
            'id="buildup-team-a-rally"',
            'id="buildup-team-b-rally"',
            'id="buildup-prediction-teaser"',
            'id="buildup-predicted-scoreline"',
        ):
            self.assertIn(token, self.index_html)

    def test_context_builder_and_ai_generators_wired(self):
        self.assertIn("export function buildPreMatchHypeContext(", self.league_js)
        self.assertIn("auditTeamMatchup(", self.league_js)
        self.assertIn("activeGrudges", self.league_js)
        self.assertIn("teamACursedDuos", self.league_js)
        self.assertIn("export async function generateGeminiPreMatchBuildUp(", self.gemini_js)
        self.assertIn("predictedScoreline", self.gemini_js)
        self.assertIn("export function buildLocalPreMatchBuildUp(", self.ollama_js)
        self.assertIn("predictedScoreline", self.ollama_js)
        self.assertIn("export async function generatePreMatchBuildUp(", self.ollama_js)
        self.assertIn("handleGeneratePreMatchBuildUp", self.app_js)
        self.assertIn("renderPreMatchBuildUpCard", self.app_js)


if __name__ == "__main__":
    unittest.main(verbosity=2)

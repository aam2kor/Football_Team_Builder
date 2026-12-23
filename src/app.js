import { PlayerDatabase, calculateOvr } from "./storage/db.js";
import { buildBalancedTeams, scoreTeamBalance, calculateTeamStats, FORM_MODIFIERS, getEffectivePlayerStats, DEFAULT_SECTOR_WEIGHTS, cloneSectorWeights, getPlayerMetricScore } from "./engine/balancer.js";
import { FORMATIONS, getFormationsForSize, assignPlayersToFormation } from "./engine/formations.js";
import { loadAiConfig, saveAiConfig, testAiConnection, testOllamaConnection, testGeminiConnection, queryAiCoach, queryAiPureTeamSplit, queryLeagueInsights, refineDraftWithAi, getAiScoutRecommendations, generatePreMatchBuildUp } from "./ai/ollamaClient.js";
import { listGeminiModels, getLastResolvedGeminiModel } from "./ai/geminiClient.js";
import {
  fetchLeagueMatches,
  computeHeadToHeadSummary,
  formatLeagueSummaryForAi,
  computeTopWinRatePlayers,
  computeTopWinningChemistries,
  computeTopGoalScorers,
  computeTopConsistentLosers,
  computePlayerH2HRivalries,
  computePlayerJerseyWinRates,
  computeDefensiveLeakageStats,
  computeClutchScorers,
  computeDerbyTrends,
  buildScoutAnalysisPayload,
  auditTeamMatchup,
  computeJerseyRotationStats,
  auditJerseyBalance,
  computePlayerFormTrajectory,
  generateFormMountainSvg,
  generateMiniSparklineSvg,
  validateBalancerModel,
  computePlusMinusAndMoneyballStats,
  computeGiantKillersAndClosers,
  computeChemistryAndKryptoniteStats,
  computeMetaTacticalAnatomy,
  computePositionPlayerRankings,
  buildActiveSquadAiDossier,
  buildPreMatchHypeContext
} from "./services/leagueService.js";

// Initialize Database instance
const db = new PlayerDatabase();

// ============================================================
// Sector Weights — Load from localStorage/Server or use defaults
// ============================================================
function loadSectorWeights() {
  try {
    const saved = localStorage.getItem("ftb_sector_weights");
    if (saved) {
      const parsed = JSON.parse(saved);
      return {
        ...cloneSectorWeights(DEFAULT_SECTOR_WEIGHTS),
        ...parsed,
        pace: parsed.pace || { penaltyMult: DEFAULT_SECTOR_WEIGHTS.pace.penaltyMult },
        physical: parsed.physical || { penaltyMult: DEFAULT_SECTOR_WEIGHTS.physical.penaltyMult },
        overall: parsed.overall || { penaltyMult: DEFAULT_SECTOR_WEIGHTS.overall.penaltyMult }
      };
    }
  } catch (e) { /* ignore */ }
  return cloneSectorWeights(DEFAULT_SECTOR_WEIGHTS);
}

async function syncSectorWeightsFromServer() {
  try {
    const res = await fetch("/api/sector-weights");
    if (res.ok) {
      const data = await res.json();
      if (data && data.sectorWeights && typeof data.sectorWeights === "object") {
        state.sectorWeights = {
          ...cloneSectorWeights(DEFAULT_SECTOR_WEIGHTS),
          ...data.sectorWeights,
          pace: data.sectorWeights.pace || { penaltyMult: DEFAULT_SECTOR_WEIGHTS.pace.penaltyMult },
          physical: data.sectorWeights.physical || { penaltyMult: DEFAULT_SECTOR_WEIGHTS.physical.penaltyMult },
          overall: data.sectorWeights.overall || { penaltyMult: DEFAULT_SECTOR_WEIGHTS.overall.penaltyMult }
        };
        try {
          localStorage.setItem("ftb_sector_weights", JSON.stringify(state.sectorWeights));
        } catch (e) {}
        updateSectorWeightsUI();
      }
    }
  } catch (err) {
    // Offline / fallback
  }
}

function saveSectorWeights(weights) {
  try {
    localStorage.setItem("ftb_sector_weights", JSON.stringify(weights));
  } catch (e) { /* ignore */ }
  persistSectorWeightsToServer(weights);
}

async function persistSectorWeightsToServer(weights) {
  try {
    await fetch("/api/sector-weights", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sectorWeights: weights })
    });
  } catch (err) {
    // Offline / server unavailable
  }
}

// Application State
const state = {
  currentTab: "generator",
  targetTeamSize: 8,
  gkMode: "fixed",
  selectedPlayerIds: new Set(),
  matchdaySettings: {},
  filterPosition: "ALL",
  searchQuery: "",
  sortBy: "ovr_desc",
  rosterViewMode: "cards",
  rankingWindow: "all",
  rankingMinMatches: 0,

  // Generator State
  generatedSolutions: [],
  currentSolutionIndex: 0,
  activeTeamA: [],
  activeTeamB: [],
  formationTeamA: "1-3-3-1",
  formationTeamB: "1-3-3-1",
  formationStrategy: "dynamic",
  teamAName: "Voyagers",
  teamBName: "Boots & Beers",
  balanceMode: "balanced",
  teamAColor: "blue",   // jersey colour: blue | red | yellow | black | white
  teamBColor: "red",
  assignedSlotsA: [],
  assignedSlotsB: [],

  // Configurable Sector Weights
  sectorWeights: loadSectorWeights(),

  // AI Coach State
  aiConfig: loadAiConfig(),
  aiCoachBriefing: null,
  aiInsightsApplied: null,
  aiAuditSummary: null,
  preMatchBuildUp: null,
  aiConstraints: null,
  aiRefineSwaps: [],
  isAiLoading: false,

  // Live League History State
  leagueMatches: [],
  leagueH2H: null,
  leagueSummaryText: "",
  isLeagueLoading: false,
  showAllLeagueMatches: false,

  // Swap State
  selectedSwapPlayerId: null,
  selectedSwapTeam: null,

  // Modal State
  editingPlayerId: null,

  // Stat Breakdown Accordion State
  expandedMetrics: new Set()
};


// ============================================================
// Initialization & Event Listeners
// ============================================================
document.addEventListener("DOMContentLoaded", () => {
  // Pre-select first 16 players on initial load for instant match builder experience
  const allPlayers = db.getAll();
  allPlayers.forEach(p => {
    state.matchdaySettings[p.id] = { fitness: 100, form: "neutral", canRotateGk: true };
  });

  if (allPlayers.length >= 16) {
    allPlayers.slice(0, 16).forEach(p => state.selectedPlayerIds.add(p.id));
  } else {
    allPlayers.forEach(p => state.selectedPlayerIds.add(p.id));
  }

  setupNavigation();
  setupGeneratorEvents();
  setupLeagueEvents();
  setupAiEvents();
  setupRosterEvents();
  setupBackupEvents();
  setupPlayerModalEvents();
  setupPlayerDossierEvents();
  setupAiScoutModal();

  // Initial render
  renderApp();
  updateColorSwatchActiveState("A", state.teamAColor);
  updateColorSwatchActiveState("B", state.teamBColor);

  // Sync latest data from data/players.json and data/sector_weights.json on startup
  syncSectorWeightsFromServer();
  db.syncWithServer().then(synced => {
    if (synced) {
      // Re-initialize selection if empty
      if (state.selectedPlayerIds.size === 0) {
        db.getAll().slice(0, 16).forEach(p => state.selectedPlayerIds.add(p.id));
      }
      renderApp();
    }
  });
});

// ============================================================
// Navigation Tabs
// ============================================================
function setupNavigation() {
  document.querySelectorAll("[data-tab-target]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.currentTab = btn.dataset.tabTarget;
      updateActiveTabUI();
    });
  });
}

function updateActiveTabUI() {
  document.querySelectorAll("[data-tab-target]").forEach(btn => {
    const isTarget = btn.dataset.tabTarget === state.currentTab;
    if (isTarget) {
      btn.className = "flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-lg bg-blue-600 text-white shadow-lg shadow-blue-600/30 transition-all";
    } else {
      btn.className = "flex items-center gap-2 px-3.5 py-2 text-xs font-bold rounded-lg text-slate-300 hover:bg-slate-800/80 transition-all";
    }
  });

  document.querySelectorAll(".tab-view").forEach(view => {
    view.classList.toggle("hidden", view.id !== `view-${state.currentTab}`);
  });

  if (state.currentTab === "generator") {
    renderGeneratorView();
  } else if (state.currentTab === "roster") {
    renderRosterView();
  }
}

// ============================================================
// Generator Tab Logic
// ============================================================
function setupGeneratorEvents() {
  // Target Team Size change (5v5 to 11v11)
  const sizeSelect = document.getElementById("team-size-select");
  if (sizeSelect) {
    sizeSelect.addEventListener("change", (e) => {
      state.targetTeamSize = parseInt(e.target.value, 10);
      updateFormationOptions();
      renderGeneratorView();
    });
  }

  // GK Mode Selector (Fixed vs Rotating)
  const gkSelect = document.getElementById("gk-mode-select");
  if (gkSelect) {
    gkSelect.addEventListener("change", (e) => {
      state.gkMode = e.target.value;
      if (state.gkMode === "rotating") {
        showToast("🔄 Rotating GK Mode: Players will take turns in goal. Balancing considers overall outfield depth and team defensive floor.", "info");
      } else {
        showToast("🧤 Fixed GK Mode: Dedicated GKs will be split equally between teams.", "info");
      }
    });
  }

  // Quick Select Actions
  document.getElementById("btn-quick-select-target")?.addEventListener("click", () => {
    const required = state.targetTeamSize * 2;
    const all = db.getAll();
    state.selectedPlayerIds.clear();
    
    if (state.gkMode === "fixed") {
      const gks = all.filter(p => p.position === "GK");
      gks.slice(0, 2).forEach(p => state.selectedPlayerIds.add(p.id));
    }
    
    const remainingNeeded = required - state.selectedPlayerIds.size;
    const pool = all.filter(p => !state.selectedPlayerIds.has(p.id)).sort((a, b) => b.ovr - a.ovr);
    for (const p of pool) {
      if (state.selectedPlayerIds.size >= required) break;
      state.selectedPlayerIds.add(p.id);
    }
    renderGeneratorView();
  });

  document.getElementById("btn-clear-selection")?.addEventListener("click", () => {
    state.selectedPlayerIds.clear();
    renderGeneratorView();
  });

  document.getElementById("btn-random-select")?.addEventListener("click", () => {
    const required = state.targetTeamSize * 2;
    const all = db.getAll().sort(() => Math.random() - 0.5);
    state.selectedPlayerIds.clear();
    all.slice(0, required).forEach(p => state.selectedPlayerIds.add(p.id));
    renderGeneratorView();
  });

  // Generator Mode
  document.getElementById("balance-mode-select")?.addEventListener("change", (e) => {
    state.balanceMode = e.target.value;
  });

  // Formation Strategy
  document.getElementById("formation-strategy-select")?.addEventListener("change", (e) => {
    state.formationStrategy = e.target.value;
  });

  // Build Teams Button
  document.getElementById("btn-build-teams")?.addEventListener("click", () => {
    handleBuildTeams();
  });

  // Formations Change
  document.getElementById("formation-team-a")?.addEventListener("change", (e) => {
    state.formationTeamA = e.target.value;
    const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
    const formations = getFormationsForSize(sizeKey);
    const formA = formations[state.formationTeamA] || formations[Object.keys(formations)[0]];
    state.assignedSlotsA = assignPlayersToFormation(state.activeTeamA, formA, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
    syncMatchdayPositions();
    renderPitch();
    renderTeamComparison();
  });

  document.getElementById("formation-team-b")?.addEventListener("change", (e) => {
    state.formationTeamB = e.target.value;
    const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
    const formations = getFormationsForSize(sizeKey);
    const formB = formations[state.formationTeamB] || formations[Object.keys(formations)[0]];
    state.assignedSlotsB = assignPlayersToFormation(state.activeTeamB, formB, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
    syncMatchdayPositions();
    renderPitch();
    renderTeamComparison();
  });

  // Team Names
  document.getElementById("team-a-name-input")?.addEventListener("input", (e) => {
    state.teamAName = e.target.value || "Voyagers";
    document.querySelectorAll(".team-a-name-label").forEach(el => el.textContent = state.teamAName);
  });

  document.getElementById("team-b-name-input")?.addEventListener("input", (e) => {
    state.teamBName = e.target.value || "Boots & Beers";
    document.querySelectorAll(".team-b-name-label").forEach(el => el.textContent = state.teamBName);
  });

  // Share Actions
  document.getElementById("btn-swap-teams")?.addEventListener("click", swapEntireTeams);
  document.getElementById("btn-swap-teams-pitch")?.addEventListener("click", swapEntireTeams);
  document.getElementById("btn-pre-match-buildup")?.addEventListener("click", handleGeneratePreMatchBuildUp);
  document.getElementById("btn-copy-buildup-whatsapp")?.addEventListener("click", () => {
    const txt = state.preMatchBuildUp?.whatsappPost;
    if (!txt) return;
    navigator.clipboard.writeText(txt)
      .then(() => showToast("💬 Pre-Match Build-Up copied for WhatsApp!", "success"))
      .catch(() => showToast("Could not copy to clipboard.", "warning"));
  });
  document.getElementById("btn-dismiss-buildup")?.addEventListener("click", () => {
    document.getElementById("pre-match-buildup-card")?.classList.add("hidden");
  });
  document.getElementById("btn-copy-whatsapp")?.addEventListener("click", copyWhatsAppLineup);
  document.getElementById("btn-export-image")?.addEventListener("click", exportPitchAsImage);
  document.getElementById("btn-coin-toss")?.addEventListener("click", triggerCoinToss);
  document.getElementById("btn-random-captains")?.addEventListener("click", assignRandomCaptains);

  // ── Jersey Colour Swatches ────────────────────────────────────
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-team-color-target]");
    if (!btn) return;
    const teamTarget = btn.dataset.teamColorTarget; // "A" or "B"
    const color      = btn.dataset.color;           // blue|red|yellow|black|white|custom_voyagers|custom_boots

    if (teamTarget === "A") {
      state.teamAColor = color;
      updateColorSwatchActiveState("A", color);
    } else {
      state.teamBColor = color;
      updateColorSwatchActiveState("B", color);
    }
    updateTeamNameColors();
    renderPitch();
  });

  // ── Sector Weights Panel ──────────────────────────────────────
  initSectorWeightsPanel();
}

// ============================================================
// Third Half United League Service & Live History
// ============================================================
function setupLeagueEvents() {
  loadLeagueData(false);

  // Sync / Refresh API button
  document.getElementById("btn-refresh-league")?.addEventListener("click", () => {
    loadLeagueData(true);
  });

  // Open / Close AI League Insights Modal
  document.getElementById("btn-open-league-insights")?.addEventListener("click", () => {
    openLeagueInsightsModal();
  });
  document.getElementById("btn-close-league-insights")?.addEventListener("click", () => {
    document.getElementById("modal-league-insights")?.classList.add("hidden");
  });
  document.getElementById("btn-refresh-league-insights")?.addEventListener("click", () => {
    handleGenerateLeagueInsights();
  });
}

async function loadLeagueData(forceRefresh = false) {
  const refreshIcon = document.getElementById("league-refresh-icon");
  if (refreshIcon) refreshIcon.classList.add("animate-spin");

  try {
    const res = await fetchLeagueMatches(forceRefresh);
    state.leagueMatches = res.matches || [];
    state.leagueH2H = computeHeadToHeadSummary(state.leagueMatches);
    state.leagueSummaryText = formatLeagueSummaryForAi(state.leagueMatches);

    renderLeagueHistoryUI();
    if (state.rosterViewMode === "rankings") {
      renderRosterView();
    }
    if (forceRefresh) {
      if (res.source === "proxy" || res.source === "api") {
        showToast(`🔄 Synced ${state.leagueMatches.length} matches from Third Half Utd API!`, "success");
      } else if (res.source === "proxy-stale" || res.source === "cache") {
        showToast(`⚠️ Live API unreachable. Loaded ${state.leagueMatches.length} cached matches.`, "warning");
      } else {
        showToast(`⚠️ Live API unreachable. Using ${state.leagueMatches.length} offline fallback matches.`, "warning");
      }
    }
  } catch (err) {
    console.warn("Failed to load league data:", err);
    if (forceRefresh) {
      showToast("Could not sync with live league API. Using cached match data.", "warning");
    }
  } finally {
    if (refreshIcon) refreshIcon.classList.remove("animate-spin");
  }
}

function renderLeagueHistoryUI() {
  const h2h = state.leagueH2H;
  if (!h2h) return;

  const voyWinsEl = document.getElementById("h2h-voyagers-wins");
  const drawsEl = document.getElementById("h2h-draws-count");
  const bootsWinsEl = document.getElementById("h2h-boots-wins");
  const listEl = document.getElementById("league-recent-matches-list");

  if (voyWinsEl) voyWinsEl.textContent = `${h2h.voyagersWins}W (${h2h.voyagersGoals}G)`;
  if (drawsEl) drawsEl.textContent = `${h2h.draws}D`;
  if (bootsWinsEl) bootsWinsEl.textContent = `${h2h.bootsWins}W (${h2h.bootsGoals}G)`;

  if (listEl) {
    if (h2h.matchHistory.length === 0) {
      listEl.innerHTML = `<span class="text-[11px] text-slate-500">No match records found.</span>`;
      return;
    }

    const totalMatches = h2h.matchHistory.length;
    const matchesToDisplay = state.showAllLeagueMatches ? h2h.matchHistory : h2h.matchHistory.slice(0, 3);

    const matchesHtml = matchesToDisplay.map(m => {
      let badgeBg = "bg-slate-800 text-slate-300 border-slate-700";
      if (m.result === "voyagers_win") badgeBg = "bg-blue-950/70 text-blue-300 border-blue-500/40";
      else if (m.result === "boots_win") badgeBg = "bg-red-950/70 text-red-300 border-red-500/40";
      else badgeBg = "bg-amber-950/70 text-amber-300 border-amber-500/40";

      const balanceTooltip = m.balanceSummary?.hasBalance 
        ? `\n⚖️ Pre-Match Balance: ATT (${m.balanceSummary.attack.label}) | MID (${m.balanceSummary.midfield.label}) | DEF (${m.balanceSummary.defense.label})` 
        : "";

      return `
        <div class="px-2.5 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1.5 whitespace-nowrap ${badgeBg}" title="${m.date} - Voyagers: ${m.voyagersMembers.join(', ')} vs Boots: ${m.bootsMembers.join(', ')}${balanceTooltip}">
          <span class="text-[10px] text-slate-400 font-mono">${m.date.slice(5)}</span>
          <span class="font-black text-blue-400">V ${m.voyagersScore}</span>
          <span class="text-slate-500 font-mono">:</span>
          <span class="font-black text-red-400">${m.bootsScore} B</span>
          ${m.balanceSummary?.hasBalance ? `
            <span class="hidden sm:inline-flex items-center gap-1 text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-950/70 border border-slate-800 text-slate-300 ml-1" title="Pre-Match Balance: ATT ${m.balanceSummary.attack.diffStr} | MID ${m.balanceSummary.midfield.diffStr} | DEF ${m.balanceSummary.defense.diffStr}">
              <span class="text-amber-400 font-sans">⚖️</span>
              <span class="${m.balanceSummary.attack.value < 0 ? 'text-blue-300 font-bold' : m.balanceSummary.attack.value > 0 ? 'text-red-300 font-bold' : 'text-slate-400'}" title="Attack: ${m.balanceSummary.attack.label}">A ${m.balanceSummary.attack.diffStr}</span>
              <span class="text-slate-600">·</span>
              <span class="${m.balanceSummary.midfield.value < 0 ? 'text-blue-300 font-bold' : m.balanceSummary.midfield.value > 0 ? 'text-red-300 font-bold' : 'text-slate-400'}" title="Midfield: ${m.balanceSummary.midfield.label}">M ${m.balanceSummary.midfield.diffStr}</span>
              <span class="text-slate-600">·</span>
              <span class="${m.balanceSummary.defense.value < 0 ? 'text-blue-300 font-bold' : m.balanceSummary.defense.value > 0 ? 'text-red-300 font-bold' : 'text-slate-400'}" title="Defense: ${m.balanceSummary.defense.label}">D ${m.balanceSummary.defense.diffStr}</span>
            </span>
          ` : ''}
        </div>
      `;
    }).join("");

    let toggleBtnHtml = "";
    if (totalMatches > 3) {
      if (state.showAllLeagueMatches) {
        toggleBtnHtml = `
          <button id="btn-toggle-league-matches" type="button" class="px-2 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-[10px] font-bold text-slate-400 hover:text-slate-200 border border-slate-700 whitespace-nowrap transition-colors flex items-center gap-1 cursor-pointer flex-shrink-0" title="Show fewer matches">
            <span>Show less ▴</span>
          </button>
        `;
      } else {
        toggleBtnHtml = `
          <button id="btn-toggle-league-matches" type="button" class="px-2 py-1 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-[10px] font-bold text-slate-400 hover:text-slate-200 border border-slate-700 whitespace-nowrap transition-colors flex items-center gap-1 cursor-pointer flex-shrink-0" title="Show all ${totalMatches} matches">
            <span>+${totalMatches - 3} more ▾</span>
          </button>
        `;
      }
    }

    listEl.innerHTML = matchesHtml + toggleBtnHtml;

    document.getElementById("btn-toggle-league-matches")?.addEventListener("click", () => {
      state.showAllLeagueMatches = !state.showAllLeagueMatches;
      renderLeagueHistoryUI();
    if (state.rosterViewMode === "rankings") {
      renderRosterView();
    }
    });
  }
}

async function openLeagueInsightsModal() {
  const modal = document.getElementById("modal-league-insights");
  if (!modal) return;
  modal.classList.remove("hidden");

  // Update dynamic powered-by header label
  const isGemini = state.aiConfig.provider === "gemini";
  const modelName = isGemini ? (state.aiConfig.geminiModel || "gemini-flash-latest") : state.aiConfig.model;
  const poweredByEl = document.getElementById("league-insights-powered-by");
  if (poweredByEl) {
    poweredByEl.textContent = `Powered by ${isGemini ? 'Google Gemini' : 'Ollama'} (${modelName})`;
  }

  const contentEl = document.getElementById("league-insights-content");
  if (!contentEl || contentEl.innerHTML.trim() === "") {
    handleGenerateLeagueInsights();
  }
}

async function handleGenerateLeagueInsights() {
  const loadingEl = document.getElementById("league-insights-loading");
  const contentEl = document.getElementById("league-insights-content");
  const refreshBtn = document.getElementById("btn-refresh-league-insights");
  const poweredByEl = document.getElementById("league-insights-powered-by");
  const loadingTextEl = document.getElementById("league-insights-loading-text");

  const isGemini = state.aiConfig.provider === "gemini";
  const modelName = isGemini ? (state.aiConfig.geminiModel || "gemini-flash-latest") : state.aiConfig.model;

  if (poweredByEl) {
    poweredByEl.textContent = `Powered by ${isGemini ? 'Google Gemini' : 'Ollama'} (${modelName})`;
  }
  if (loadingTextEl) {
    loadingTextEl.textContent = `Analyzing historical match data with ${isGemini ? `Google Gemini (${modelName})` : `local Ollama (${modelName})`}...`;
  }

  if (loadingEl) loadingEl.classList.remove("hidden");
  if (contentEl) contentEl.classList.add("hidden");
  if (refreshBtn) refreshBtn.disabled = true;

  try {
    const allDbPlayers = db.getAll();
    const topScorers = computeTopGoalScorers(state.leagueMatches, 3);
    const topWinners = computeTopWinRatePlayers(state.leagueMatches, 3);
    const topLosers = computeTopConsistentLosers(state.leagueMatches, 3);
    const topChemistries = computeTopWinningChemistries(state.leagueMatches);
    const derbyTrends = computeDerbyTrends(state.leagueMatches);
    const jerseyRotationStats = computeJerseyRotationStats(state.leagueMatches);

    // Deep Statistical & Meta-Tactical Analytics (Directions 1 & 2)
    const moneyball = computePlusMinusAndMoneyballStats(state.leagueMatches, allDbPlayers);
    const giantKillers = computeGiantKillersAndClosers(state.leagueMatches);
    const chemKrypto = computeChemistryAndKryptoniteStats(state.leagueMatches, 2);
    const metaTactics = computeMetaTacticalAnatomy(state.leagueMatches, allDbPlayers, state.sectorWeights);
    const clutchData = computeClutchScorers(state.leagueMatches);

    // Call LLM / AI service with Grounded Hybrid context (matches + player DB + verified stats)
    const insights = await queryLeagueInsights(state.leagueMatches, state.aiConfig, allDbPlayers);

    if (contentEl) {
      const upsetSummary = giantKillers.leagueUpsetSummary;

      contentEl.innerHTML = `
        <!-- 1. Pundit Headline & Derby Pulse Banner -->
        <div class="p-4 rounded-xl bg-gradient-to-r from-indigo-950/90 via-purple-950/80 to-slate-900 border border-indigo-500/40 space-y-2.5 shadow-md">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-[10px] font-bold text-indigo-300 uppercase tracking-wider flex items-center gap-1.5">
              <span>🎙️</span>
              <span>League Derby Narrative &amp; Meta-Tactical Intelligence</span>
            </span>
            <div class="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              <span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold">
                🏆 #1 Meta Winner: ${metaTactics.topSector.label} (${metaTactics.topSector.winConversionRate}%)
              </span>
              <span class="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 font-bold">
                🗡️ Underdog Upset Rate: ${upsetSummary.upsetRate}%
              </span>
              <span class="px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30 font-bold">
                ⚽ Pace: ${derbyTrends.avgGoalsPerMatch} G/Match
              </span>
            </div>
          </div>
          <h4 class="text-sm sm:text-base font-black text-white leading-snug">${insights.headline}</h4>
        </div>

        <!-- 2. DIRECTION #2: Meta-Tactical Anatomy ("What Actually Wins Derbies?") -->
        <div class="p-4 rounded-xl bg-slate-900/95 border border-purple-500/35 space-y-3.5 shadow-sm">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-slate-800 pb-2">
            <div>
              <span class="text-xs font-black text-purple-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>🧬</span>
                <span>Meta-Tactical Anatomy: What Actually Wins Derbies?</span>
              </span>
              <p class="text-[11px] text-slate-400 mt-0.5">Empirical win conversion rate when a team leads in each tactical sector or attribute across ${metaTactics.analyzedMatches} historical matches.</p>
            </div>
            <span class="text-[10px] font-mono px-2.5 py-1 rounded-lg bg-purple-950/70 text-purple-300 border border-purple-500/30 self-start sm:self-center">
              Balancer Model Alignment: <strong>${metaTactics.alignmentRate}%</strong>
            </span>
          </div>

          <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <!-- Left: Sector Win Conversion Bars -->
            <div class="space-y-2.5 bg-slate-950/60 p-3 rounded-xl border border-slate-800/80">
              <div class="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <span>Tactical Sector Advantage</span>
                <span>Win Rate When Leading (Corr r)</span>
              </div>
              ${metaTactics.sectors.map((sec, idx) => {
                const barColor = idx === 0 ? "from-emerald-500 to-teal-400" : idx === 1 ? "from-blue-500 to-indigo-400" : "from-amber-500 to-orange-400";
                const textColor = idx === 0 ? "text-emerald-300" : idx === 1 ? "text-blue-300" : "text-amber-300";
                const corrStr = sec.corr > 0 ? `+${sec.corr}` : `${sec.corr}`;
                return `
                  <div class="space-y-1">
                    <div class="flex items-center justify-between text-xs">
                      <span class="font-bold text-slate-200 flex items-center gap-1.5">
                        ${idx === 0 ? '<span class="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-black uppercase border border-emerald-500/40">#1 Decider</span>' : ''}
                        <span>${sec.label}</span>
                      </span>
                      <span class="font-mono font-bold ${textColor}">
                        ${sec.winConversionRate}% Win <span class="text-[10px] text-slate-400 font-normal">(${sec.winsWhenLeading}W/${sec.ledMatches}M • r=${corrStr})</span>
                      </span>
                    </div>
                    <div class="w-full h-2 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
                      <div class="h-full bg-gradient-to-r ${barColor} rounded-full transition-all" style="width: ${Math.max(8, sec.winConversionRate)}%"></div>
                    </div>
                  </div>
                `;
              }).join("")}
            </div>

            <!-- Right: Team Attribute Conversion & Favorite vs Underdog Reality -->
            <div class="space-y-2.5 bg-slate-950/60 p-3 rounded-xl border border-slate-800/80 flex flex-col justify-between">
              <div class="space-y-2">
                <div class="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span>Key Attribute Advantage</span>
                  <span>Win / Unbeaten Rate</span>
                </div>
                ${metaTactics.attributes.map((attr, idx) => `
                  <div class="space-y-1">
                    <div class="flex items-center justify-between text-[11px]">
                      <span class="font-bold text-slate-200">${attr.label}</span>
                      <span class="font-mono font-bold ${idx === 0 ? 'text-cyan-300' : 'text-slate-300'}">
                        ${attr.winConversionRate}% Win <span class="text-[10px] text-slate-400 font-normal">(${attr.unbeatenRate}% Unbeaten)</span>
                      </span>
                    </div>
                    <div class="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
                      <div class="h-full ${idx === 0 ? 'bg-cyan-400' : 'bg-indigo-400'} rounded-full" style="width: ${Math.max(8, attr.winConversionRate)}%"></div>
                    </div>
                  </div>
                `).join("")}
              </div>

              <!-- Pre-match Paper Favorite vs Underdog Upset Bar -->
              <div class="pt-2 border-t border-slate-800/80 space-y-1">
                <div class="flex items-center justify-between text-[10px] font-mono">
                  <span class="text-slate-400">📊 Pre-Match Paper Favorites: <strong class="text-blue-300">${upsetSummary.favoriteWins}W (${upsetSummary.favoriteWinRate}%)</strong></span>
                  <span class="text-slate-400">Draws: <strong class="text-slate-300">${upsetSummary.tiltedDraws}</strong></span>
                  <span class="text-slate-400">🗡️ Underdog Upsets: <strong class="text-amber-300">${upsetSummary.underdogUpsets}W (${upsetSummary.upsetRate}%)</strong></span>
                </div>
                <p class="text-[11px] text-purple-200/90 italic bg-purple-950/30 border border-purple-500/20 rounded-lg px-2.5 py-1.5">
                  💡 ${insights.metaTacticalInsight || `${metaTactics.topSector.label} is the #1 match-winning sector (${metaTactics.topSector.winConversionRate}% win rate when leading).`}
                </p>
              </div>
            </div>
          </div>
        </div>

        <!-- 3. DIRECTION #1: Deep Analytical Cards (Moneyball, Plus/Minus, Giant Killers, Cursed Duos, Kryptonite) -->
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">

          <!-- Card A: Plus/Minus (+/-) On-Pitch Impact Leaderboard -->
          <div class="p-3.5 rounded-xl bg-slate-900/95 border border-emerald-500/35 space-y-2 shadow-sm">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>📊</span>
                <span>Plus/Minus (±) Impact Leaders</span>
              </span>
              <span class="text-[9px] font-mono text-slate-400">Net Team GD/Match</span>
            </div>
            <div class="space-y-1.5">
              ${moneyball.plusMinusLeaders.slice(0, 4).map((p, idx) => `
                <div class="flex items-center justify-between text-[11px] bg-slate-950/60 px-2 py-1 rounded-lg border border-slate-800/70">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="text-[10px] font-mono font-bold text-slate-400">#${idx + 1}</span>
                    <span class="font-bold text-white truncate">${p.name}</span>
                    <span class="text-[9px] px-1 py-0.2 rounded bg-slate-800 text-slate-300 font-mono">${p.position}</span>
                  </div>
                  <div class="flex items-center gap-2 font-mono flex-shrink-0">
                    <span class="font-black ${p.plusMinusPerMatch > 0 ? 'text-emerald-400' : p.plusMinusPerMatch < 0 ? 'text-rose-400' : 'text-slate-300'}">
                      ${p.plusMinusPerMatch > 0 ? '+' : ''}${p.plusMinusPerMatch}/M
                    </span>
                    <span class="text-[10px] text-slate-400">(Tot: ${p.goalDiff > 0 ? '+' : ''}${p.goalDiff})</span>
                  </div>
                </div>
              `).join("") || '<span class="text-xs text-slate-500">No data</span>'}
            </div>
          </div>

          <!-- Card B: Moneyball Overperformers (Hidden Gems vs FIFA OVR) -->
          <div class="p-3.5 rounded-xl bg-slate-900/95 border border-cyan-500/35 space-y-2 shadow-sm">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-cyan-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>💎</span>
                <span>Moneyball Gems (Beat OVR)</span>
              </span>
              <span class="text-[9px] font-mono text-slate-400">Actual vs Exp Win%</span>
            </div>
            <div class="space-y-1.5">
              ${moneyball.overperformers.slice(0, 4).map((p) => `
                <div class="flex items-center justify-between text-[11px] bg-slate-950/60 px-2 py-1 rounded-lg border border-slate-800/70">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 font-mono text-[10px] font-bold">${p.ovr}</span>
                    <span class="font-bold text-white truncate">${p.name}</span>
                  </div>
                  <div class="flex items-center gap-1.5 font-mono flex-shrink-0 text-[10px]">
                    <span class="text-emerald-300 font-bold">${p.winRate}% W</span>
                    <span class="text-slate-500">vs ${p.expectedWinRate}% exp</span>
                    <span class="px-1 py-0.2 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                      ${p.winRateDelta >= 0 ? '+' : ''}${p.winRateDelta}%
                    </span>
                  </div>
                </div>
              `).join("") || '<span class="text-xs text-slate-500">No overperformers yet</span>'}
            </div>
          </div>

          <!-- Card C: Paper Tigers (High-OVR Underperformers) -->
          <div class="p-3.5 rounded-xl bg-slate-900/95 border border-rose-500/35 space-y-2 shadow-sm">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>📉</span>
                <span>Paper Tigers (Due a Bounceback)</span>
              </span>
              <span class="text-[9px] font-mono text-slate-400">OVR vs Output</span>
            </div>
            <div class="space-y-1.5">
              ${moneyball.underperformers.slice(0, 4).map((p) => `
                <div class="flex items-center justify-between text-[11px] bg-slate-950/60 px-2 py-1 rounded-lg border border-slate-800/70">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 font-mono text-[10px] font-bold">${p.ovr}</span>
                    <span class="font-bold text-white truncate">${p.name}</span>
                  </div>
                  <div class="flex items-center gap-1.5 font-mono flex-shrink-0 text-[10px]">
                    <span class="text-rose-300 font-bold">${p.winRate}% W</span>
                    <span class="text-slate-500">(${p.plusMinusPerMatch > 0 ? '+' : ''}${p.plusMinusPerMatch} GD/M)</span>
                    <span class="px-1 py-0.2 rounded bg-rose-500/20 text-rose-300 font-bold">${p.winRateDelta}%</span>
                  </div>
                </div>
              `).join("") || '<span class="text-xs text-slate-500">All stars meeting expectations</span>'}
            </div>
          </div>

          <!-- Card D: Giant Killers (Underdog Winners) & Clutch Closers -->
          <div class="p-3.5 rounded-xl bg-slate-900/95 border border-amber-500/35 space-y-2 shadow-sm">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>🗡️</span>
                <span>Giant Killers &amp; Clutch Heroes</span>
              </span>
              <span class="text-[9px] font-mono text-slate-400">Underdog &amp; 1-Goal Games</span>
            </div>
            <div class="space-y-1.5">
              ${giantKillers.giantKillers.slice(0, 2).map((g) => `
                <div class="flex items-center justify-between text-[11px] bg-slate-950/60 px-2 py-1 rounded-lg border border-amber-500/20">
                  <span class="font-bold text-white flex items-center gap-1">
                    <span class="text-[10px]">🗡️</span>
                    <span>${g.name}</span>
                  </span>
                  <span class="font-mono text-[10px] text-amber-300 font-bold">
                    ${g.adverseWins}W/${g.adverseMatches}M as Underdog (${g.adverseWinRate}%)
                  </span>
                </div>
              `).join("")}
              ${clutchData.clutchScorers.slice(0, 2).map((c) => `
                <div class="flex items-center justify-between text-[11px] bg-slate-950/60 px-2 py-1 rounded-lg border border-emerald-500/20">
                  <span class="font-bold text-white flex items-center gap-1">
                    <span class="text-[10px]">🎯</span>
                    <span>${c.name}</span>
                  </span>
                  <span class="font-mono text-[10px] text-emerald-300 font-bold">
                    ${c.clutchGoals} Clutch Goals (≤1G margin)
                  </span>
                </div>
              `).join("")}
            </div>
          </div>

          <!-- Card E: Golden Duos vs. Cursed Pairings -->
          <div class="p-3.5 rounded-xl bg-slate-900/95 border border-indigo-500/35 space-y-2 shadow-sm">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>⚡</span>
                <span>Golden Duos vs. 💔 Cursed Pairs</span>
              </span>
              <span class="text-[9px] font-mono text-slate-400">Same-Team Chemistry</span>
            </div>
            <div class="space-y-1.5">
              ${chemKrypto.goldenDuos.slice(0, 2).map((d) => `
                <div class="flex items-center justify-between text-[11px] bg-emerald-950/30 px-2 py-1 rounded-lg border border-emerald-500/30">
                  <span class="font-bold text-emerald-200 truncate pr-1">⚡ ${d.p1} &amp; ${d.p2}</span>
                  <span class="font-mono text-[10px] text-emerald-300 font-bold whitespace-nowrap">
                    ${d.wins}W-${d.draws}D-${d.losses}L (${d.winRate}% • ${d.goalDiff > 0 ? '+' : ''}${d.goalDiff} GD)
                  </span>
                </div>
              `).join("")}
              ${chemKrypto.cursedDuos.slice(0, 2).map((d) => `
                <div class="flex items-center justify-between text-[11px] bg-rose-950/30 px-2 py-1 rounded-lg border border-rose-500/30">
                  <span class="font-bold text-rose-200 truncate pr-1">💔 ${d.p1} &amp; ${d.p2}</span>
                  <span class="font-mono text-[10px] text-rose-300 font-bold whitespace-nowrap">
                    ${d.wins}W-${d.draws}D-${d.losses}L (${d.winRate}% • ${d.goalDiff} GD)
                  </span>
                </div>
              `).join("")}
            </div>
          </div>

          <!-- Card F: Kryptonite Nemeses (Lopsided 1v1 Opponents) -->
          <div class="p-3.5 rounded-xl bg-slate-900/95 border border-fuchsia-500/35 space-y-2 shadow-sm">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-fuchsia-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>☠️</span>
                <span>Kryptonite 1v1 Nemeses</span>
              </span>
              <span class="text-[9px] font-mono text-slate-400">Opposing H2H Dominance</span>
            </div>
            <div class="space-y-1.5">
              ${chemKrypto.kryptoniteRivalries.slice(0, 4).map((k) => `
                <div class="flex items-center justify-between text-[11px] bg-slate-950/60 px-2 py-1 rounded-lg border border-slate-800/70">
                  <div class="truncate pr-1">
                    <span class="font-bold text-fuchsia-300">${k.dominant}</span>
                    <span class="text-[10px] text-slate-400 mx-1">owns</span>
                    <span class="font-semibold text-slate-200">${k.victim}</span>
                  </div>
                  <span class="font-mono text-[10px] text-fuchsia-300 font-bold whitespace-nowrap">
                    ${k.domWins}W-${k.draws}D-${k.vicWins}L (${k.goalDiff > 0 ? '+' : ''}${k.goalDiff} GD)
                  </span>
                </div>
              `).join("") || '<span class="text-xs text-slate-500">All H2H rivalries dead even</span>'}
            </div>
          </div>

        </div>

        <!-- 4. AI Pundit Broadcast Commentary (6 Narrative Insights) -->
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          
          <!-- Narrative 1: Moneyball & Value Over Expectation -->
          <div class="p-3.5 rounded-xl bg-slate-900/90 border border-cyan-500/30 space-y-1.5 shadow-sm hover:border-cyan-500/50 transition-colors">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[10px] font-black text-cyan-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>💎</span>
                <span>Moneyball Scout Report</span>
              </span>
            </div>
            <p class="text-xs leading-relaxed text-slate-200 font-medium">${insights.moneyballInsight || insights.derbyDynamicInsight}</p>
          </div>

          <!-- Narrative 2: Personal Head-to-Head Player Rivalries -->
          <div class="p-3.5 rounded-xl bg-slate-900/90 border border-rose-500/30 space-y-1.5 shadow-sm hover:border-rose-500/50 transition-colors">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[10px] font-black text-rose-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>⚔️</span>
                <span>Kryptonite &amp; H2H Rivalries</span>
              </span>
            </div>
            <p class="text-xs leading-relaxed text-slate-200 font-medium">${insights.rivalryInsight}</p>
          </div>

          <!-- Narrative 3: Proven Winning Partnerships vs Cursed Pairs -->
          <div class="p-3.5 rounded-xl bg-slate-900/90 border border-amber-500/30 space-y-1.5 shadow-sm hover:border-amber-500/50 transition-colors">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[10px] font-black text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>🏆</span>
                <span>Golden vs. Cursed Chemistries</span>
              </span>
            </div>
            <p class="text-xs leading-relaxed text-slate-200 font-medium">${insights.partnershipInsight}</p>
          </div>

          <!-- Narrative 4: Clutch Scorers & Giant Killers -->
          <div class="p-3.5 rounded-xl bg-slate-900/90 border border-emerald-500/30 space-y-1.5 shadow-sm hover:border-emerald-500/50 transition-colors">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[10px] font-black text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>🎯</span>
                <span>Clutch Scorers &amp; Giant Killers</span>
              </span>
            </div>
            <p class="text-xs leading-relaxed text-slate-200 font-medium">${insights.clutchScorerInsight}</p>
          </div>

          <!-- Narrative 5: Defensive Lockdown & Plus/Minus -->
          <div class="p-3.5 rounded-xl bg-slate-900/90 border border-teal-500/30 space-y-1.5 shadow-sm hover:border-teal-500/50 transition-colors">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[10px] font-black text-teal-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>🛡️</span>
                <span>Defensive Wall &amp; ± Impact</span>
              </span>
            </div>
            <p class="text-xs leading-relaxed text-slate-200 font-medium">${insights.defensiveInsight}</p>
          </div>

          <!-- Narrative 6: Jersey Identity Win Rate Paradox -->
          <div class="p-3.5 rounded-xl bg-slate-900/90 border border-indigo-500/30 space-y-1.5 shadow-sm hover:border-indigo-500/50 transition-colors">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[10px] font-black text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
                <span>👕</span>
                <span>Jersey Identity Win Rate Paradox</span>
              </span>
            </div>
            <p class="text-xs leading-relaxed text-slate-200 font-medium">${insights.jerseyParadoxInsight}</p>
          </div>

        </div>

        <!-- 5. Traditional Podiums (4-Column Responsive Grid) -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          
          <!-- Top 3 Goal Scorers -->
          <div class="p-3 rounded-xl bg-slate-900/90 border border-blue-500/30 space-y-2">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-blue-400 uppercase tracking-wider flex items-center gap-1">
                <span>⚽</span>
                <span>Golden Boot</span>
              </span>
            </div>
            <div class="space-y-1.5">
              ${topScorers.map((p, idx) => `
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-bold text-slate-200">#${idx + 1} ${p.name}</span>
                  <span class="font-mono text-blue-300 font-bold">${p.goals} Goals</span>
                </div>
              `).join("") || '<span class="text-slate-500">No data</span>'}
            </div>
          </div>

          <!-- Top 3 Consistent Winners (Bayesian Average) -->
          <div class="p-3 rounded-xl bg-slate-900/90 border border-emerald-500/30 space-y-2">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-emerald-400 uppercase tracking-wider flex items-center gap-1">
                <span>👑</span>
                <span>Top Winners (Bayes)</span>
              </span>
            </div>
            <div class="space-y-1.5">
              ${topWinners.map((p, idx) => `
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-bold text-slate-200">#${idx + 1} ${p.name}</span>
                  <span class="font-mono text-emerald-300 font-bold">${p.wins}W / ${p.matches}M <span class="text-[10px] text-slate-400 font-normal">(${Math.round(p.bayesianScore * 100)}%)</span></span>
                </div>
              `).join("") || '<span class="text-slate-500">No data</span>'}
            </div>
          </div>

          <!-- Top 3 Consistent Losers -->
          <div class="p-3 rounded-xl bg-slate-900/90 border border-red-500/30 space-y-2">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-red-400 uppercase tracking-wider flex items-center gap-1">
                <span>🔥</span>
                <span>Redemption Seekers</span>
              </span>
            </div>
            <div class="space-y-1.5">
              ${topLosers.map((p, idx) => `
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-bold text-slate-200">#${idx + 1} ${p.name}</span>
                  <span class="font-mono text-red-300 font-bold">${p.losses}L <span class="text-[10px] text-slate-500">(${p.draws}D-${p.wins}W)</span></span>
                </div>
              `).join("") || '<span class="text-slate-500">No data</span>'}
            </div>
          </div>

          <!-- Top Chemistries -->
          <div class="p-3 rounded-xl bg-slate-900/90 border border-amber-500/30 space-y-2">
            <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
              <span class="text-[11px] font-black text-amber-400 uppercase tracking-wider flex items-center gap-1">
                <span>🤝</span>
                <span>Most Joint Wins</span>
              </span>
            </div>
            <div class="space-y-1.5">
              ${topChemistries.slice(0, 3).map((duo, idx) => `
                <div class="flex items-center justify-between text-[11px]">
                  <span class="font-bold text-slate-200 truncate pr-1">#${idx + 1} ${duo.p1} &amp; ${duo.p2}</span>
                  <span class="font-mono text-amber-300 font-bold whitespace-nowrap">${duo.wins}W</span>
                </div>
              `).join("") || '<span class="text-slate-500">No data</span>'}
            </div>
          </div>

        </div>

        <!-- 4. Dual-Window Jersey Fatigue & Rotation Tracker (Short: 2, Long: 4) -->
        <div class="p-3.5 rounded-xl bg-slate-900/90 border border-cyan-500/30 space-y-2.5">
          <div class="flex items-center justify-between border-b border-slate-800 pb-2">
            <span class="text-xs font-black text-cyan-400 uppercase tracking-wider flex items-center gap-1.5">
              <span>🎽</span>
              <span>Jersey Rotation &amp; Fatigue Tracker</span>
            </span>
            <span class="text-[10px] text-slate-400 font-mono">Rule: Last 4 Matches • Selected / Active Matchday Players</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs text-slate-300">
              <thead>
                <tr class="border-b border-slate-800 text-[10px] font-black uppercase text-slate-400 tracking-wider">
                  <th class="py-1.5 px-2">Player</th>
                  <th class="py-1.5 px-2">Consecutive Streak</th>
                  <th class="py-1.5 px-2">Last 4M Exposure</th>
                  <th class="py-1.5 px-2">Priority / Recommendation</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/60 font-mono text-[11px]">
                ${(() => {
                  const activeOrSelectedPlayers = (state.activeTeamA?.length > 0 || state.activeTeamB?.length > 0)
                    ? [...(state.activeTeamA || []), ...(state.activeTeamB || [])]
                    : db.getAll().filter(p => state.selectedPlayerIds.has(p.id));
                  const activeNames = new Set(activeOrSelectedPlayers.map(p => (p.name || "").trim().toLowerCase()));
                  const filteredToppers = activeNames.size > 0
                    ? jerseyRotationStats.toppers.filter(p => activeNames.has((p.name || "").trim().toLowerCase()))
                    : jerseyRotationStats.toppers;

                  if (filteredToppers.length === 0) {
                    return `
                      <tr>
                        <td colspan="4" class="py-3 text-center text-xs text-slate-400">
                          🟢 No selected or active players have match history in the 4-game window.
                        </td>
                      </tr>
                    `;
                  }

                  return filteredToppers.map(p => `
                    <tr class="hover:bg-slate-800/40">
                      <td class="py-1.5 px-2 font-sans font-bold text-white">${p.name}</td>
                      <td class="py-1.5 px-2">
                        <span class="${
                          p.priority === 1
                            ? 'text-rose-400 font-black'
                            : p.priority === 2
                            ? (p.currentStreakTeam === 'A' ? 'text-amber-400 font-bold' : 'text-indigo-400 font-bold')
                            : 'text-slate-400'
                        }">
                          ${p.currentStreakCount > 0 ? `${p.currentStreakCount}x in ${p.currentStreakTeam === 'A' ? 'Voyagers' : 'Boots & Beers'}` : 'None'}
                        </span>
                      </td>
                      <td class="py-1.5 px-2 text-slate-300">
                        ${p.windowCountA} Voyagers / ${p.windowCountB} Boots &amp; Beers
                      </td>
                      <td class="py-1.5 px-2 font-sans">
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${
                          p.priority === 1
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            : p.priority === 2
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-slate-800/60 text-slate-400 border border-slate-700/40'
                        }">
                          ${p.recommendation}
                        </span>
                      </td>
                    </tr>
                  `).join("");
                })()}
              </tbody>
            </table>
          </div>
        </div>

        <!-- 5. Provider Model Attribution & Match Count -->
        <div class="flex items-center justify-between text-[10px] text-slate-500 font-mono px-1">
          <span>📊 Season 2026: ${derbyTrends.totalMatches} Matches Played • ${derbyTrends.totalGoals} Total Goals (${derbyTrends.avgGoalsPerMatch} G/M)</span>
          <span>⚡ Analyzed with ${state.aiConfig.provider === 'gemini' ? `Google Gemini (${state.aiConfig.geminiModel || 'gemini-flash-latest'})` : `Local Ollama (${state.aiConfig.model})`}</span>
        </div>
      `;
      contentEl.classList.remove("hidden");
    }
  } catch (err) {
    if (contentEl) {
      const isGemini = state.aiConfig.provider === "gemini";
      const modelName = isGemini ? (state.aiConfig.geminiModel || "gemini-flash-latest") : state.aiConfig.model;
      contentEl.innerHTML = `
        <div class="p-4 rounded-xl bg-red-950/60 border border-red-500/50 text-red-300 space-y-2">
          <p class="font-bold">Could not generate AI insights:</p>
          <p class="text-xs font-mono">${err.message}</p>
          <p class="text-[11px] text-slate-400">
            ${isGemini 
              ? `Check your internet connection and verify that your Gemini API key in ⚙️ AI Settings is valid and has not exceeded quota.`
              : `Make sure local Ollama is running (\`ollama serve\`) and '${modelName}' is installed.`}
          </p>
        </div>
      `;
      contentEl.classList.remove("hidden");
    }
  } finally {
    if (loadingEl) loadingEl.classList.add("hidden");
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

// ============================================================
// AI Coach (Local LLM - qwen2.5-coder:1.5b via Ollama)
// ============================================================
function setupAiEvents() {
  // Check connection on load
  checkAiConnection(false);

  // Pure AI Squad Selection button (LLM-Direct)
  document.getElementById("btn-pure-ai-teams")?.addEventListener("click", handleBuildPureAiTeams);

  // Build with AI Coach button (Constraint-first)
  document.getElementById("btn-build-ai-teams")?.addEventListener("click", handleBuildAiTeams);

  // Review & Refine Draft with AI button (Draft-first)
  document.getElementById("btn-refine-ai-draft")?.addEventListener("click", handleRefineDraftWithAi);

  // Clear prompt button
  const promptInput = document.getElementById("ai-coach-prompt-input");
  const clearBtn = document.getElementById("btn-clear-ai-prompt");
  if (promptInput && clearBtn) {
    promptInput.addEventListener("input", () => {
      clearBtn.classList.toggle("hidden", !promptInput.value);
    });
    clearBtn.addEventListener("click", () => {
      promptInput.value = "";
      clearBtn.classList.add("hidden");
      promptInput.focus();
    });
  }

  // Quick suggestion chips
  document.querySelectorAll("[data-ai-prompt-chip]").forEach(chip => {
    chip.addEventListener("click", () => {
      if (promptInput) {
        promptInput.value = chip.dataset.aiPromptChip;
        clearBtn?.classList.remove("hidden");
        promptInput.focus();
      }
    });
  });

  // Open / Close Settings Modal
  document.getElementById("btn-open-ai-settings")?.addEventListener("click", openAiSettingsModal);
  document.getElementById("btn-close-ai-settings")?.addEventListener("click", closeAiSettingsModal);

  // Provider Tab Buttons
  const setModalProvider = (provider) => {
    const btnOllama = document.getElementById("btn-provider-ollama");
    const btnGemini = document.getElementById("btn-provider-gemini");
    const secOllama = document.getElementById("ai-section-ollama");
    const secGemini = document.getElementById("ai-section-gemini");
    const resultBox = document.getElementById("ai-test-connection-result");
    if (resultBox) resultBox.classList.add("hidden");

    if (provider === "gemini") {
      btnGemini?.classList.replace("bg-transparent", "bg-indigo-600");
      btnGemini?.classList.replace("text-slate-400", "text-white");
      btnOllama?.classList.replace("bg-indigo-600", "bg-transparent");
      btnOllama?.classList.replace("text-white", "text-slate-400");
      secGemini?.classList.remove("hidden");
      secOllama?.classList.add("hidden");
    } else {
      btnOllama?.classList.replace("bg-transparent", "bg-indigo-600");
      btnOllama?.classList.replace("text-slate-400", "text-white");
      btnGemini?.classList.replace("bg-indigo-600", "bg-transparent");
      btnGemini?.classList.replace("text-white", "text-slate-400");
      secOllama?.classList.remove("hidden");
      secGemini?.classList.add("hidden");
    }
  };

  document.getElementById("btn-provider-ollama")?.addEventListener("click", () => setModalProvider("ollama"));
  document.getElementById("btn-provider-gemini")?.addEventListener("click", () => setModalProvider("gemini"));

  // Key Visibility Toggle
  document.getElementById("btn-toggle-gemini-key")?.addEventListener("click", () => {
    const input = document.getElementById("ai-settings-gemini-key");
    if (input) {
      input.type = input.type === "password" ? "text" : "password";
    }
  });

  const populateGeminiModelDropdown = (models = [], preferredValue = null) => {
    const select = document.getElementById("ai-settings-gemini-model");
    if (!select) return;
    const currentVal = preferredValue || select.value || state.aiConfig.geminiModel || "auto";
    const baseOptions = [
      { id: "auto", label: "Auto — Latest & Most Capable Gemini (Recommended)" },
      { id: "gemini-pro-latest", label: "gemini-pro-latest (Always Latest Pro)" },
      { id: "gemini-flash-latest", label: "gemini-flash-latest (Always Latest Flash)" },
      { id: "gemini-flash-lite-latest", label: "gemini-flash-lite-latest (Always Latest Flash-Lite)" }
    ];
    const seen = new Set(baseOptions.map(o => o.id));
    const liveOptions = (models || [])
      .filter(m => m && m.id && !seen.has(m.id))
      .slice(0, 12)
      .map(m => ({ id: m.id, label: `${m.id} (${m.displayName || "Live"})` }));
    const allOptions = [...baseOptions, ...liveOptions];
    select.innerHTML = allOptions
      .map(o => `<option value="${o.id}">${o.label}</option>`)
      .join("");
    select.value = allOptions.some(o => o.id === currentVal) ? currentVal : "auto";
  };

  document.getElementById("btn-fetch-gemini-models")?.addEventListener("click", async () => {
    const key = document.getElementById("ai-settings-gemini-key")?.value?.trim() || "";
    const resultBox = document.getElementById("ai-test-connection-result");
    if (resultBox) {
      resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-slate-900 border border-slate-700 text-slate-300";
      resultBox.textContent = "Fetching live Gemini models for your API key...";
      resultBox.classList.remove("hidden");
    }
    const models = await listGeminiModels(key, true);
    if (models.length > 0) {
      populateGeminiModelDropdown(models);
      if (resultBox) {
        resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-emerald-950/60 border border-emerald-500/50 text-emerald-300";
        resultBox.innerHTML = `✅ Discovered ${models.length} live Gemini models. Top recommended: <strong>${models[0].id}</strong>.`;
      }
    } else if (resultBox) {
      resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-amber-950/60 border border-amber-500/50 text-amber-300";
      resultBox.textContent = "⚠️ Could not fetch live models. Check your Gemini API key and internet connection.";
    }
  });

  // Test Connection in Modal
  document.getElementById("btn-test-ai-connection")?.addEventListener("click", async () => {
    const testBtn = document.getElementById("btn-test-ai-connection");
    const secGemini = document.getElementById("ai-section-gemini");
    const isGemini = secGemini && !secGemini.classList.contains("hidden");
    const resultBox = document.getElementById("ai-test-connection-result");

    if (testBtn) testBtn.disabled = true;
    if (resultBox) {
      resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-slate-900 border border-slate-700 text-slate-300";
      resultBox.textContent = isGemini ? "⏳ Connecting to Google Gemini API..." : "⏳ Connecting to Ollama...";
      resultBox.classList.remove("hidden");
    }

    try {
      if (isGemini) {
        const key = document.getElementById("ai-settings-gemini-key")?.value?.trim() || "";
        const model = document.getElementById("ai-settings-gemini-model")?.value || "auto";
        const testRes = await testGeminiConnection(key, model);
        if (testRes.ok && Array.isArray(testRes.availableModels) && testRes.availableModels.length > 0) {
          populateGeminiModelDropdown(testRes.availableModels, model);
        }
        if (resultBox) {
          if (testRes.ok) {
            resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-emerald-950/60 border border-emerald-500/50 text-emerald-300";
            resultBox.innerHTML = `✅ Connected to Google Gemini (<strong>${testRes.model}</strong>)!<br>Ready for Pure AI Squad Selection, AI Coach &amp; League Insights.`;
          } else {
            resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-red-950/60 border border-red-500/50 text-red-300";
            resultBox.innerHTML = `❌ Connection failed: ${testRes.error}`;
          }
        }
      } else {
        const endpoint = document.getElementById("ai-settings-endpoint")?.value?.trim() || "";
        const model = document.getElementById("ai-settings-model")?.value?.trim() || "";
        const testRes = await testOllamaConnection(endpoint, model);
        if (resultBox) {
          if (testRes.ok) {
            resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-emerald-950/60 border border-emerald-500/50 text-emerald-300";
            resultBox.innerHTML = `✅ Connected to Ollama!<br>Available models: ${testRes.models.join(", ") || "None"}<br>${testRes.hasTargetModel ? "🎯 Target model '" + model + "' is ready!" : "⚠️ Note: Target model '" + model + "' not found in list."}`;
          } else {
            resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-red-950/60 border border-red-500/50 text-red-300";
            resultBox.innerHTML = `❌ Connection failed: ${testRes.error}`;
          }
        }
      }
    } catch (err) {
      if (resultBox) {
        resultBox.className = "p-2.5 rounded-xl text-[11px] font-mono bg-red-950/60 border border-red-500/50 text-red-300";
        resultBox.textContent = `❌ Unexpected error: ${err?.message || err}`;
      }
    } finally {
      if (testBtn) testBtn.disabled = false;
    }
  });

  // Save AI Settings
  document.getElementById("btn-save-ai-settings")?.addEventListener("click", () => {
    const secGemini = document.getElementById("ai-section-gemini");
    const isGemini = secGemini && !secGemini.classList.contains("hidden");

    state.aiConfig.provider = isGemini ? "gemini" : "ollama";
    state.aiConfig.endpoint = document.getElementById("ai-settings-endpoint")?.value?.trim() || "http://localhost:11434";
    state.aiConfig.model = document.getElementById("ai-settings-model")?.value?.trim() || "qwen2.5-coder:1.5b";
    state.aiConfig.geminiApiKey = document.getElementById("ai-settings-gemini-key")?.value?.trim() || "";
    state.aiConfig.geminiModel = document.getElementById("ai-settings-gemini-model")?.value || "auto";

    saveAiConfig(state.aiConfig);
    closeAiSettingsModal();
    checkAiConnection(true);
    showToast(`⚙️ AI Provider set to ${isGemini ? 'Google Gemini' : 'Local Ollama'}!`, "success");
  });

  // Dismiss AI Briefing Card
  document.getElementById("btn-dismiss-ai-briefing")?.addEventListener("click", () => {
    document.getElementById("ai-coach-briefing-card")?.classList.add("hidden");
  });
}

async function checkAiConnection(notifyIfOnline = false) {
  const badge = document.getElementById("ai-status-badge");
  const dot = document.getElementById("ai-status-dot");
  const text = document.getElementById("ai-status-text");

  if (!badge) return;

  const isGemini = state.aiConfig.provider === "gemini";
  const result = await testAiConnection(state.aiConfig);

  if (result.ok) {
    if (dot) dot.className = "w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse";
    if (text) text.textContent = isGemini ? `Gemini ${state.aiConfig.geminiModel} (Online)` : `${state.aiConfig.model} (Online)`;
    badge.className = "px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-950/60 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5 cursor-pointer";
    badge.onclick = () => openAiSettingsModal();
    if (notifyIfOnline) showToast(`🟢 Connected to ${isGemini ? 'Google Gemini' : 'Ollama'}`, "success");
  } else {
    if (dot) dot.className = "w-1.5 h-1.5 rounded-full bg-slate-500";
    if (text) text.textContent = isGemini ? "Gemini Offline (Click ⚙️)" : "Ollama Offline (Click ⚙️)";
    badge.className = "px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400 border border-slate-700 flex items-center gap-1.5 cursor-pointer";
    badge.onclick = () => openAiSettingsModal();
  }
}

async function handleBuildPureAiTeams() {
  const promptInput = document.getElementById("ai-coach-prompt-input");
  const prompt = promptInput?.value?.trim() || "";

  const requiredCount = state.targetTeamSize * 2;
  const selected = db.getAll().filter(p => state.selectedPlayerIds.has(p.id));

  if (selected.length !== requiredCount) {
    showToast(`⚠️ Please select exactly ${requiredCount} players (currently ${selected.length} selected).`, "warning");
    return;
  }

  const btn = document.getElementById("btn-pure-ai-teams");
  const btnIcon = document.getElementById("pure-ai-btn-icon");
  const btnText = document.getElementById("pure-ai-btn-text");

  state.isAiLoading = true;
  if (btn) btn.disabled = true;
  if (btnIcon) btnIcon.textContent = "⏳";
  if (btnText) btnText.textContent = "Pure AI Matchmaking...";

  const activeModelName = state.aiConfig.provider === "gemini" ? (state.aiConfig.geminiModel || "gemini-1.5-flash") : state.aiConfig.model;
  showToast(`🤖 Direct AI Squad Matchmaker analyzing with ${activeModelName}...`, "info");

  try {
    const dossier = buildActiveSquadAiDossier(selected, state.leagueMatches, state.matchdaySettings, state.sectorWeights, {
      gkMode: state.gkMode,
      formationStrategy: state.formationStrategy,
      balanceMode: state.balanceMode
    });
    const baseContext = {
      teamAName: state.teamAName,
      teamBName: state.teamBName,
      targetTeamSize: state.targetTeamSize,
      gkMode: state.gkMode,
      formationStrategy: state.formationStrategy,
      balanceMode: state.balanceMode,
      sectorWeights: state.sectorWeights,
      matchdaySettings: state.matchdaySettings,
      dossierText: dossier.formattedPromptText
    };

    // Smart Matcher: maps LLM returned names or IDs to unique players in selected
    const findSelectedPlayer = (nameOrId, pool) => {
      if (!nameOrId) return null;
      const clean = nameOrId.toString().toLowerCase().replace(/\s*\([^)]*\)/g, "").trim();
      let match = pool.find(p => p.id.toLowerCase() === clean || p.name.toLowerCase().trim() === clean);
      if (match) return match;
      match = pool.find(p => p.name.toLowerCase().includes(clean) || clean.includes(p.name.toLowerCase()));
      if (match) return match;
      const first = clean.split(" ")[0];
      return pool.find(p => p.name.toLowerCase().split(" ")[0] === first) || null;
    };

    const resolveTeamsFromAi = (result) => {
      let remainingPool = [...selected];
      const tA = [];
      const tB = [];
      (result.teamANames || []).forEach(nameOrId => {
        if (tA.length < state.targetTeamSize) {
          const found = findSelectedPlayer(nameOrId, remainingPool);
          if (found) {
            tA.push(found);
            remainingPool = remainingPool.filter(p => p.id !== found.id);
          }
        }
      });
      (result.teamBNames || []).forEach(nameOrId => {
        if (tB.length < state.targetTeamSize) {
          const found = findSelectedPlayer(nameOrId, remainingPool);
          if (found) {
            tB.push(found);
            remainingPool = remainingPool.filter(p => p.id !== found.id);
          }
        }
      });
      remainingPool.forEach(player => {
        if (tA.length < state.targetTeamSize) tA.push(player);
        else if (tB.length < state.targetTeamSize) tB.push(player);
      });
      return { teamA: tA, teamB: tB };
    };

    const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
    const formations = getFormationsForSize(sizeKey);
    const availableFormKeys = Object.keys(formations);
    const isDynamicFormation = state.formationStrategy === "dynamic";
    const fixedFormationKey = isDynamicFormation ? null : state.formationStrategy;

    const evaluateCandidate = (result) => {
      const { teamA, teamB } = resolveTeamsFromAi(result);
      const formAKey = fixedFormationKey && formations[fixedFormationKey]
        ? fixedFormationKey
        : (result.formationA && formations[result.formationA] ? result.formationA : (formations[state.formationTeamA] ? state.formationTeamA : availableFormKeys[0]));
      const formBKey = fixedFormationKey && formations[fixedFormationKey]
        ? fixedFormationKey
        : (result.formationB && formations[result.formationB] ? result.formationB : (formations[state.formationTeamB] ? state.formationTeamB : availableFormKeys[0]));

      const audit = scoreTeamBalance(teamA, teamB, {
        mode: state.balanceMode,
        gkMode: state.gkMode,
        matchdaySettingsMap: state.matchdaySettings,
        sectorWeights: state.sectorWeights,
        formationA: formAKey,
        formationB: formBKey,
        autoFormation: false
      });

      const gkOnlyA = teamA.filter(p => state.matchdaySettings[p.id]?.gkRole === "gk_only").length;
      const gkOnlyB = teamB.filter(p => state.matchdaySettings[p.id]?.gkRole === "gk_only").length;
      const hasWillingPool = (dossier.gkSummary.gkOnlyNames.length + dossier.gkSummary.willingGkNames.length) >= 2;
      const gkViolation = (gkOnlyA >= 2 || gkOnlyB >= 2) || (hasWillingPool && (audit.statsA.hasNoEligibleGk || audit.statsB.hasNoEligibleGk));
      const sectorImbalance = audit.deltas.attack > 2.5 || audit.deltas.midfield > 2.5 || audit.deltas.defense > 2.5 || audit.fairnessScore < 88;

      return { result, teamA, teamB, formAKey, formBKey, audit, gkViolation, sectorImbalance };
    };

    // Pass 1: Single Fast AI Proposal (~3-6s)
    if (btnText) btnText.textContent = "AI Drafting Squad...";
    const draft1Result = await queryAiPureTeamSplit(prompt, selected, baseContext, state.aiConfig);
    let bestCandidate = evaluateCandidate(draft1Result);
    let wasAutoRefined = false;
    const polishSwaps = [];

    // Option A: 1ms Deterministic Local Polish (no slow 2nd LLM round-trip!)
    // Preserves ~87.5% (14/16) of AI's exact picks while snapping ATT/MID/DEF parity & GK rules into place
    if (bestCandidate.gkViolation || bestCandidate.sectorImbalance) {
      if (btnText) btnText.textContent = "Polishing Balance...";
      let polishedTeamA = [...bestCandidate.teamA];
      let polishedTeamB = [...bestCandidate.teamB];
      let polishedAudit = bestCandidate.audit;
      let bestSwapInfo = null;

      for (let i = 0; i < bestCandidate.teamA.length; i++) {
        for (let j = 0; j < bestCandidate.teamB.length; j++) {
          const candA = [...bestCandidate.teamA];
          const candB = [...bestCandidate.teamB];
          const pA = candA[i];
          const pB = candB[j];
          candA[i] = pB;
          candB[j] = pA;

          const candAudit = scoreTeamBalance(candA, candB, {
            mode: state.balanceMode,
            gkMode: state.gkMode,
            matchdaySettingsMap: state.matchdaySettings,
            sectorWeights: state.sectorWeights,
            formationA: bestCandidate.formAKey,
            formationB: bestCandidate.formBKey,
            autoFormation: false
          });

          if (candAudit.penalty < polishedAudit.penalty) {
            polishedAudit = candAudit;
            polishedTeamA = candA;
            polishedTeamB = candB;
            bestSwapInfo = {
              playerA: pA.name,
              playerB: pB.name,
              rationale: `1ms local parity polish: Fairness ${bestCandidate.audit.fairnessScore} → ${candAudit.fairnessScore} (Δ ATT ${candAudit.deltas.attack.toFixed(1)}, MID ${candAudit.deltas.midfield.toFixed(1)}, DEF ${candAudit.deltas.defense.toFixed(1)})`
            };
          }
        }
      }

      if (bestSwapInfo) {
        bestCandidate = {
          ...bestCandidate,
          teamA: polishedTeamA,
          teamB: polishedTeamB,
          audit: polishedAudit
        };
        wasAutoRefined = true;
        polishSwaps.push(bestSwapInfo);
      }
    }

    const { result: finalAiResult, teamA, teamB, formAKey, formBKey, audit: finalAudit } = bestCandidate;

    // Update active rosters & formations
    state.activeTeamA = teamA;
    state.activeTeamB = teamB;
    state.formationTeamA = formAKey;
    state.formationTeamB = formBKey;

    const selectA = document.getElementById("formation-select-team-a");
    const selectB = document.getElementById("formation-select-team-b");
    if (selectA) selectA.value = formAKey;
    if (selectB) selectB.value = formBKey;

    state.assignedSlotsA = assignPlayersToFormation(state.activeTeamA, formations[formAKey], {}, state.matchdaySettings);
    state.assignedSlotsB = assignPlayersToFormation(state.activeTeamB, formations[formBKey], {}, state.matchdaySettings);
    syncMatchdayPositions();

    // Briefing, Structured Insights & Verified Audit Summary
    state.aiCoachBriefing = finalAiResult.coachBriefing || finalAiResult.tacticalRationale;
    state.aiInsightsApplied = finalAiResult.insightsApplied || null;
    state.aiAuditSummary = {
      wasAutoRefined,
      fairnessScore: finalAudit.fairnessScore,
      deltas: finalAudit.deltas
    };
    state.aiRefineSwaps = polishSwaps;

    // Render Pitch, Comparison, Banner & Briefing
    renderPitch();
    renderTeamComparison();
    renderSynergyBanner();
    renderAiCoachBriefing();

    // Scroll to results section smoothly
    document.getElementById("match-results-section")?.classList.remove("hidden");
    document.getElementById("match-results-section")?.scrollIntoView({ behavior: "smooth" });
    showToast(
      wasAutoRefined
        ? `🤖 Pure AI + 1ms balance polish ready (Fairness ${finalAudit.fairnessScore}/100)!`
        : `🤖 Pure AI Squad Selection verified (Fairness ${finalAudit.fairnessScore}/100)!`,
      "success"
    );
  } catch (err) {
    const errMsg = err?.message || "LLM request failed or timed out.";
    showToast(`Pure AI Error: ${errMsg}`, "error");
    console.error("Pure AI Error:", err);
    // Persistent visible error in briefing card so Pure AI never exits silently
    state.aiCoachBriefing = `⚠️ Pure AI could not complete: ${errMsg}. You can retry or click Build Balanced Teams for instant local balancing.`;
    state.aiInsightsApplied = null;
    state.aiAuditSummary = null;
    state.aiRefineSwaps = [];
    renderAiCoachBriefing();
    document.getElementById("match-results-section")?.classList.remove("hidden");
  } finally {
    state.isAiLoading = false;
    if (btn) btn.disabled = false;
    if (btnIcon) btnIcon.textContent = "🤖";
    if (btnText) btnText.textContent = "Pure AI Squad Selection";
  }
}

async function handleBuildAiTeams() {
  const promptInput = document.getElementById("ai-coach-prompt-input");
  const prompt = promptInput?.value?.trim() || "";

  const requiredCount = state.targetTeamSize * 2;
  const selected = db.getAll().filter(p => state.selectedPlayerIds.has(p.id));

  if (selected.length !== requiredCount) {
    showToast(`⚠️ Please select exactly ${requiredCount} players (currently ${selected.length} selected).`, "warning");
    return;
  }

  if (!prompt) {
    showToast("ℹ️ Please enter instructions for the AI Coach (or click a quick prompt chip)!", "info");
    promptInput?.focus();
    return;
  }

  const btn = document.getElementById("btn-build-ai-teams");
  const btnIcon = document.getElementById("ai-btn-icon");
  const btnText = document.getElementById("ai-btn-text");

  state.isAiLoading = true;
  if (btn) btn.disabled = true;
  if (btnIcon) btnIcon.textContent = "⏳";
  if (btnText) btnText.textContent = "AI Coach Analyzing...";

  const activeModelName = state.aiConfig.provider === "gemini" ? (state.aiConfig.geminiModel || "gemini-flash-latest") : state.aiConfig.model;
  showToast(`🤖 Consulting AI Coach (${activeModelName})...`, "info");

  try {
    const activeLeagueSummary = formatLeagueSummaryForAi(state.leagueMatches, selected);
    const aiResult = await queryAiCoach(prompt, selected, {
      teamAName: state.teamAName,
      teamBName: state.teamBName,
      targetTeamSize: state.targetTeamSize,
      sectorWeights: state.sectorWeights,
      matchdaySettings: state.matchdaySettings,
      leagueSummary: activeLeagueSummary
    }, state.aiConfig);

    state.aiCoachBriefing = aiResult.coachBriefing;
    state.aiConstraints = aiResult.constraints;

    // Run balancer with AI constraints and formation strategy
    const isDynamic = state.formationStrategy === "dynamic";
    const fixedFormation = isDynamic ? null : state.formationStrategy;

    const solutions = buildBalancedTeams(selected, {
      mode: state.balanceMode,
      gkMode: state.gkMode,
      matchdaySettingsMap: state.matchdaySettings,
      sectorWeights: state.sectorWeights,
      constraints: aiResult.constraints,
      autoFormation: isDynamic,
      formationA: fixedFormation,
      formationB: fixedFormation,
      topK: 3
    });

    if (!solutions || solutions.length === 0) {
      showToast("Could not generate balanced teams with constraints. Please try relaxing your prompt.", "warning");
      return;
    }

    state.generatedSolutions = solutions;
    state.currentSolutionIndex = 0;
    applySolution(solutions[0]);

    state.aiRefineSwaps = []; // Clear refine swaps if any
    renderAiCoachBriefing();

    // Scroll to pitch section smoothly
    document.getElementById("match-results-section")?.classList.remove("hidden");
    document.getElementById("match-results-section")?.scrollIntoView({ behavior: "smooth" });
    showToast("🎉 AI Coach generated and balanced your matchday lineup!", "success");
  } catch (err) {
    showToast(`AI Coach Error: ${err.message}`, "error");
    console.error("AI Coach Error:", err);
  } finally {
    state.isAiLoading = false;
    if (btn) btn.disabled = false;
    if (btnIcon) btnIcon.textContent = "🧠";
    if (btnText) btnText.textContent = "Build with AI Rules";
  }
}

async function handleRefineDraftWithAi() {
  const promptInput = document.getElementById("ai-coach-prompt-input");
  const prompt = promptInput?.value?.trim() || "";

  const requiredCount = state.targetTeamSize * 2;
  const selected = db.getAll().filter(p => state.selectedPlayerIds.has(p.id));

  if (selected.length !== requiredCount) {
    showToast(`⚠️ Please select exactly ${requiredCount} players (currently ${selected.length} selected).`, "warning");
    return;
  }

  if (!prompt) {
    showToast("ℹ️ Please enter tactical instructions for refining the draft!", "info");
    promptInput?.focus();
    return;
  }

  // Step 1: Ensure we have a balanced first draft baseline
  if (!state.activeTeamA || state.activeTeamA.length === 0 || !state.activeTeamB || state.activeTeamB.length === 0) {
    const isDynamic = state.formationStrategy === "dynamic";
    const fixedFormation = isDynamic ? null : state.formationStrategy;

    const initialSolutions = buildBalancedTeams(selected, {
      mode: state.balanceMode,
      gkMode: state.gkMode,
      matchdaySettingsMap: state.matchdaySettings,
      sectorWeights: state.sectorWeights,
      autoFormation: isDynamic,
      formationA: fixedFormation,
      formationB: fixedFormation,
      topK: 1
    });
    if (!initialSolutions || initialSolutions.length === 0) {
      showToast("Could not generate initial mathematical draft.", "error");
      return;
    }
    state.generatedSolutions = initialSolutions;
    state.currentSolutionIndex = 0;
    applySolution(initialSolutions[0]);
  }

  const btn = document.getElementById("btn-refine-ai-draft");
  const btnIcon = document.getElementById("ai-refine-btn-icon");
  const btnText = document.getElementById("ai-refine-btn-text");

  state.isAiLoading = true;
  if (btn) btn.disabled = true;
  if (btnIcon) btnIcon.textContent = "⏳";
  if (btnText) btnText.textContent = "AI Reviewing Draft...";

  const activeModelName = state.aiConfig.provider === "gemini" ? (state.aiConfig.geminiModel || "gemini-flash-latest") : state.aiConfig.model;
  showToast(`🔍 AI Coach reviewing mathematical draft (${activeModelName})...`, "info");

  try {
    const statsA = calculateTeamStats(state.activeTeamA, state.matchdaySettings, state.sectorWeights, true);
    const statsB = calculateTeamStats(state.activeTeamB, state.matchdaySettings, state.sectorWeights, true);

    const activeSquad = [...state.activeTeamA, ...state.activeTeamB];
    const activeLeagueSummary = formatLeagueSummaryForAi(state.leagueMatches, activeSquad);

    const aiResult = await refineDraftWithAi(prompt, state.activeTeamA, state.activeTeamB, {
      teamAName: state.teamAName,
      teamBName: state.teamBName,
      statsA,
      statsB,
      sectorWeights: state.sectorWeights,
      matchdaySettings: state.matchdaySettings,
      leagueSummary: activeLeagueSummary
    }, state.aiConfig);

    const appliedSwaps = [];

    // Step 2: Apply valid tactical swaps proposed by AI with smart name matching
    const matchIndex = (team, nameStr) => {
      if (!nameStr) return -1;
      const clean = nameStr.toLowerCase().replace(/\s*\([^)]*\)/g, "").trim();
      let idx = team.findIndex(p => p.name.toLowerCase().trim() === clean);
      if (idx !== -1) return idx;
      idx = team.findIndex(p => p.name.toLowerCase().includes(clean) || clean.includes(p.name.toLowerCase()));
      if (idx !== -1) return idx;
      const first = clean.split(" ")[0];
      return team.findIndex(p => p.name.toLowerCase().split(" ")[0] === first);
    };

    (aiResult.swaps || []).forEach(swap => {
      let idxA = matchIndex(state.activeTeamA, swap.playerFromTeamA);
      let idxB = matchIndex(state.activeTeamB, swap.playerFromTeamB);

      // Check if LLM flipped Team A and Team B keys
      if (idxA === -1 || idxB === -1) {
        const revA = matchIndex(state.activeTeamA, swap.playerFromTeamB);
        const revB = matchIndex(state.activeTeamB, swap.playerFromTeamA);
        if (revA !== -1 && revB !== -1) {
          idxA = revA;
          idxB = revB;
        }
      }

      if (idxA !== -1 && idxB !== -1) {
        const playerA = state.activeTeamA[idxA];
        const playerB = state.activeTeamB[idxB];

        // Swap players
        state.activeTeamA[idxA] = playerB;
        state.activeTeamB[idxB] = playerA;

        appliedSwaps.push({
          playerA: playerA.name,
          playerB: playerB.name,
          rationale: swap.rationale || "Tactical balance adjustment"
        });
      }
    });

    // Step 3: Reassign formations and recalculate on-pitch positions
    const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
    const formations = getFormationsForSize(sizeKey);
    const formA = formations[state.formationTeamA] || formations[Object.keys(formations)[0]];
    const formB = formations[state.formationTeamB] || formations[Object.keys(formations)[0]];

    state.assignedSlotsA = assignPlayersToFormation(state.activeTeamA, formA, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
    state.assignedSlotsB = assignPlayersToFormation(state.activeTeamB, formB, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
    syncMatchdayPositions();

    state.aiCoachBriefing = aiResult.reviewCommentary;
    state.aiRefineSwaps = appliedSwaps;

    // Render results
    renderPitch();
    renderTeamComparison();
    renderAiCoachBriefing();

    document.getElementById("match-results-section")?.classList.remove("hidden");
    document.getElementById("match-results-section")?.scrollIntoView({ behavior: "smooth" });

    if (appliedSwaps.length > 0) {
      showToast(`🎯 AI Coach refined draft with ${appliedSwaps.length} tactical swap(s)!`, "success");
    } else {
      showToast("🎯 AI Coach reviewed draft: teams are already tactically optimal!", "info");
    }
  } catch (err) {
    showToast(`AI Refine Error: ${err.message}`, "error");
    console.error("AI Refine Error:", err);
  } finally {
    state.isAiLoading = false;
    if (btn) btn.disabled = false;
    if (btnIcon) btnIcon.textContent = "🔍";
    if (btnText) btnText.textContent = "Review & Refine Draft with AI";
  }
}

function renderAiCoachBriefing() {
  const card = document.getElementById("ai-coach-briefing-card");
  const textEl = document.getElementById("ai-coach-briefing-text");
  const labelEl = document.getElementById("ai-briefing-model-label");
  const swapsContainer = document.getElementById("ai-refine-swaps-container");
  const swapsList = document.getElementById("ai-refine-swaps-list");

  if (!card || !textEl) return;

  if (state.aiCoachBriefing) {
    textEl.textContent = `"${state.aiCoachBriefing}"`;
    const activeModelLabel = state.aiConfig.geminiModel === "auto" || !state.aiConfig.geminiModel
      ? getLastResolvedGeminiModel()
      : state.aiConfig.geminiModel;
    const modelLabel = state.aiConfig.provider === "gemini" ? `Google Gemini (${activeModelLabel})` : `Ollama (${state.aiConfig.model})`;
    if (labelEl) labelEl.textContent = `Model: ${modelLabel}`;

    if (swapsContainer && swapsList) {
      if (state.aiRefineSwaps && state.aiRefineSwaps.length > 0) {
        swapsList.innerHTML = state.aiRefineSwaps.map(s => `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between p-2 rounded-lg bg-slate-950/70 border border-amber-500/30 gap-1">
            <div class="flex items-center gap-2 font-bold">
              <span class="text-blue-400 font-mono">${s.playerA} (${state.teamAName})</span>
              <span class="text-amber-400">⇄</span>
              <span class="text-red-400 font-mono">${s.playerB} (${state.teamBName})</span>
            </div>
            <span class="text-[11px] text-slate-300 italic">${s.rationale}</span>
          </div>
        `).join("");
        swapsContainer.classList.remove("hidden");
      } else {
        swapsContainer.classList.add("hidden");
      }
    }

    // Render structured Pure AI Insights & Verified Balance Audit Badge
    let insightsBox = document.getElementById("ai-insights-applied-box");
    if (!insightsBox) {
      insightsBox = document.createElement("div");
      insightsBox.id = "ai-insights-applied-box";
      card.appendChild(insightsBox);
    }
    if (state.aiInsightsApplied || state.aiAuditSummary) {
      const ins = state.aiInsightsApplied || {};
      const aud = state.aiAuditSummary;
      const badgeHtml = aud
        ? `<div class="flex flex-wrap items-center gap-2 text-[10px] font-mono mb-2">
            <span class="px-2 py-0.5 rounded-md font-bold ${aud.wasAutoRefined ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'}">
              ${aud.wasAutoRefined ? "✓ Auto-refined for ATT/MID/DEF parity" : "✓ Verified on 1st pass"}
            </span>
            <span class="px-2 py-0.5 rounded-md bg-slate-900 text-amber-300 border border-slate-700">Fairness ${aud.fairnessScore}/100</span>
            <span class="px-2 py-0.5 rounded-md bg-slate-900 text-slate-300 border border-slate-700">Δ ATT ${aud.deltas.attack.toFixed(1)} • MID ${aud.deltas.midfield.toFixed(1)} • DEF ${aud.deltas.defense.toFixed(1)}</span>
          </div>`
        : "";
      const items = [
        ins.positiveChemistry ? `<div><span class="text-emerald-400 font-bold">🤝 Positive Chemistry:</span> ${ins.positiveChemistry}</div>` : "",
        ins.negativeChemistryAvoided ? `<div><span class="text-rose-400 font-bold">⚠️ Avoided Cursed Pairs:</span> ${ins.negativeChemistryAvoided}</div>` : "",
        ins.gkAndFitnessPlan ? `<div><span class="text-amber-300 font-bold">🧤 GK &amp; Fitness Plan:</span> ${ins.gkAndFitnessPlan}</div>` : "",
        ins.balanceSummary ? `<div><span class="text-blue-300 font-bold">⚖️ ATT/MID/DEF Balance:</span> ${ins.balanceSummary}</div>` : ""
      ].filter(Boolean).join("");
      insightsBox.className = "mt-3 pt-3 border-t border-slate-800/80 text-[11px] text-slate-300 space-y-1.5";
      insightsBox.innerHTML = `${badgeHtml}<div class="grid grid-cols-1 md:grid-cols-2 gap-1.5">${items}</div>`;
    } else {
      insightsBox.innerHTML = "";
      insightsBox.className = "hidden";
    }

    card.classList.remove("hidden");
  } else {
    card.classList.add("hidden");
  }
}

async function handleGeneratePreMatchBuildUp() {
  if (!state.activeTeamA?.length || !state.activeTeamB?.length) {
    showToast("⚠️ Generate or build teams first before creating a Pre-Match Build-Up.", "warning");
    return;
  }

  const btn = document.getElementById("btn-pre-match-buildup");
  const iconEl = document.getElementById("buildup-btn-icon");
  const textEl = document.getElementById("buildup-btn-text");
  if (btn) btn.disabled = true;
  if (iconEl) iconEl.textContent = "⏳";
  if (textEl) textEl.textContent = "Writing Hype...";

  try {
    const hypeContext = buildPreMatchHypeContext(
      state.activeTeamA,
      state.activeTeamB,
      state.leagueMatches,
      state.matchdaySettings,
      state.sectorWeights,
      { teamAName: state.teamAName, teamBName: state.teamBName, gkMode: state.gkMode }
    );
    const result = await generatePreMatchBuildUp(hypeContext, state.aiConfig);
    state.preMatchBuildUp = result;
    renderPreMatchBuildUpCard();
    document.getElementById("pre-match-buildup-card")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    showToast(`🎙️ Pre-Match Build-Up ready (${result.source})!`, "success");
  } catch (err) {
    console.error("Pre-Match Build-Up error:", err);
    showToast(`Could not generate build-up: ${err.message}`, "error");
  } finally {
    if (btn) btn.disabled = false;
    if (iconEl) iconEl.textContent = "🎙️";
    if (textEl) textEl.textContent = "Pre-Match Build-Up";
  }
}

function renderPreMatchBuildUpCard() {
  const card = document.getElementById("pre-match-buildup-card");
  const data = state.preMatchBuildUp;
  if (!card || !data) return;

  const headlineEl = document.getElementById("buildup-headline");
  const sourceEl = document.getElementById("buildup-source-label");
  const banterEl = document.getElementById("buildup-banter-list");
  const titleAEl = document.getElementById("buildup-team-a-title");
  const rallyAEl = document.getElementById("buildup-team-a-rally");
  const titleBEl = document.getElementById("buildup-team-b-title");
  const rallyBEl = document.getElementById("buildup-team-b-rally");
  const teaserEl = document.getElementById("buildup-prediction-teaser");
  const scoreEl = document.getElementById("buildup-predicted-scoreline");

  if (headlineEl) headlineEl.textContent = data.headline;
  if (sourceEl) sourceEl.textContent = `Powered by ${data.source || "AI Pundit"} • Based on live pitch lineups & past match stats`;
  if (banterEl) {
    banterEl.innerHTML = (data.banterPoints || [])
      .map(pt => `<li class="flex items-start gap-2"><span class="text-fuchsia-400 mt-0.5">▸</span><span>${pt}</span></li>`)
      .join("");
  }
  if (titleAEl) titleAEl.textContent = `🔵 ${state.teamAName} Locker-Room Rally`;
  if (rallyAEl) rallyAEl.textContent = `"${data.teamARally}"`;
  if (titleBEl) titleBEl.textContent = `🔴 ${state.teamBName} Locker-Room Rally`;
  if (rallyBEl) rallyBEl.textContent = `"${data.teamBRally}"`;
  if (teaserEl) teaserEl.textContent = `🔮 ${data.predictionTeaser}`;
  if (scoreEl) scoreEl.textContent = data.predictedScoreline ? `🎯 ${data.predictedScoreline}` : "";

  card.classList.remove("hidden");
}

function openAiSettingsModal() {
  const modal = document.getElementById("modal-ai-settings");
  const endpointInput = document.getElementById("ai-settings-endpoint");
  const modelInput = document.getElementById("ai-settings-model");
  const geminiKeyInput = document.getElementById("ai-settings-gemini-key");
  const geminiModelSelect = document.getElementById("ai-settings-gemini-model");
  const resultBox = document.getElementById("ai-test-connection-result");

  if (endpointInput) endpointInput.value = state.aiConfig.endpoint || "http://localhost:11434";
  if (modelInput) modelInput.value = state.aiConfig.model || "qwen2.5-coder:1.5b";
  if (geminiKeyInput) geminiKeyInput.value = state.aiConfig.geminiApiKey || "";
  if (geminiModelSelect) {
    const savedModel = state.aiConfig.geminiModel || "auto";
    const hasOption = Array.from(geminiModelSelect.options).some(opt => opt.value === savedModel);
    geminiModelSelect.value = hasOption ? savedModel : "auto";
  }
  if (resultBox) resultBox.classList.add("hidden");

  // Set active provider tab
  const isGemini = state.aiConfig.provider === "gemini";
  const btnOllama = document.getElementById("btn-provider-ollama");
  const btnGemini = document.getElementById("btn-provider-gemini");
  const secOllama = document.getElementById("ai-section-ollama");
  const secGemini = document.getElementById("ai-section-gemini");

  if (isGemini) {
    btnGemini?.classList.replace("bg-transparent", "bg-indigo-600");
    btnGemini?.classList.replace("text-slate-400", "text-white");
    btnOllama?.classList.replace("bg-indigo-600", "bg-transparent");
    btnOllama?.classList.replace("text-white", "text-slate-400");
    secGemini?.classList.remove("hidden");
    secOllama?.classList.add("hidden");
  } else {
    btnOllama?.classList.replace("bg-transparent", "bg-indigo-600");
    btnOllama?.classList.replace("text-slate-400", "text-white");
    btnGemini?.classList.replace("bg-indigo-600", "bg-transparent");
    btnGemini?.classList.replace("text-white", "text-slate-400");
    secOllama?.classList.remove("hidden");
    secGemini?.classList.add("hidden");
  }

  modal?.classList.remove("hidden");
}

function closeAiSettingsModal() {
  document.getElementById("modal-ai-settings")?.classList.add("hidden");
}

// ============================================================
// Sector Weights Panel
// ============================================================

/** Populates all sliders from state.sectorWeights and wires up all events */
// ============================================================
// Jersey Colour Swatch Helper
// ============================================================

/** Updates the ring/border on colour swatches to indicate the active choice */
function updateColorSwatchActiveState(team, activeColor) {
  document.querySelectorAll(`[data-team-color-target="${team}"]`).forEach(btn => {
    const btnColor = btn.dataset.color;
    if (btnColor === activeColor) {
      btn.style.outline = "2px solid #facc15";
      btn.style.outlineOffset = "2px";
      btn.style.transform = "scale(1.2)";
      btn.style.borderColor = "#ffffff";
      btn.style.opacity = "1";
    } else {
      btn.style.outline = "none";
      btn.style.outlineOffset = "0";
      btn.style.transform = "scale(1)";
      btn.style.borderColor = "#475569";
      btn.style.opacity = "0.75";
    }
  });
  updateTeamNameColors();
}

/** Sets Golden Color on team name inputs and labels when custom crest is selected */
function updateTeamNameColors() {
  const isCustomA = state.teamAColor === "custom_voyagers";
  const inputA = document.getElementById("team-a-name-input");
  if (inputA) {
    if (isCustomA) {
      inputA.classList.remove("text-blue-400");
      inputA.classList.add("text-amber-400", "team-text-gold");
      inputA.style.color = "#fbbf24";
      inputA.style.textShadow = "0 0 10px rgba(251, 191, 36, 0.7)";
    } else {
      inputA.classList.add("text-blue-400");
      inputA.classList.remove("text-amber-400", "team-text-gold");
      inputA.style.color = "";
      inputA.style.textShadow = "";
    }
  }
  document.querySelectorAll(".team-a-name-label").forEach(el => {
    if (isCustomA) {
      el.classList.add("text-amber-400", "team-text-gold");
      el.style.color = "#fbbf24";
    } else {
      el.classList.remove("text-amber-400", "team-text-gold");
      el.style.color = "";
    }
  });

  const isCustomB = state.teamBColor === "custom_boots";
  const inputB = document.getElementById("team-b-name-input");
  if (inputB) {
    if (isCustomB) {
      inputB.classList.remove("text-red-400");
      inputB.classList.add("text-amber-400", "team-text-gold");
      inputB.style.color = "#fbbf24";
      inputB.style.textShadow = "0 0 10px rgba(251, 191, 36, 0.7)";
    } else {
      inputB.classList.add("text-red-400");
      inputB.classList.remove("text-amber-400", "team-text-gold");
      inputB.style.color = "";
      inputB.style.textShadow = "";
    }
  }
  document.querySelectorAll(".team-b-name-label").forEach(el => {
    if (isCustomB) {
      el.classList.add("text-amber-400", "team-text-gold");
      el.style.color = "#fbbf24";
    } else {
      el.classList.remove("text-amber-400", "team-text-gold");
      el.style.color = "";
    }
  });
}

function initSectorWeightsPanel() {
  // Toggle collapse
  const toggleBtn = document.getElementById("sector-weights-toggle");
  const panel     = document.getElementById("sector-weights-panel");
  if (toggleBtn && panel) {
    toggleBtn.addEventListener("click", () => {
      const hidden = panel.classList.toggle("hidden");
      toggleBtn.querySelector(".sw-toggle-icon").textContent = hidden ? "▼" : "▲";
      if (!hidden) {
        renderModelValidationUI();
      }
    });
  }

  // Populate sliders from current state
  populateSectorSliders();

  // Initial render of model validation metrics
  renderModelValidationUI();

  // Wire per-slider input events via delegation
  document.getElementById("sector-weights-panel")?.addEventListener("input", (e) => {
    const el = e.target;
    if (!el.matches("[data-sw-sector][data-sw-group][data-sw-key]")) return;

    const sector = el.dataset.swSector;   // "attack" | "midfield" | "defense" | "overall"
    const group  = el.dataset.swGroup;    // "attributes" | "positions" | "gkBlend" | "penaltyMult"
    const key    = el.dataset.swKey;      // e.g. "sho" | "FWD" | "value"
    const val    = parseFloat(el.value);

    if (group === "gkBlend" || group === "penaltyMult") {
      if (!state.sectorWeights[sector]) state.sectorWeights[sector] = {};
      state.sectorWeights[sector][group] = val;
    } else {
      if (!state.sectorWeights[sector]) state.sectorWeights[sector] = {};
      if (!state.sectorWeights[sector][group]) state.sectorWeights[sector][group] = {};
      state.sectorWeights[sector][group][key] = val;
    }

    // Update readout
    const readout = document.getElementById(`sw-readout-${sector}-${group}-${key}`);
    if (readout) readout.textContent = val.toFixed(2);

    saveSectorWeights(state.sectorWeights);
    if (state.activeTeamA && state.activeTeamA.length > 0) {
      renderTeamComparison();
    }
    renderRosterView();
    renderModelValidationUI();
  });

  // Per-sector reset buttons
  document.getElementById("sector-weights-panel")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-sw-reset-sector]");
    if (!btn) return;
    const sector = btn.dataset.swResetSector;
    const defaults = cloneSectorWeights(DEFAULT_SECTOR_WEIGHTS);
    if (sector === "overall") {
      state.sectorWeights.overall = defaults.overall;
      state.sectorWeights.pace = defaults.pace;
      state.sectorWeights.physical = defaults.physical;
    } else {
      state.sectorWeights[sector] = defaults[sector];
    }
    saveSectorWeights(state.sectorWeights);
    populateSectorSliders();
    if (state.activeTeamA && state.activeTeamA.length > 0) {
      renderTeamComparison();
    }
    renderRosterView();
    renderModelValidationUI();
    const label = sector === "overall" ? "Overall & Athletic" : (sector.charAt(0).toUpperCase() + sector.slice(1));
    showToast(`↺ ${label} weights reset to defaults`, "info");
  });

  // Global reset button
  document.getElementById("btn-reset-all-sector-weights")?.addEventListener("click", () => {
    state.sectorWeights = cloneSectorWeights(DEFAULT_SECTOR_WEIGHTS);
    saveSectorWeights(state.sectorWeights);
    populateSectorSliders();
    if (state.activeTeamA && state.activeTeamA.length > 0) {
      renderTeamComparison();
    }
    renderRosterView();
    renderModelValidationUI();
    showToast("↺ All sector weights reset to defaults", "info");
  });

  // Auto-Tuning & Calibration Handler
  const handleAutoCalibrate = async () => {
    try {
      showToast("⏳ Backtesting model against match history...", "info");
      const { matches } = await fetchLeagueMatches(false);
      const allPlayers = db.getAll();
      const val = validateBalancerModel(matches, allPlayers, state.sectorWeights);
      if (val && val.recommendedWeights) {
        state.sectorWeights = cloneSectorWeights(val.recommendedWeights);
        saveSectorWeights(state.sectorWeights);
        populateSectorSliders();
        if (state.activeTeamA && state.activeTeamA.length > 0) {
          renderTeamComparison();
        }
        renderRosterView();
        renderModelValidationUI();
        showToast("⚡ Empirical auto-calibrated weights applied and synced to server!", "success");
      }
    } catch (e) {
      console.warn("Auto-calibration failed:", e);
      showToast("❌ Could not auto-calibrate weights", "error");
    }
  };

  document.getElementById("btn-model-auto-tune")?.addEventListener("click", (e) => {
    e.stopPropagation();
    openAutoTunePreviewModal();
  });
  document.getElementById("btn-preview-calibrated-weights")?.addEventListener("click", (e) => {
    e.stopPropagation();
    openAutoTunePreviewModal();
  });
  document.getElementById("btn-apply-calibrated-weights")?.addEventListener("click", (e) => {
    e.stopPropagation();
    handleAutoCalibrate();
  });

  // Preview Modal Close / Confirm Bindings
  document.getElementById("btn-close-autotune-preview")?.addEventListener("click", closeAutoTunePreviewModal);
  document.getElementById("btn-cancel-autotune-preview")?.addEventListener("click", closeAutoTunePreviewModal);
  document.getElementById("btn-confirm-apply-calibrated-weights")?.addEventListener("click", async () => {
    await handleAutoCalibrate();
    closeAutoTunePreviewModal();
  });
}

function closeAutoTunePreviewModal() {
  const modal = document.getElementById("modal-autotune-preview");
  if (modal) modal.classList.add("hidden");
}

function formatWeightDiff(curr, rec) {
  const c = Number(curr ?? 0);
  const r = Number(rec ?? 0);
  const diff = Math.round((r - c) * 100) / 100;
  if (Math.abs(diff) < 0.001) {
    return `<span class="text-slate-300 font-mono">${c.toFixed(2)}</span> <span class="text-[10px] text-slate-500">(Same)</span>`;
  }
  const isUp = diff > 0;
  const color = isUp ? "text-emerald-400" : "text-amber-400";
  const sign = isUp ? "+" : "";
  return `<span class="text-slate-400 font-mono line-through text-[10px] mr-1">${c.toFixed(2)}</span> <span class="${color} font-mono font-bold">${r.toFixed(2)}</span> <span class="${color} text-[10px] font-bold">(${sign}${diff.toFixed(2)})</span>`;
}

/**
 * Opens and renders the Auto-Tuning Calibration Preview Modal
 */
async function openAutoTunePreviewModal() {
  const modal = document.getElementById("modal-autotune-preview");
  const contentEl = document.getElementById("autotune-preview-content");
  if (!modal || !contentEl) return;

  modal.classList.remove("hidden");
  contentEl.innerHTML = `
    <div class="p-8 text-center text-slate-400 space-y-3">
      <div class="inline-block animate-spin text-2xl">⚙️</div>
      <p class="text-xs font-bold uppercase tracking-wider">Backtesting match history & calculating calibrated weights...</p>
    </div>
  `;

  try {
    const { matches } = await fetchLeagueMatches(false);
    const allPlayers = db.getAll();
    const result = validateBalancerModel(matches, allPlayers, state.sectorWeights);
    const curr = state.sectorWeights;
    const rec = result.recommendedWeights;
    const c = result.sectorCorrelations || { attack: 0, midfield: 0, defense: 0 };

    contentEl.innerHTML = `
      <!-- 1. Top Diagnostic Highlights & Alignment -->
      <div class="p-4 rounded-xl bg-gradient-to-r from-indigo-950/60 via-slate-900 to-indigo-950/60 border border-indigo-500/30 space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
          <div class="flex items-center gap-2">
            <span class="text-base">📊</span>
            <span class="text-xs font-black text-white uppercase tracking-wider">Empirical Match Alignment:</span>
            <span class="px-2 py-0.5 rounded-full text-xs font-bold ${result.alignmentRate >= 75 ? 'bg-emerald-950 text-emerald-300 border border-emerald-500/50' : 'bg-blue-950 text-blue-300 border border-blue-500/50'}">
              ${result.alignmentRate}% Accuracy
            </span>
          </div>
          <span class="text-[11px] font-mono text-slate-400">Backtested on ${result.matchCount} completed derby matches</span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          <div class="p-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
            <span class="text-[10px] text-slate-500 uppercase font-bold block">Attack Correlation</span>
            <span class="text-xs font-mono font-bold text-blue-400">${c.attack > 0 ? '+' : ''}${c.attack} with goal margin</span>
          </div>
          <div class="p-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
            <span class="text-[10px] text-slate-500 uppercase font-bold block">Midfield Correlation</span>
            <span class="text-xs font-mono font-bold text-purple-400">${c.midfield > 0 ? '+' : ''}${c.midfield} with goal margin</span>
          </div>
          <div class="p-2 rounded-lg bg-slate-950/70 border border-slate-800/80">
            <span class="text-[10px] text-slate-500 uppercase font-bold block">Defense &amp; GK Correlation</span>
            <span class="text-xs font-mono font-bold text-red-400">${c.defense > 0 ? '+' : ''}${c.defense} with goal margin</span>
          </div>
        </div>

        <p class="text-xs text-slate-300 leading-relaxed bg-slate-900/90 p-2.5 rounded-lg border border-slate-800">
          💡 <span class="font-bold text-indigo-300">Calibration Rationale:</span> ${result.insights.join(" ")}
        </p>

        ${result.optimizationSummary ? `
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
            <div class="p-2.5 rounded-lg bg-slate-950/80 border border-emerald-500/30 flex items-center justify-between">
              <span class="text-[10px] font-bold uppercase text-slate-400">All ${result.matchCount} Matches</span>
              <span class="font-mono font-bold text-emerald-300">${result.optimizationSummary.beforeAll.alignmentRate}% → ${result.optimizationSummary.afterAll.alignmentRate}% <span class="text-slate-400">(MAE ${result.optimizationSummary.beforeAll.meanError} → ${result.optimizationSummary.afterAll.meanError})</span></span>
            </div>
            <div class="p-2.5 rounded-lg bg-slate-950/80 border border-amber-500/30 flex items-center justify-between">
              <span class="text-[10px] font-bold uppercase text-slate-400">Unseen Out-of-Sample (${result.optimizationSummary.testCount}M)</span>
              <span class="font-mono font-bold text-amber-300">${result.optimizationSummary.beforeOos.alignmentRate}% → ${result.optimizationSummary.afterOos.alignmentRate}% <span class="text-slate-400">(MAE ${result.optimizationSummary.beforeOos.meanError} → ${result.optimizationSummary.afterOos.meanError})</span></span>
            </div>
          </div>
        ` : ""}
      </div>

      <!-- 2. Detailed 4-Column Side-by-Side Comparison -->
      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        
        <!-- ATTACK -->
        <div class="p-3 rounded-xl bg-slate-900/80 border border-blue-500/30 space-y-2 text-xs">
          <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
            <span class="font-black text-blue-400 uppercase tracking-wider text-[11px]">⚔️ Attack Sector</span>
          </div>
          <div class="space-y-1 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Attribute Weights</span>
            <div class="flex justify-between"><span>SHO:</span> ${formatWeightDiff(curr.attack.attributes.sho, rec.attack.attributes.sho)}</div>
            <div class="flex justify-between"><span>DRI:</span> ${formatWeightDiff(curr.attack.attributes.dri, rec.attack.attributes.dri)}</div>
            <div class="flex justify-between"><span>PAC:</span> ${formatWeightDiff(curr.attack.attributes.pac, rec.attack.attributes.pac)}</div>
            <div class="flex justify-between"><span>PHY:</span> ${formatWeightDiff(curr.attack.attributes.phy, rec.attack.attributes.phy)}</div>
          </div>
          <div class="border-t border-slate-800 pt-1.5 space-y-1 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Penalty Multiplier</span>
            <div class="flex justify-between"><span>Penalty:</span> ${formatWeightDiff(curr.attack.penaltyMult, rec.attack.penaltyMult)}</div>
          </div>
        </div>

        <!-- MIDFIELD -->
        <div class="p-3 rounded-xl bg-slate-900/80 border border-purple-500/30 space-y-2 text-xs">
          <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
            <span class="font-black text-purple-400 uppercase tracking-wider text-[11px]">⚙️ Midfield Sector</span>
          </div>
          <div class="space-y-1 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Attribute Weights</span>
            <div class="flex justify-between"><span>PAS:</span> ${formatWeightDiff(curr.midfield.attributes.pas, rec.midfield.attributes.pas)}</div>
            <div class="flex justify-between"><span>DRI:</span> ${formatWeightDiff(curr.midfield.attributes.dri, rec.midfield.attributes.dri)}</div>
            <div class="flex justify-between"><span>PAC:</span> ${formatWeightDiff(curr.midfield.attributes.pac, rec.midfield.attributes.pac)}</div>
            <div class="flex justify-between"><span>PHY:</span> ${formatWeightDiff(curr.midfield.attributes.phy, rec.midfield.attributes.phy)}</div>
          </div>
          <div class="border-t border-slate-800 pt-1.5 space-y-1 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Penalty Multiplier</span>
            <div class="flex justify-between"><span>Penalty:</span> ${formatWeightDiff(curr.midfield.penaltyMult, rec.midfield.penaltyMult)}</div>
          </div>
        </div>

        <!-- DEFENSE & GK -->
        <div class="p-3 rounded-xl bg-slate-900/80 border border-red-500/30 space-y-2 text-xs">
          <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
            <span class="font-black text-red-400 uppercase tracking-wider text-[11px]">🛡️ Defense &amp; GK</span>
          </div>
          <div class="space-y-1 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Attribute Weights</span>
            <div class="flex justify-between"><span>DEF:</span> ${formatWeightDiff(curr.defense.attributes.def, rec.defense.attributes.def)}</div>
            <div class="flex justify-between"><span>PHY:</span> ${formatWeightDiff(curr.defense.attributes.phy, rec.defense.attributes.phy)}</div>
            <div class="flex justify-between"><span>PAC:</span> ${formatWeightDiff(curr.defense.attributes.pac, rec.defense.attributes.pac)}</div>
            <div class="flex justify-between"><span>PAS:</span> ${formatWeightDiff(curr.defense.attributes.pas, rec.defense.attributes.pas)}</div>
            <div class="flex justify-between"><span>GK Blend:</span> ${formatWeightDiff(curr.defense.gkBlend, rec.defense.gkBlend)}</div>
          </div>
          <div class="border-t border-slate-800 pt-1.5 space-y-1 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Penalty Multiplier</span>
            <div class="flex justify-between"><span>Penalty:</span> ${formatWeightDiff(curr.defense.penaltyMult, rec.defense.penaltyMult)}</div>
          </div>
        </div>

        <!-- ATHLETIC & CROSS-SQUAD -->
        <div class="p-3 rounded-xl bg-slate-900/80 border border-amber-500/30 space-y-2 text-xs">
          <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
            <span class="font-black text-amber-400 uppercase tracking-wider text-[11px]">⚡ Overall &amp; Athletic</span>
          </div>
          <div class="space-y-1.5 text-[11px]">
            <span class="text-[10px] text-slate-500 font-bold uppercase block">Cross-Squad Penalties</span>
            <div class="flex justify-between"><span>Team OVR:</span> ${formatWeightDiff(curr.overall?.penaltyMult, rec.overall?.penaltyMult)}</div>
            <div class="flex justify-between"><span>Team PAC:</span> ${formatWeightDiff(curr.pace?.penaltyMult, rec.pace?.penaltyMult)}</div>
            <div class="flex justify-between"><span>Team PHY:</span> ${formatWeightDiff(curr.physical?.penaltyMult, rec.physical?.penaltyMult)}</div>
          </div>
        </div>

      </div>

      <!-- 3. Per-Match Backtest Table (Summary) -->
      <div class="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2 text-xs">
        <span class="text-[10px] font-black text-slate-400 uppercase tracking-wider block">Historical Derby Backtesting Results</span>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-[11px]">
            <thead class="text-[10px] text-slate-500 uppercase border-b border-slate-800">
              <tr>
                <th class="py-1.5 px-2">Match Date</th>
                <th class="py-1.5 px-2">Scoreline</th>
                <th class="py-1.5 px-2">Predicted Net Balance</th>
                <th class="py-1.5 px-2 text-right">Outcome Match</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-800/60">
              ${result.matchEvaluations.map(m => `
                <tr class="hover:bg-slate-800/30">
                  <td class="py-1.5 px-2 font-mono text-slate-300">${m.matchDate}</td>
                  <td class="py-1.5 px-2 font-bold text-white">${m.teamAName} ${m.scoreA} - ${m.scoreB} ${m.teamBName}</td>
                  <td class="py-1.5 px-2 font-mono ${m.predictedBalance.net < 0 ? 'text-blue-400' : m.predictedBalance.net > 0 ? 'text-red-400' : 'text-slate-400'}">
                    ${m.predictedBalance.net > 0 ? '+' + m.predictedBalance.net : m.predictedBalance.net} (${m.predWinner === 'teamA' ? m.teamAName : m.predWinner === 'teamB' ? m.teamBName : 'Even'})
                  </td>
                  <td class="py-1.5 px-2 text-right">
                    ${m.isAligned ? '<span class="text-emerald-400 font-bold">✓ Aligned</span>' : '<span class="text-amber-400 font-medium">Upset</span>'}
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } catch (err) {
    console.warn("Failed to generate preview:", err);
    contentEl.innerHTML = `
      <div class="p-6 text-center text-red-400 space-y-2">
        <p class="font-bold">❌ Could not load backtesting calibration preview</p>
        <p class="text-xs text-slate-400">${err.message || "An unexpected error occurred."}</p>
      </div>
    `;
  }
}

/**
 * Renders live empirical backtesting and model accuracy metrics in the Sector Weights UI
 */
async function renderModelValidationUI() {
  const badgeEl = document.getElementById("model-accuracy-badge");
  const diagEl = document.getElementById("model-diagnostic-summary");
  const metricsEl = document.getElementById("model-validation-metrics");
  if (!badgeEl || !metricsEl) return;

  try {
    const { matches } = await fetchLeagueMatches(false);
    const allPlayers = db.getAll();
    const result = validateBalancerModel(matches, allPlayers, state.sectorWeights);

    // Badge styling
    badgeEl.textContent = `${result.alignmentRate}% Match Alignment`;
    if (result.alignmentRate >= 75) {
      badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-950 border border-emerald-500/50 text-emerald-300";
    } else if (result.alignmentRate >= 50) {
      badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-950 border border-blue-500/50 text-blue-300";
    } else {
      badgeEl.className = "px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-950 border border-amber-500/50 text-amber-300";
    }

    // Diagnostic summary
    if (diagEl) {
      diagEl.textContent = result.insights.join(" ") || "Validating current balance weights against completed Season 2026 derby matches.";
    }

    // 4-Card Metrics Grid
    const c = result.sectorCorrelations || { attack: 0, midfield: 0, defense: 0 };
    metricsEl.innerHTML = `
      <div class="bg-slate-950/60 p-2 rounded-lg border border-slate-800 flex flex-col justify-between">
        <span class="text-[10px] text-slate-500 font-bold uppercase">Backtested</span>
        <span class="text-xs font-mono font-bold text-white">${result.matchCount} Matches</span>
      </div>
      <div class="bg-slate-950/60 p-2 rounded-lg border border-slate-800 flex flex-col justify-between">
        <span class="text-[10px] text-slate-500 font-bold uppercase">Prediction Alignment</span>
        <span class="text-xs font-mono font-bold text-emerald-400">${result.alignmentRate}%</span>
      </div>
      <div class="bg-slate-950/60 p-2 rounded-lg border border-slate-800 flex flex-col justify-between">
        <span class="text-[10px] text-slate-500 font-bold uppercase">Mean Error (Margin)</span>
        <span class="text-xs font-mono font-bold text-amber-300">±${result.meanError} Goals</span>
      </div>
      <div class="bg-slate-950/60 p-2 rounded-lg border border-slate-800 flex flex-col justify-between">
        <span class="text-[10px] text-slate-500 font-bold uppercase">Sector Correlations</span>
        <span class="text-[10px] font-mono font-bold text-cyan-300">ATT ${c.attack > 0 ? '+' : ''}${c.attack} · MID ${c.midfield > 0 ? '+' : ''}${c.midfield} · DEF ${c.defense > 0 ? '+' : ''}${c.defense}</span>
      </div>
    `;
  } catch (err) {
    console.warn("Model validation UI failed:", err);
  }
}

/** Reads state.sectorWeights and sets all slider values + readouts */
function populateSectorSliders() {
  const sw = state.sectorWeights;

  function setSlider(sector, group, key, value) {
    const el = document.querySelector(`[data-sw-sector="${sector}"][data-sw-group="${group}"][data-sw-key="${key}"]`);
    if (el) el.value = value;
    const readout = document.getElementById(`sw-readout-${sector}-${group}-${key}`);
    if (readout) readout.textContent = parseFloat(value).toFixed(2);
  }

  // Attack
  ["sho","dri","pac","pas","def","phy"].forEach(k => setSlider("attack", "attributes", k, sw.attack.attributes[k] ?? 0));
  ["GK","DEF","MID","FWD"].forEach(k  => setSlider("attack", "positions", k, sw.attack.positions[k] ?? 1));
  setSlider("attack", "penaltyMult", "value", sw.attack.penaltyMult ?? 8.0);

  // Midfield & Pace
  ["sho","dri","pac","pas","def","phy"].forEach(k => setSlider("midfield", "attributes", k, sw.midfield.attributes[k] ?? 0));
  ["GK","DEF","MID","FWD"].forEach(k  => setSlider("midfield", "positions", k, sw.midfield.positions[k] ?? 1));
  setSlider("midfield", "penaltyMult", "value", sw.midfield.penaltyMult ?? 7.0);
  setSlider("pace", "penaltyMult", "value", sw.pace?.penaltyMult ?? 0.8);

  // Defense, Physical & Overall
  ["sho","dri","pac","pas","def","phy"].forEach(k => setSlider("defense", "attributes", k, sw.defense.attributes[k] ?? 0));
  ["GK","DEF","MID","FWD"].forEach(k  => setSlider("defense", "positions", k, sw.defense.positions[k] ?? 1));
  setSlider("defense", "gkBlend",      "value", sw.defense.gkBlend ?? 0.35);
  setSlider("defense", "penaltyMult",  "value", sw.defense.penaltyMult ?? 9.0);
  setSlider("physical", "penaltyMult", "value", sw.physical?.penaltyMult ?? 0.7);
  setSlider("overall", "penaltyMult", "value", sw.overall?.penaltyMult ?? 22.0);
}

function updateFormationOptions() {
  const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
  const formations = getFormationsForSize(sizeKey);
  const keys = Object.keys(formations);

  const selA = document.getElementById("formation-team-a");
  const selB = document.getElementById("formation-team-b");
  if (selA && selB) {
    selA.innerHTML = keys.map(k => `<option value="${k}">${formations[k].name}</option>`).join("");
    selB.innerHTML = keys.map(k => `<option value="${k}">${formations[k].name}</option>`).join("");
    state.formationTeamA = keys[0] || "1-3-3-1";
    state.formationTeamB = keys[0] || "1-3-3-1";
  }

  // Populate Formation Strategy Select
  const stratSel = document.getElementById("formation-strategy-select");
  if (stratSel) {
    const prevVal = state.formationStrategy || "dynamic";
    const dynamicOption = `<option value="dynamic">⚡ Dynamic (Auto-Detect Best Fit)</option>`;
    const standardOptions = keys.map(k => `<option value="${k}">🛡️ ${formations[k].name}</option>`).join("");
    stratSel.innerHTML = `${dynamicOption}${standardOptions}`;

    if (prevVal === "dynamic" || keys.includes(prevVal)) {
      stratSel.value = prevVal;
      state.formationStrategy = prevVal;
    } else {
      stratSel.value = "dynamic";
      state.formationStrategy = "dynamic";
    }
  }
}

function handleBuildTeams() {
  const requiredCount = state.targetTeamSize * 2;
  const selected = db.getAll().filter(p => state.selectedPlayerIds.has(p.id));

  if (selected.length !== requiredCount) {
    showToast(`⚠️ Please select exactly ${requiredCount} players (currently ${selected.length} selected).`, "warning");
    return;
  }

  try {
    const isDynamic = state.formationStrategy === "dynamic";
    const fixedFormation = isDynamic ? null : state.formationStrategy;

    const solutions = buildBalancedTeams(selected, {
      mode: state.balanceMode,
      gkMode: state.gkMode,
      matchdaySettingsMap: state.matchdaySettings,
      sectorWeights: state.sectorWeights,
      autoFormation: isDynamic,
      formationA: fixedFormation,
      formationB: fixedFormation,
      topK: 3
    });

    if (!solutions || solutions.length === 0) {
      showToast("Could not generate balanced teams. Please try selecting different players.", "error");
      return;
    }

    state.generatedSolutions = solutions;
    state.currentSolutionIndex = 0;
    applySolution(solutions[0]);

    // Scroll to pitch section smoothly
    document.getElementById("match-results-section")?.classList.remove("hidden");
    document.getElementById("match-results-section")?.scrollIntoView({ behavior: "smooth" });
    showToast("🎉 Perfectly balanced teams generated with Matchday Form & Synergies!", "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}

/**
 * Synchronizes active players' on-pitch matchday positions and tactical roles
 * from their currently assigned formation slots.
 */
function syncMatchdayPositions() {
  const updatePlayerSlot = (player, slot) => {
    if (!player || !slot) return;
    const isPinned = Boolean(
      player.isPinnedRole ||
      (state.aiConstraints?.pinnedPositions && state.aiConstraints.pinnedPositions[player.id] === slot.pos) ||
      (slot.pos === "GK" && state.matchdaySettings[player.id]?.gkRole === "gk_only")
    );
    const isPrimary = player.position === slot.pos || isPinned;
    const isSecondary = !isPrimary && player.secondaryPosition === slot.pos;
    const isEmergencyGk = slot.pos === "GK" && player.position !== "GK" && player.secondaryPosition !== "GK" && !isPinned;
    const isOutOfPosition = (!isPrimary && !isSecondary) || isEmergencyGk;

    player.matchdayPosition = slot.pos;
    player.matchdayRole = slot.role || slot.label;
    player.isSecondaryRole = isSecondary;
    player.isOutOfPosition = isOutOfPosition;
    player.isEmergencyGk = isEmergencyGk;
    player.isPinnedRole = isPinned;
  };

  if (state.assignedSlotsA && state.assignedSlotsA.length > 0) {
    state.assignedSlotsA.forEach(({ slot, player }) => updatePlayerSlot(player, slot));
    state.activeTeamA = state.assignedSlotsA.map(s => ({ ...s.player }));
  }
  if (state.assignedSlotsB && state.assignedSlotsB.length > 0) {
    state.assignedSlotsB.forEach(({ slot, player }) => updatePlayerSlot(player, slot));
    state.activeTeamB = state.assignedSlotsB.map(s => ({ ...s.player }));
  }
}

function applySolution(solution) {
  state.activeTeamA = solution.teamA.map(p => ({ ...p }));
  state.activeTeamB = solution.teamB.map(p => ({ ...p }));
  state.selectedSwapPlayerId = null;
  state.selectedSwapTeam = null;

  const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
  const formations = getFormationsForSize(sizeKey);

  // Sync formation selections if provided in the solution
  if (solution.formationA && formations[solution.formationA]) {
    state.formationTeamA = solution.formationA;
    const selA = document.getElementById("formation-team-a");
    if (selA) selA.value = solution.formationA;
  }
  if (solution.formationB && formations[solution.formationB]) {
    state.formationTeamB = solution.formationB;
    const selB = document.getElementById("formation-team-b");
    if (selB) selB.value = solution.formationB;
  }

  const formA = formations[state.formationTeamA] || formations[Object.keys(formations)[0]];
  const formB = formations[state.formationTeamB] || formations[Object.keys(formations)[0]];

  state.assignedSlotsA = (solution.assignedSlotsA && solution.assignedSlotsA.length === state.activeTeamA.length)
    ? solution.assignedSlotsA.map(s => ({ slot: { ...s.slot }, player: { ...s.player } }))
    : assignPlayersToFormation(state.activeTeamA, formA, state.aiConstraints?.pinnedPositions, state.matchdaySettings);

  state.assignedSlotsB = (solution.assignedSlotsB && solution.assignedSlotsB.length === state.activeTeamB.length)
    ? solution.assignedSlotsB.map(s => ({ slot: { ...s.slot }, player: { ...s.player } }))
    : assignPlayersToFormation(state.activeTeamB, formB, state.aiConstraints?.pinnedPositions, state.matchdaySettings);

  syncMatchdayPositions();

  renderPitch();
  renderTeamComparison();
  renderSolutionPicker();
  renderSynergyBanner(solution);
}

function renderSolutionPicker() {
  const container = document.getElementById("solution-picker-container");
  if (!container) return;

  if (!state.generatedSolutions || state.generatedSolutions.length === 0) {
    container.innerHTML = `
      <div class="flex items-center gap-2 text-xs text-slate-400">
        <span class="w-2 h-2 rounded-full bg-slate-600"></span>
        <span>Select players and click <strong class="text-blue-400">Build Teams</strong> to generate balanced options.</span>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="flex items-center gap-2.5 flex-wrap">
      <div class="flex items-center gap-1.5 mr-1">
        <span class="text-xs font-bold uppercase tracking-wider text-slate-300">⚖️ Balanced Options:</span>
      </div>
      <div class="inline-flex rounded-xl p-1 bg-slate-900 border border-slate-700/80 shadow-inner gap-1">
        ${state.generatedSolutions.map((sol, idx) => {
          const isActive = state.currentSolutionIndex === idx;
          return `
            <button class="px-3.5 py-1.5 rounded-lg text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              isActive
                ? "bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 shadow-md shadow-amber-500/30 scale-102"
                : "text-slate-300 hover:text-white hover:bg-slate-800"
            }" data-solution-idx="${idx}" title="Option ${idx + 1}: ${sol.fairnessScore}% Match (Penalty: ${Math.round(sol.penalty || 0)})">
              <span>Option ${idx + 1}</span>
              <span class="px-1.5 py-0.2 rounded text-[10px] font-mono ${
                isActive ? "bg-slate-950/30 text-slate-950 font-bold" : "bg-slate-800 text-amber-400 font-semibold"
              }">${sol.fairnessScore}%</span>
            </button>
          `;
        }).join("")}
      </div>
      ${state.currentSolutionIndex === -1 ? `
        <span class="text-[11px] px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 font-semibold flex items-center gap-1">
          <span>✏️</span>
          <span>Custom Pitch Lineup</span>
        </span>
      ` : ""}
    </div>
  `;

  container.querySelectorAll("[data-solution-idx]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.dataset.solutionIdx, 10);
      state.currentSolutionIndex = idx;
      applySolution(state.generatedSolutions[idx]);
    });
  });
}

function renderSynergyBanner(solution) {
  const banner = document.getElementById("synergy-status-banner");
  if (!banner) return;

  const statsA = calculateTeamStats(state.activeTeamA, state.matchdaySettings);
  const statsB = calculateTeamStats(state.activeTeamB, state.matchdaySettings);

  const duosA = statsA.activeDuos || [];
  const duosB = statsB.activeDuos || [];

  if (duosA.length === 0 && duosB.length === 0) {
    banner.innerHTML = `
      <div class="flex items-center gap-2 text-slate-400">
        <span>⚡</span>
        <span>No active chemistry partner duos on current lineup. Edit players in Database to define chemistry synergies!</span>
      </div>
    `;
    return;
  }

  banner.innerHTML = `
    <div class="flex flex-col md:flex-row md:items-center justify-between w-full gap-2">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="font-bold text-amber-400 flex items-center gap-1">
          <span>⚡ Active Chemistry Duos:</span>
        </span>
        ${duosA.map(d => `
          <span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-950 border border-blue-500/40 text-blue-300">
            🔵 ${d.label} (+1.5 OVR)
          </span>
        `).join("")}
        ${duosB.map(d => `
          <span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-red-950 border border-red-500/40 text-red-300">
            🔴 ${d.label} (+1.5 OVR)
          </span>
        `).join("")}
      </div>
      <div class="text-[11px] text-slate-400 italic">
        ${state.gkMode === "rotating" ? "🔄 Rotating Goalkeepers Active" : "🧤 Fixed Dedicated GK Active"}
      </div>
    </div>
  `;
}

// ============================================================
// Matchday Roster Selection View
// ============================================================
function renderGeneratorView() {
  const allPlayers = db.getAll();
  const requiredCount = state.targetTeamSize * 2;
  const currentCount = state.selectedPlayerIds.size;

  // Update Status Banner & Badge
  const badge = document.getElementById("selection-count-badge");
  const countText = document.getElementById("selection-count-text");
  if (badge && countText) {
    countText.textContent = `${currentCount} / ${requiredCount}`;
    if (currentCount === requiredCount) {
      badge.className = "px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5";
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span> Ready to Build (${currentCount}/${requiredCount})`;
    } else if (currentCount > requiredCount) {
      badge.className = "px-3 py-1 rounded-full text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1.5";
      badge.innerHTML = `⚠️ ${currentCount - requiredCount} Too Many (${currentCount}/${requiredCount})`;
    } else {
      badge.className = "px-3 py-1 rounded-full text-xs font-bold bg-slate-800 text-slate-400 border border-slate-700 flex items-center gap-1.5";
      badge.innerHTML = `Need ${requiredCount - currentCount} more (${currentCount}/${requiredCount})`;
    }
  }

  // Render Selection Grid
  const grid = document.getElementById("matchday-player-grid");
  if (!grid) return;

  // Filter selection cards
  let filtered = allPlayers;
  if (state.filterPosition !== "ALL") {
    filtered = filtered.filter(p => p.position === state.filterPosition);
  }

  filtered.sort((a, b) => b.ovr - a.ovr);

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full py-12 text-center text-slate-400">
        <p class="text-lg">No players found in this category.</p>
        <button id="btn-add-player-empty" class="mt-3 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-lg">Add New Player</button>
      </div>
    `;
    document.getElementById("btn-add-player-empty")?.addEventListener("click", () => openPlayerModal());
    return;
  }

  grid.innerHTML = filtered.map(player => {
    const isSelected = state.selectedPlayerIds.has(player.id);
    const mSetting = state.matchdaySettings[player.id] || { fitness: 100, form: "neutral" };
    const effective = getEffectivePlayerStats(player, mSetting);
    const cardClass = getFifaCardTierClass(effective.effectiveOvr);
    const formInfo = effective.formMod;
    const a = effective.effectiveAttributes || player.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70 };

    // Diff indicator
    const ovrDiff = effective.effectiveOvr - player.ovr;
    const diffTag = ovrDiff > 0 ? `<span class="text-xs text-emerald-400 font-black ml-1.5 px-1.5 py-0.2 rounded bg-emerald-500/20 border border-emerald-500/40">(+${ovrDiff})</span>`
      : ovrDiff < 0 ? `<span class="text-xs text-rose-400 font-black ml-1.5 px-1.5 py-0.2 rounded bg-rose-500/20 border border-rose-500/40">(${ovrDiff})</span>`
      : '';

    // Partner chips
    const partnerCount = (player.chemistryPartners || []).length;

    return `
      <div class="relative p-4 sm:p-5 rounded-2xl transition-all duration-300 border flex flex-col justify-between ${
        isSelected
          ? "bg-gradient-to-b from-blue-950/80 via-slate-900/95 to-slate-950 border-blue-500/90 ring-2 ring-blue-500/50 shadow-2xl shadow-blue-500/20 scale-[1.01]"
          : "glass-panel border-slate-800/90 hover:border-slate-600 hover:shadow-xl hover:shadow-slate-950/60"
      }" data-player-card-id="${player.id}">
        
        <div class="space-y-3">
          <!-- Top Row: Card header, selection trigger & form -->
          <div class="flex items-start justify-between gap-3">
            
            <!-- Clickable Player Info to toggle selection -->
            <div class="flex items-center gap-3.5 flex-1 cursor-pointer select-none min-w-0" data-player-select-id="${player.id}">
              <div class="w-13 h-13 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center font-black text-xl sm:text-2xl ${cardClass} shadow-lg shadow-black/40 flex-shrink-0 ring-2 ring-white/10">
                ${effective.effectiveOvr}
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <span class="text-sm sm:text-base font-black text-white truncate tracking-tight hover:text-blue-300 transition-colors">${player.name}</span>
                  ${diffTag}
                </div>
                <div class="flex items-center gap-1.5 mt-1 flex-wrap">
                  <span class="px-2 py-0.5 rounded-lg text-[10px] font-black tracking-wider uppercase shadow-sm ${getPositionBadgeClass(player.position)}">
                    ${player.position}
                  </span>
                  ${player.secondaryPosition && player.secondaryPosition !== player.position ? `
                    <span class="px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-slate-800/90 text-slate-400 border border-slate-700/60">
                      ${player.secondaryPosition}
                    </span>
                  ` : ''}
                  ${partnerCount > 0 ? `
                    <span class="px-2 py-0.5 rounded-lg text-[9px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center gap-1 shadow-sm" title="Has ${partnerCount} chemistry duos">
                      <span>⚡</span><span>${partnerCount}</span>
                    </span>
                  ` : ''}
                </div>
              </div>
            </div>

            <!-- Checkbox & Form Cycle Button -->
            <div class="flex items-center gap-2 flex-shrink-0">
              <!-- Form toggle button -->
              <button class="px-2 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-sm font-bold flex items-center gap-1 shadow-md hover:scale-105 transition-all" title="Current Form: ${formInfo.label} (Click to change)" data-cycle-form-id="${player.id}">
                <span>${formInfo.icon}</span>
              </button>

              <!-- Checkbox -->
              <div class="w-7 h-7 rounded-xl flex items-center justify-center border cursor-pointer transition-all shadow-md ${
                isSelected
                  ? "bg-blue-600 border-blue-400 text-white shadow-blue-500/40 scale-105"
                  : "bg-slate-800/90 border-slate-600 text-transparent hover:border-slate-400"
              }" data-player-select-id="${player.id}">
                <svg class="w-4 h-4 fill-current stroke-current stroke-1" viewBox="0 0 20 20">
                  <path d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"/>
                </svg>
              </div>
            </div>

          </div>

          <!-- Bottom: Matchday Fitness Slider -->
          <div class="pt-2.5 border-t border-slate-800/70">
            <div class="flex items-center justify-between text-[11px] text-slate-400 font-semibold mb-1.5">
              <span class="flex items-center gap-1.5">
                <span>🔋 Matchday Fitness:</span>
                <span class="font-mono font-bold ${mSetting.fitness < 70 ? 'text-amber-400' : 'text-emerald-400'}">${mSetting.fitness}%</span>
              </span>
              <div class="flex items-center gap-1">
                <button class="px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors" data-set-fitness="${player.id}" data-val="100">100%</button>
                <button class="px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors" data-set-fitness="${player.id}" data-val="75">75%</button>
                <button class="px-1.5 py-0.5 rounded-md text-[9px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors" data-set-fitness="${player.id}" data-val="50">50%</button>
              </div>
            </div>
            <input type="range" min="20" max="100" step="5" value="${mSetting.fitness}" class="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500" data-fitness-slider-id="${player.id}">
          </div>

          <!-- Matchday GK Role (3-state: Willing -> Outfield Only -> GK Only) -->
          <div class="pt-2 border-t border-slate-800/70 flex items-center justify-between">
            <span class="text-[11px] text-slate-400 font-semibold flex items-center gap-1">
              <span>🧤 Matchday GK:</span>
            </span>
            ${(() => {
              const gkRole = mSetting.gkRole || (mSetting.canRotateGk === false ? "outfield_only" : "willing");
              const btnClass = gkRole === "gk_only"
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30"
                : gkRole === "outfield_only"
                  ? "bg-slate-800 text-slate-400 border border-slate-700 hover:bg-slate-700 hover:text-slate-300"
                  : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30";
              const btnLabel = gkRole === "gk_only" ? "📌 GK Only" : gkRole === "outfield_only" ? "✕ Outfield Only" : "✓ Willing";
              return `<button class="px-2 py-0.5 rounded-md text-[10px] font-bold flex items-center gap-1 transition-all ${btnClass}" data-toggle-gk-rotate="${player.id}" title="Cycle ${player.name}'s GK role: Willing (rotates) → Outfield Only → GK Only (full-match GK)">
                <span>${btnLabel}</span>
              </button>`;
            })()}
          </div>

        </div>

      </div>
    `;
  }).join("");

  // Attach card toggle listeners
  grid.querySelectorAll("[data-player-select-id]").forEach(card => {
    card.addEventListener("click", () => {
      const id = card.dataset.playerSelectId;
      if (state.selectedPlayerIds.has(id)) {
        state.selectedPlayerIds.delete(id);
      } else {
        state.selectedPlayerIds.add(id);
      }
      renderGeneratorView();
    });
  });

  // Attach GK role cycle listeners (Willing -> Outfield Only -> GK Only -> Willing)
  grid.querySelectorAll("[data-toggle-gk-rotate]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.toggleGkRotate;
      if (!state.matchdaySettings[id]) state.matchdaySettings[id] = { fitness: 100, form: "neutral", canRotateGk: true, gkRole: "willing" };
      const curSetting = state.matchdaySettings[id];
      const currentRole = curSetting.gkRole || (curSetting.canRotateGk === false ? "outfield_only" : "willing");

      let nextRole = "willing";
      if (currentRole === "willing") {
        nextRole = "outfield_only";
      } else if (currentRole === "outfield_only") {
        const otherGkOnlyCount = Array.from(state.selectedPlayerIds).filter(pid => pid !== id && state.matchdaySettings[pid]?.gkRole === "gk_only").length;
        if (otherGkOnlyCount >= 2) {
          showToast("⚠️ Maximum 2 GK Only players allowed (1 per team). Resetting to Willing.", "warning");
          nextRole = "willing";
        } else {
          nextRole = "gk_only";
        }
      } else {
        nextRole = "willing";
      }

      curSetting.gkRole = nextRole;
      curSetting.canRotateGk = nextRole !== "outfield_only";
      renderGeneratorView();
    });
  });

  // Attach Form cycle listeners (Hot -> Good -> Neutral -> Cold -> Terrible -> Hot)
  grid.querySelectorAll("[data-cycle-form-id]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.cycleFormId;
      const formOrder = ["neutral", "good", "hot", "cold", "terrible"];
      const current = state.matchdaySettings[id]?.form || "neutral";
      const nextIdx = (formOrder.indexOf(current) + 1) % formOrder.length;
      const nextForm = formOrder[nextIdx];
      
      if (!state.matchdaySettings[id]) state.matchdaySettings[id] = { fitness: 100, form: "neutral" };
      state.matchdaySettings[id].form = nextForm;
      renderGeneratorView();
    });
  });

  // Attach Fitness slider listeners
  grid.querySelectorAll("[data-fitness-slider-id]").forEach(slider => {
    slider.addEventListener("input", (e) => {
      const id = slider.dataset.fitnessSliderId;
      const val = parseInt(e.target.value, 10);
      if (!state.matchdaySettings[id]) state.matchdaySettings[id] = { fitness: 100, form: "neutral" };
      state.matchdaySettings[id].fitness = val;
    });
    slider.addEventListener("change", () => {
      renderGeneratorView();
    });
  });

  // Preset fitness buttons
  grid.querySelectorAll("[data-set-fitness]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.dataset.setFitness;
      const val = parseInt(btn.dataset.val, 10);
      if (!state.matchdaySettings[id]) state.matchdaySettings[id] = { fitness: 100, form: "neutral" };
      state.matchdaySettings[id].fitness = val;
      renderGeneratorView();
    });
  });

  // Filter Buttons in Generator
  document.querySelectorAll("[data-filter-pos-gen]").forEach(btn => {
    const pos = btn.dataset.filterPosGen;
    const isActive = state.filterPosition === pos;
    btn.className = `px-3 py-1 rounded-lg text-xs font-bold transition-all ${
      isActive ? "bg-blue-600 text-white" : "bg-slate-800 text-slate-400 hover:text-slate-200"
    }`;
    btn.onclick = () => {
      state.filterPosition = pos;
      renderGeneratorView();
    };
  });
}

// ============================================================
// Interactive Pitch Rendering & Tactical View
// ============================================================
function renderPitch() {
  const pitchContainer = document.getElementById("soccer-pitch");
  if (!pitchContainer) return;

  const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
  const formations = getFormationsForSize(sizeKey);
  const formA = formations[state.formationTeamA] || formations[Object.keys(formations)[0]];
  const formB = formations[state.formationTeamB] || formations[Object.keys(formations)[0]];

  // Initialize slot assignments if missing or size changed
  if (!state.assignedSlotsA || state.assignedSlotsA.length !== state.activeTeamA.length) {
    state.assignedSlotsA = assignPlayersToFormation(state.activeTeamA, formA, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
  }
  if (!state.assignedSlotsB || state.assignedSlotsB.length !== state.activeTeamB.length) {
    state.assignedSlotsB = assignPlayersToFormation(state.activeTeamB, formB, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
  }

  // Clear existing player tokens and watermarks while keeping pitch markings
  pitchContainer.querySelectorAll(".player-token, .pitch-team-watermark").forEach(el => el.remove());

  // ── Team Side Watermark Badges ─────────────────────────────
  // Left Side Team (Team A / Voyagers)
  const isCustomA = state.teamAColor === "custom_voyagers";
  const watermarkLeft = document.createElement("div");
  watermarkLeft.className = `pitch-team-watermark left ${isCustomA ? "team-text-gold" : ""}`;
  const dotA = isCustomA
    ? `<span class="w-3.5 h-3.5 rounded-full inline-block bg-cover bg-center border border-amber-400 shadow-sm align-middle" style="background-image: url('assets/voyagers_custom_badge.png');"></span>`
    : `<span class="w-2.5 h-2.5 rounded-full inline-block jersey-${state.teamAColor}"></span>`;
  watermarkLeft.innerHTML = `${dotA} <span style="${isCustomA ? 'color: #fbbf24; text-shadow: 0 0 10px rgba(251, 191, 36, 0.7); font-weight: 900;' : ''}">${state.teamAName}</span>`;
  pitchContainer.appendChild(watermarkLeft);

  // Right Side Team (Team B / Boots & Beers)
  const isCustomB = state.teamBColor === "custom_boots";
  const watermarkRight = document.createElement("div");
  watermarkRight.className = `pitch-team-watermark right ${isCustomB ? "team-text-gold" : ""}`;
  const dotB = isCustomB
    ? `<span class="w-3.5 h-3.5 rounded-full inline-block bg-cover bg-center border border-amber-400 shadow-sm align-middle" style="background-image: url('assets/boots_custom_badge.png');"></span>`
    : `<span class="w-2.5 h-2.5 rounded-full inline-block jersey-${state.teamBColor}"></span>`;
  watermarkRight.innerHTML = `<span style="${isCustomB ? 'color: #fbbf24; text-shadow: 0 0 10px rgba(251, 191, 36, 0.7); font-weight: 900;' : ''}">${state.teamBName}</span> ${dotB}`;
  pitchContainer.appendChild(watermarkRight);

  // Render Team A (Left Half of Pitch: x: 0% -> 48%)
  state.assignedSlotsA.forEach(({ slot, player }) => {
    const posX = 4 + (slot.y / 100) * 42;
    const posY = slot.x;
    const token = createPlayerToken(player, "A", posX, posY, slot.label);
    pitchContainer.appendChild(token);
  });

  // Render Team B (Right Half of Pitch: x: 52% -> 96%)
  state.assignedSlotsB.forEach(({ slot, player }) => {
    const posX = 96 - (slot.y / 100) * 42;
    const posY = slot.x;
    const token = createPlayerToken(player, "B", posX, posY, slot.label);
    pitchContainer.appendChild(token);
  });
}

const JERSEY_COLOR_MAP = {
  blue: {
    bg: "linear-gradient(135deg, #2563eb, #1d4ed8)",
    shadow: "0 0 12px rgba(37, 99, 235, 0.7)",
    color: "#ffffff",
    border: "2px solid #ffffff"
  },
  red: {
    bg: "linear-gradient(135deg, #dc2626, #b91c1c)",
    shadow: "0 0 12px rgba(220, 38, 38, 0.7)",
    color: "#ffffff",
    border: "2px solid #ffffff"
  },
  yellow: {
    bg: "linear-gradient(135deg, #eab308, #ca8a04)",
    shadow: "0 0 12px rgba(234, 179, 8, 0.7)",
    color: "#1e1e1e",
    border: "2px solid #fef08a"
  },
  black: {
    bg: "linear-gradient(135deg, #1f2937, #111827)",
    shadow: "0 0 12px rgba(0, 0, 0, 0.8)",
    color: "#ffffff",
    border: "2px solid #6b7280"
  },
  white: {
    bg: "linear-gradient(135deg, #ffffff, #e2e8f0)",
    shadow: "0 0 12px rgba(255, 255, 255, 0.5)",
    color: "#0f172a",
    border: "2px solid #94a3b8"
  },
  custom_voyagers: {
    bg: "url('assets/voyagers_custom_badge.png') center/cover no-repeat",
    shadow: "0 0 14px rgba(245, 158, 11, 0.9)",
    color: "transparent",
    border: "2.5px solid #f59e0b"
  },
  custom_boots: {
    bg: "url('assets/boots_custom_badge.png') center/cover no-repeat",
    shadow: "0 0 14px rgba(217, 119, 6, 0.9)",
    color: "transparent",
    border: "2.5px solid #d97706"
  },
  gk: {
    bg: "linear-gradient(135deg, #059669, #047857)",
    shadow: "0 0 12px rgba(5, 150, 105, 0.8)",
    color: "#ffffff",
    border: "2px solid #ffffff"
  }
};

function createPlayerToken(player, team, posX, posY, slotLabel) {
  const token = document.createElement("div");
  const isSelected = state.selectedSwapPlayerId === player.id;
  const isGk = player.position === "GK" || slotLabel === "GK";

  const mSetting = state.matchdaySettings[player.id] || { fitness: 100, form: "neutral" };
  const effective = getEffectivePlayerStats(player, mSetting);

  token.className = `player-token ${isSelected ? "selected-swap" : ""}`;
  token.style.left = `${posX}%`;
  token.style.top  = `${posY}%`;
  token.dataset.playerId = player.id;
  token.dataset.team     = team;

  // First name display (up to 11 chars)
  const displayName = player.name.split(" ")[0].substring(0, 11);

  // Build jersey div with explicit team color class and inline style fallback
  const jersey = document.createElement("div");
  const color = team === "A" ? state.teamAColor : state.teamBColor;
  jersey.className = `token-jersey jersey-${color}`;

  const styleConfig = JERSEY_COLOR_MAP[color] || JERSEY_COLOR_MAP.blue;
  jersey.style.background = styleConfig.bg;
  jersey.style.boxShadow = styleConfig.shadow;
  jersey.style.color = styleConfig.color;
  jersey.style.border = styleConfig.border;

  // Name badge below jersey
  const nameBadge = document.createElement("div");
  nameBadge.className = "token-name-badge";
  nameBadge.textContent = displayName;

  token.appendChild(jersey);
  token.appendChild(nameBadge);

  // Player Swap click listener directly on token
  token.addEventListener("click", (e) => {
    e.stopPropagation();
    handlePlayerSwapClick(player, team);
  });

  return token;
}

function handlePlayerSwapClick(player, team) {
  if (!state.selectedSwapPlayerId) {
    // First click — select player
    state.selectedSwapPlayerId = player.id;
    state.selectedSwapTeam = team;
    const teamName = team === "A" ? state.teamAName : state.teamBName;
    showToast(`Selected ${player.name} (${teamName}). Click another player on either team to swap!`, "info");
    renderPitch();
    return;
  }

  // Second click on the exact same player — deselect
  if (state.selectedSwapPlayerId === player.id) {
    state.selectedSwapPlayerId = null;
    state.selectedSwapTeam = null;
    showToast("Deselected player.", "info");
    renderPitch();
    return;
  }

  const firstId   = state.selectedSwapPlayerId;
  const firstTeam = state.selectedSwapTeam;

  if (firstTeam === "A" && team === "A") {
    // ── WITHIN TEAM A POSITION SWAP ──────────────────────────────
    const idx1 = state.assignedSlotsA.findIndex(s => s.player.id === firstId);
    const idx2 = state.assignedSlotsA.findIndex(s => s.player.id === player.id);

    if (idx1 !== -1 && idx2 !== -1) {
      const p1 = state.assignedSlotsA[idx1].player;
      state.assignedSlotsA[idx1].player = state.assignedSlotsA[idx2].player;
      state.assignedSlotsA[idx2].player = p1;
      syncMatchdayPositions();
      showToast(`↕️ Position swap: ${state.assignedSlotsA[idx2].player.name} ↔ ${state.assignedSlotsA[idx1].player.name} (${state.teamAName})`, "success");
    }
  } else if (firstTeam === "B" && team === "B") {
    // ── WITHIN TEAM B POSITION SWAP ──────────────────────────────
    const idx1 = state.assignedSlotsB.findIndex(s => s.player.id === firstId);
    const idx2 = state.assignedSlotsB.findIndex(s => s.player.id === player.id);

    if (idx1 !== -1 && idx2 !== -1) {
      const p1 = state.assignedSlotsB[idx1].player;
      state.assignedSlotsB[idx1].player = state.assignedSlotsB[idx2].player;
      state.assignedSlotsB[idx2].player = p1;
      syncMatchdayPositions();
      showToast(`↕️ Position swap: ${state.assignedSlotsB[idx2].player.name} ↔ ${state.assignedSlotsB[idx1].player.name} (${state.teamBName})`, "success");
    }
  } else {
    // ── CROSS-TEAM SWAP (Team A <-> Team B) ──────────────────────
    const idxA = state.assignedSlotsA.findIndex(s => s.player.id === (firstTeam === "A" ? firstId : player.id));
    const idxB = state.assignedSlotsB.findIndex(s => s.player.id === (firstTeam === "B" ? firstId : player.id));

    if (idxA !== -1 && idxB !== -1) {
      const pA = state.assignedSlotsA[idxA].player;
      state.assignedSlotsA[idxA].player = state.assignedSlotsB[idxB].player;
      state.assignedSlotsB[idxB].player = pA;
      syncMatchdayPositions();
      showToast(`🔄 Swapped ${state.assignedSlotsA[idxA].player.name} (${state.teamAName}) ↔ ${state.assignedSlotsB[idxB].player.name} (${state.teamBName})`, "success");
    }
  }

  state.selectedSwapPlayerId = null;
  state.selectedSwapTeam = null;
  renderPitch();
  renderTeamComparison();
  renderSynergyBanner();
}

// ============================================================
// Side-by-Side FIFA Team Comparison Dashboard
// ============================================================
function renderTeamComparison() {
  const statsA = calculateTeamStats(state.activeTeamA, state.matchdaySettings, state.sectorWeights, true, state.gkMode);
  const statsB = calculateTeamStats(state.activeTeamB, state.matchdaySettings, state.sectorWeights, true, state.gkMode);

  // Team A Overviews
  document.getElementById("team-a-ovr-display").textContent = statsA.effectiveAvgOvr.toFixed(1);
  document.getElementById("team-b-ovr-display").textContent = statsB.effectiveAvgOvr.toFixed(1);

  // Synergy badges
  document.getElementById("team-a-synergy-badge").textContent = `⚡ ${statsA.synergyCount} Chemistry (${statsA.synergyBoost > 0 ? '+' + statsA.synergyBoost : '0'} OVR)`;
  document.getElementById("team-b-synergy-badge").textContent = `⚡ ${statsB.synergyCount} Chemistry (${statsB.synergyBoost > 0 ? '+' + statsB.synergyBoost : '0'} OVR)`;

  // Position breakdown tags
  const posTagA = document.getElementById("team-a-pos-summary");
  const posTagB = document.getElementById("team-b-pos-summary");
  if (posTagA && posTagB) {
    posTagA.innerHTML = `
      <span class="text-emerald-400 font-semibold">${statsA.positions.GK} GK</span> • 
      <span class="text-blue-400 font-semibold">${statsA.positions.DEF} DEF</span> • 
      <span class="text-amber-400 font-semibold">${statsA.positions.MID} MID</span> • 
      <span class="text-red-400 font-semibold">${statsA.positions.FWD} FWD</span>
    `;
    posTagB.innerHTML = `
      <span class="text-emerald-400 font-semibold">${statsB.positions.GK} GK</span> • 
      <span class="text-blue-400 font-semibold">${statsB.positions.DEF} DEF</span> • 
      <span class="text-amber-400 font-semibold">${statsB.positions.MID} MID</span> • 
      <span class="text-red-400 font-semibold">${statsB.positions.FWD} FWD</span>
    `;
  }

  // Stat comparison metrics (Primary Tactical Sectors First)
  const metrics = [
    { key: "attack", label: "⚔️ Attack (ATT)", a: statsA.attack, b: statsB.attack, highlight: true },
    { key: "midfield", label: "⚙️ Midfield (MID)", a: statsA.midfield, b: statsB.midfield, highlight: true },
    { key: "defense", label: "🛡️ Defense & GK (DEF)", a: statsA.defense, b: statsB.defense, highlight: true },
    { key: "pace", label: "Pace / Speed (PAC)", a: statsA.pace, b: statsB.pace },
    { key: "physical", label: "Physical / Stamina (PHY)", a: statsA.physical, b: statsB.physical },
    { key: "passing", label: "Passing & Vision (PAS)", a: statsA.passing, b: statsB.passing },
    { key: "goalkeeping", label: "🧤 GK Shot-Stopping", a: statsA.goalkeeping, b: statsB.goalkeeping }
  ];

  const statContainer = document.getElementById("team-comparison-bars");
  if (!statContainer) return;

  statContainer.innerHTML = metrics.map(m => {
    const diff = m.a - m.b;
    const winnerClassA = diff > 0 ? "font-bold text-blue-400" : "text-slate-300";
    const winnerClassB = diff < 0 ? "font-bold text-red-400" : "text-slate-300";
    const maxVal = Math.max(99, m.a, m.b);

    const widthA = Math.round((m.a / maxVal) * 100);
    const widthB = Math.round((m.b / maxVal) * 100);
    const isHighlight = m.highlight;
    const isExpanded = state.expandedMetrics.has(m.key);

    // Compute player contributions for Team A (using matchdayPosition and sectorWeights)
    const contribsA = state.activeTeamA.map(p => {
      const setting = state.matchdaySettings[p.id] || { fitness: 100, form: "neutral" };
      const score = getPlayerMetricScore(p, setting, m.key, state.sectorWeights, true);
      return { player: p, score };
    }).sort((x, y) => y.score - x.score);

    // Compute player contributions for Team B (using matchdayPosition and sectorWeights)
    const contribsB = state.activeTeamB.map(p => {
      const setting = state.matchdaySettings[p.id] || { fitness: 100, form: "neutral" };
      const score = getPlayerMetricScore(p, setting, m.key, state.sectorWeights, true);
      return { player: p, score };
    }).sort((x, y) => y.score - x.score);

    return `
      <div class="rounded-xl transition-all duration-150 ${isHighlight ? 'bg-slate-900/60 border border-slate-700/60 shadow-sm' : 'border border-slate-800/40 hover:bg-slate-900/30'}">
        <!-- Clickable Bar Row -->
        <div class="p-2 cursor-pointer select-none group" data-metric="${m.key}" title="Click to inspect each player's contribution">
          <div class="flex justify-between items-center text-xs font-semibold">
            <span class="${winnerClassA} text-sm font-mono">${m.a}</span>
            <div class="flex items-center gap-1.5">
              <span class="${isHighlight ? 'text-amber-300 font-bold' : 'text-slate-300 font-mono'} uppercase tracking-wider text-[11px] group-hover:text-white transition-colors">
                ${m.label}
              </span>
              <span class="text-[9px] px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-400 group-hover:bg-slate-700 group-hover:text-amber-300 transition-all font-mono flex items-center gap-0.5">
                <span>${isExpanded ? '▴' : '▾'}</span>
                <span>${isExpanded ? 'Hide' : 'Inspect'}</span>
              </span>
            </div>
            <span class="${winnerClassB} text-sm font-mono">${m.b}</span>
          </div>

          <div class="grid grid-cols-2 gap-1.5 h-2.5 bg-slate-950 rounded-full p-0.5 border border-slate-800 mt-1.5">
            <div class="flex justify-end bg-slate-900 rounded-l-full overflow-hidden">
              <div class="h-full bg-blue-500 rounded-full stat-bar-fill" style="width: ${widthA}%"></div>
            </div>
            <div class="flex justify-start bg-slate-900 rounded-r-full overflow-hidden">
              <div class="h-full bg-red-500 rounded-full stat-bar-fill" style="width: ${widthB}%"></div>
            </div>
          </div>
        </div>

        <!-- Expandable Player Breakdown Drawer -->
        <div class="${isExpanded ? '' : 'hidden'} px-3 pb-3 pt-1 border-t border-slate-800/60 bg-slate-950/80 rounded-b-xl space-y-2">
          <div class="flex items-center justify-between text-[10px] font-mono border-b border-slate-800/80 pb-1 pt-1">
            <span class="text-blue-400 font-bold flex items-center gap-1">🔵 ${state.teamAName}</span>
            <span class="text-[9px] text-slate-500 uppercase tracking-widest font-sans">Individual Contributions</span>
            <span class="text-red-400 font-bold flex items-center gap-1">${state.teamBName} 🔴</span>
          </div>

          <div class="grid grid-cols-2 gap-3 text-[11px]">
            <!-- Team A Contributors -->
            <div class="space-y-1">
              ${contribsA.map(item => {
                const activePos = item.player.matchdayPosition || item.player.position;
                return `
                  <div class="flex items-center justify-between py-0.5 px-1 rounded hover:bg-slate-900/80">
                    <div class="flex items-center gap-1.5 truncate pr-1">
                      <span class="px-1 py-0.2 rounded text-[9px] font-bold ${getPositionBadgeClass(activePos)}" title="On-pitch role: ${activePos}">${activePos}</span>
                      <span class="font-medium text-slate-200 truncate">${item.player.name}</span>
                    </div>
                    <div class="flex items-center gap-1.5 flex-shrink-0 font-mono">
                      <div class="w-8 bg-slate-800 h-1.5 rounded-full overflow-hidden hidden sm:block">
                        <div class="bg-blue-400 h-full rounded-full" style="width: ${Math.min(100, Math.round((item.score/99)*100))}%"></div>
                      </div>
                      <span class="font-bold text-blue-300 text-[11px] w-6 text-right">${item.score}</span>
                    </div>
                  </div>
                `;
              }).join("")}
            </div>

            <!-- Team B Contributors -->
            <div class="space-y-1">
              ${contribsB.map(item => {
                const activePos = item.player.matchdayPosition || item.player.position;
                return `
                  <div class="flex items-center justify-between py-0.5 px-1 rounded hover:bg-slate-900/80">
                    <div class="flex items-center gap-1.5 truncate pr-1">
                      <span class="px-1 py-0.2 rounded text-[9px] font-bold ${getPositionBadgeClass(activePos)}" title="On-pitch role: ${activePos}">${activePos}</span>
                      <span class="font-medium text-slate-200 truncate">${item.player.name}</span>
                    </div>
                    <div class="flex items-center gap-1.5 flex-shrink-0 font-mono">
                      <div class="w-8 bg-slate-800 h-1.5 rounded-full overflow-hidden hidden sm:block">
                        <div class="bg-red-400 h-full rounded-full" style="width: ${Math.min(100, Math.round((item.score/99)*100))}%"></div>
                      </div>
                      <span class="font-bold text-red-300 text-[11px] w-6 text-right">${item.score}</span>
                    </div>
                  </div>
                `;
              }).join("")}
            </div>
          </div>
        </div>
      </div>
    `;
  }).join("");

  // Attach click events for accordions
  statContainer.querySelectorAll("[data-metric]").forEach(el => {
    el.addEventListener("click", () => {
      const key = el.getAttribute("data-metric");
      if (state.expandedMetrics.has(key)) {
        state.expandedMetrics.delete(key);
      } else {
        state.expandedMetrics.add(key);
      }
      renderTeamComparison();
    });
  });

  renderTeamRosterList("team-a-roster-list", state.activeTeamA, "A");
  renderTeamRosterList("team-b-roster-list", state.activeTeamB, "B");
  renderMatchupAuditor();
  renderRotatingGkSchedule(statsA, statsB);
  renderJerseyAdvisory();
}

/**
 * Renders the Dynamic Rotating GK Schedule & Sector Variations card
 */
function renderRotatingGkSchedule(statsA, statsB) {
  const container = document.getElementById("rotating-gk-schedule-container");
  if (!container) return;

  if (state.gkMode !== "rotating" || !state.activeTeamA?.length || !state.activeTeamB?.length) {
    container.innerHTML = "";
    return;
  }

  const renderTeamSchedule = (teamName, teamColor, stats, borderClass, bgBadgeClass) => {
    const schedule = stats?.rotationSchedule || [];
    const ranges = stats?.sectorRanges || { attack: [stats.attack, stats.attack], midfield: [stats.midfield, stats.midfield], defense: [stats.defense, stats.defense] };

    return `
      <div class="glass-panel p-4 rounded-xl border ${borderClass} space-y-3 flex-1 flex flex-col justify-between">
        <div>
          <!-- Header -->
          <div class="flex items-center justify-between border-b border-slate-800 pb-2 mb-2.5">
            <div class="flex items-center gap-2">
              <span class="text-sm font-black ${teamColor}">${teamName}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${bgBadgeClass}">
                ${stats.hasPinnedGk ? "📌 Pinned Full-Match GK" : `🧤 ${stats.eligibleGkCount || schedule.length} Rotators`}
              </span>
            </div>
            <div class="text-right">
              <span class="text-[10px] text-slate-400 font-mono">Expected DEF:</span>
              <span class="text-xs font-black text-emerald-400 ml-1 font-mono">${stats.defense}</span>
            </div>
          </div>

          ${stats.hasNoEligibleGk ? `
            <div class="p-2 mb-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 flex items-center gap-1.5">
              <span>⚠️</span>
              <span>No players selected as willing GK. Best reflex defender assigned as emergency anchor.</span>
            </div>
          ` : ''}

          <!-- Turn-by-Turn Rotation Grid -->
          <div class="space-y-1.5">
            <div class="text-[10px] font-mono uppercase tracking-wider text-slate-400 flex justify-between px-1">
              <span>Turn / Rotation</span>
              <span>Active GK (Rating)</span>
              <span>Team ATT | MID | DEF</span>
            </div>
            ${schedule.map((turn) => `
              <div class="p-2 rounded-lg bg-slate-900/80 border border-slate-800/80 flex items-center justify-between text-xs hover:border-slate-700 transition-colors">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-black bg-slate-800 text-slate-300 font-mono">
                    #${turn.turnIndex}
                  </span>
                  <div class="truncate">
                    <span class="font-bold text-white">${turn.gkPlayerName}</span>
                    <span class="text-[10px] text-emerald-400 font-mono ml-1">(GK ${turn.gkRating})</span>
                  </div>
                </div>
                <div class="flex items-center gap-2 font-mono text-[11px] flex-shrink-0">
                  <span class="text-rose-300" title="Attack score during this rotation">${turn.turnAttack}</span>
                  <span class="text-slate-600">/</span>
                  <span class="text-amber-300" title="Midfield score during this rotation">${turn.turnMidfield}</span>
                  <span class="text-slate-600">/</span>
                  <span class="font-bold text-emerald-300" title="Defense score during this rotation">${turn.turnDefense}</span>
                </div>
              </div>
            `).join("")}
          </div>
        </div>

        <!-- Sector Dynamic Range Bounds -->
        <div class="mt-3 pt-2.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] font-mono text-slate-400">
          <span class="font-sans font-semibold text-slate-500">Sector Shift Ranges:</span>
          <div class="flex items-center gap-2">
            <span class="text-rose-400 font-bold" title="Attack dynamic range">⚔️ ${ranges.attack[0]} - ${ranges.attack[1]}</span>
            <span class="text-amber-400 font-bold" title="Midfield dynamic range">⚙️ ${ranges.midfield[0]} - ${ranges.midfield[1]}</span>
            <span class="text-emerald-400 font-bold" title="Defense dynamic range">🛡️ ${ranges.defense[0]} - ${ranges.defense[1]}</span>
          </div>
        </div>
      </div>
    `;
  };

  container.innerHTML = `
    <div class="glass-panel p-5 sm:p-6 rounded-2xl border border-indigo-500/30 bg-gradient-to-b from-slate-900/95 to-slate-950 shadow-2xl space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div class="flex items-center gap-2">
          <span class="text-xl">🔄</span>
          <div>
            <h3 class="text-sm sm:text-base font-black text-white tracking-tight">Dynamic Rotating GK Match Plan &amp; Lineup Shifts</h3>
            <p class="text-xs text-slate-400">Time-weighted balancing: As keepers rotate, outfield potentials and sector ratings shift dynamically.</p>
          </div>
        </div>
        <span class="px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 self-start sm:self-center">
          Active Mode: Rotating GK
        </span>
      </div>

      <div class="flex flex-col lg:flex-row gap-4">
        ${renderTeamSchedule(state.teamAName || "Voyagers", "text-blue-400", statsA, "border-blue-500/30", "bg-blue-500/20 text-blue-300 border border-blue-500/40")}
        ${renderTeamSchedule(state.teamBName || "Boots & Beers", "text-red-400", statsB, "border-red-500/30", "bg-red-500/20 text-red-300 border border-red-500/40")}
      </div>
    </div>
  `;
}

/**
 * Renders the AI Matchup Auditor & Scoreline Predictor Card below the team comparison.
 */
function renderMatchupAuditor() {
  const container = document.getElementById("matchup-auditor-container");
  if (!container) return;

  if (!state.activeTeamA || !state.activeTeamB || state.activeTeamA.length === 0 || state.activeTeamB.length === 0) {
    container.innerHTML = "";
    return;
  }

  const audit = auditTeamMatchup(
    state.activeTeamA,
    state.activeTeamB,
    state.leagueMatches,
    state.sectorWeights,
    state.matchdaySettings
  );

  if (!audit) {
    container.innerHTML = "";
    return;
  }

  const isBlowout = audit.status === "blowout_risk";
  const isGolden = audit.status === "golden_balance";

  container.innerHTML = `
    <div class="glass-panel p-5 sm:p-6 rounded-2xl border ${
      isGolden
        ? "border-emerald-500/40 bg-gradient-to-b from-slate-900/95 to-slate-950 shadow-emerald-500/10"
        : isBlowout
        ? "border-rose-500/50 bg-gradient-to-b from-rose-950/20 via-slate-900/95 to-slate-950 shadow-rose-500/10"
        : "border-amber-500/40 bg-gradient-to-b from-slate-900/95 to-slate-950 shadow-amber-500/10"
    } space-y-5 shadow-2xl transition-all">
      
      <!-- Top Header & Parity Gauge -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xl">🔮</span>
            <h3 class="text-base font-black text-white tracking-tight">AI Matchup Auditor &amp; Scoreline Predictor</h3>
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
              isGolden
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                : isBlowout
                ? "bg-rose-500/20 text-rose-300 border border-rose-500/40 animate-pulse"
                : "bg-amber-500/20 text-amber-300 border border-amber-500/40"
            }">
              ${audit.statusLabel}
            </span>
          </div>
          <p class="text-xs text-slate-400 mt-0.5">Historical Goal Pace • Sector Mismatch (ATT vs DEF) • Pairwise Finisher Balancing</p>
        </div>

        <!-- Parity Score Badge -->
        <div class="flex items-center gap-3">
          <div class="text-right">
            <div class="text-[10px] uppercase tracking-wider font-bold text-slate-400">Balance Parity Index</div>
            <div class="text-xl font-black font-mono ${
              isGolden ? "text-emerald-400" : isBlowout ? "text-rose-400" : "text-amber-400"
            }">
              ${audit.parityIndex}%
            </div>
          </div>
          <div class="w-12 h-12 rounded-2xl flex items-center justify-center font-black text-lg border ${
            isGolden
              ? "bg-emerald-950 border-emerald-500/50 text-emerald-300 shadow-lg shadow-emerald-500/20"
              : isBlowout
              ? "bg-rose-950 border-rose-500/50 text-rose-300 shadow-lg shadow-rose-500/20 animate-pulse"
              : "bg-amber-950 border-amber-500/50 text-amber-300 shadow-lg shadow-amber-500/20"
          }">
            ${audit.parityIndex >= 88 ? "🟢" : audit.parityIndex >= 72 ? "🟡" : "🔴"}
          </div>
        </div>
      </div>

      <!-- Centerpiece: Predicted Scoreline Card -->
      <div class="p-4 sm:p-5 rounded-xl bg-slate-950/80 border border-slate-800/90 flex flex-col md:flex-row items-center justify-between gap-4">
        
        <!-- Team A Predicted Threat -->
        <div class="flex items-center gap-3 flex-1">
          <div class="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-500/40 flex items-center justify-center font-black text-blue-300 text-lg flex-shrink-0">
            🔵
          </div>
          <div class="min-w-0">
            <div class="text-xs font-black text-blue-400 truncate">${state.teamAName || "Voyagers"}</div>
            <div class="text-[11px] font-mono text-slate-400">
              xG: <span class="font-bold text-white">${audit.xGA}</span> • <span class="text-blue-300 font-bold">${audit.threatShareA}% Firepower</span>
            </div>
          </div>
        </div>

        <!-- Center Scoreline Projection -->
        <div class="flex flex-col items-center justify-center px-6 py-2.5 rounded-xl bg-slate-900 border border-slate-700/80 min-w-[200px] shadow-inner text-center">
          <span class="text-[9px] uppercase tracking-widest font-black text-indigo-400">Expected Scoreline</span>
          <div class="text-2xl sm:text-3xl font-black text-white font-mono tracking-wider flex items-center gap-2 my-0.5">
            <span class="text-blue-400">${audit.scoreA}</span>
            <span class="text-slate-500 font-light">-</span>
            <span class="text-red-400">${audit.scoreB}</span>
          </div>
          <span class="text-[10px] text-slate-400 font-medium">
            ${audit.goalDelta === 0 ? "⚔️ Dead-Even Derby Projection" : audit.goalDelta > 0 ? `🔵 ${state.teamAName} +${Math.abs(audit.goalDelta)} xG Edge` : `🔴 ${state.teamBName} +${Math.abs(audit.goalDelta)} xG Edge`}
          </span>
        </div>

        <!-- Team B Predicted Threat -->
        <div class="flex items-center justify-end gap-3 flex-1 text-right">
          <div class="min-w-0">
            <div class="text-xs font-black text-red-400 truncate">${state.teamBName || "Boots & Beers"}</div>
            <div class="text-[11px] font-mono text-slate-400">
              <span class="text-red-300 font-bold">${audit.threatShareB}% Firepower</span> • xG: <span class="font-bold text-white">${audit.xGB}</span>
            </div>
          </div>
          <div class="w-10 h-10 rounded-xl bg-red-600/30 border border-red-500/40 flex items-center justify-center font-black text-red-300 text-lg flex-shrink-0">
            🔴
          </div>
        </div>

      </div>

      <!-- Parity Health Meter Bar -->
      <div class="space-y-1.5">
        <div class="flex justify-between text-[11px] font-mono text-slate-400">
          <span class="flex items-center gap-1 font-sans">
            <span>⚖️</span>
            <span class="font-semibold">Match Parity Health Meter:</span>
          </span>
          <span class="${isGolden ? "text-emerald-400" : isBlowout ? "text-rose-400" : "text-amber-400"} font-bold">
            ${audit.parityIndex}% ${isGolden ? "• Optimal Golden Parity" : isBlowout ? "• High Blowout Risk" : "• Playable Parity"}
          </span>
        </div>
        <div class="w-full h-2.5 bg-slate-950 rounded-full p-0.5 border border-slate-800 overflow-hidden">
          <div class="h-full rounded-full transition-all duration-500 ${
            isGolden
              ? "bg-gradient-to-r from-emerald-500 to-teal-400 shadow-sm shadow-emerald-500/50"
              : isBlowout
              ? "bg-gradient-to-r from-rose-500 to-red-600 shadow-sm shadow-rose-500/50 animate-pulse"
              : "bg-gradient-to-r from-amber-500 to-yellow-400 shadow-sm shadow-amber-500/50"
          }" style="width: ${audit.parityIndex}%"></div>
        </div>
      </div>

      <!-- Tactical Audit Observations (3-Column Grid) -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
        ${audit.tacticalObservations.map(obs => `
          <div class="p-3 rounded-xl bg-slate-950/60 border border-slate-800/80 space-y-1 hover:border-slate-700 transition-colors">
            <div class="flex items-center gap-1.5 text-[11px] font-black text-slate-300 uppercase tracking-wider">
              <span>${obs.icon}</span>
              <span>${obs.title}</span>
            </div>
            <p class="text-xs leading-relaxed text-slate-300 font-medium">${obs.text}</p>
          </div>
        `).join("")}
      </div>

      <!-- Micro-Swap Recommendation Banner (if available) -->
      ${audit.suggestedSwap ? `
        <div class="p-3.5 rounded-xl bg-gradient-to-r from-amber-950/60 via-slate-900 to-indigo-950/60 border border-amber-500/40 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-md">
          <div class="space-y-0.5 text-left">
            <div class="flex items-center gap-1.5 text-xs font-black text-amber-300 uppercase tracking-wider">
              <span>🔄</span>
              <span>Recommended 1-Player Balancing Micro-Swap</span>
            </div>
            <p class="text-xs text-slate-200">${audit.suggestedSwap.rationale}</p>
          </div>
          <button id="btn-apply-auditor-swap" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black transition-all shadow-md shadow-amber-500/20 whitespace-nowrap flex-shrink-0 flex items-center gap-1.5 hover:scale-105 active:scale-95 cursor-pointer">
            <span>Apply Micro-Swap</span>
            <span>➜</span>
          </button>
        </div>
      ` : ""}

    </div>
  `;

  // Attach event listener for the micro-swap button
  const swapBtn = document.getElementById("btn-apply-auditor-swap");
  if (swapBtn && audit.suggestedSwap) {
    swapBtn.addEventListener("click", () => {
      const { playerA, playerB } = audit.suggestedSwap;
      
      // Perform the swap in active teams
      const idxA = state.activeTeamA.findIndex(p => p.id === playerA.id);
      const idxB = state.activeTeamB.findIndex(p => p.id === playerB.id);

      if (idxA !== -1 && idxB !== -1) {
        state.activeTeamA[idxA] = playerB;
        state.activeTeamB[idxB] = playerA;

        // Re-slot into formations
        const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
        const formations = getFormationsForSize(sizeKey);
        const formA = formations[state.formationTeamA] || formations[Object.keys(formations)[0]];
        const formB = formations[state.formationTeamB] || formations[Object.keys(formations)[0]];

        state.assignedSlotsA = assignPlayersToFormation(state.activeTeamA, formA, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
        state.assignedSlotsB = assignPlayersToFormation(state.activeTeamB, formB, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
        syncMatchdayPositions();

        renderPitch();
        renderTeamComparison();
        showToast(`🔄 Applied micro-swap: ${playerA.name} ⇄ ${playerB.name} (Now ${audit.suggestedSwap.newParityIndex}% Parity)`, "success");
      }
    });
  }
}

/**
 * Renders the Dual-Window Jersey Rotation & Fatigue Advisory Card below the AI Matchup Auditor.
 */
function renderJerseyAdvisory() {
  const container = document.getElementById("jersey-advisory-container");
  if (!container) return;

  if (!state.activeTeamA || !state.activeTeamB || state.activeTeamA.length === 0 || state.activeTeamB.length === 0) {
    container.innerHTML = "";
    return;
  }

  const shortWindow = 2;
  const longWindow = 4;
  const jerseyAudit = auditJerseyBalance(
    state.activeTeamA,
    state.activeTeamB,
    state.leagueMatches
  );

  const rotationStats = computeJerseyRotationStats(state.leagueMatches);

  const { fatiguedInA, fatiguedInB, totalFatigued, jerseyParityIndex, bestSwap } = jerseyAudit;
  const isOptimal = totalFatigued === 0;
  const isHighRisk = jerseyParityIndex < 70;

  const teamAName = state.teamAName || "Voyagers";
  const teamBName = state.teamBName || "Boots & Beers";

  container.innerHTML = `
    <div class="glass-panel p-5 sm:p-6 rounded-2xl border ${
      isOptimal
        ? "border-cyan-500/40 bg-gradient-to-b from-slate-900/95 to-slate-950 shadow-cyan-500/10"
        : isHighRisk
        ? "border-amber-500/50 bg-gradient-to-b from-amber-950/20 via-slate-900/95 to-slate-950 shadow-amber-500/10"
        : "border-slate-800 bg-gradient-to-b from-slate-900/95 to-slate-950 shadow-indigo-500/10"
    } space-y-4 shadow-2xl transition-all">
      
      <!-- Top Header & Parity Gauge -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xl">🎽</span>
            <h3 class="text-base font-black text-white tracking-tight">Jersey Rotation &amp; Fatigue Advisory</h3>
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
              isOptimal
                ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                : isHighRisk
                ? "bg-amber-500/20 text-amber-300 border border-amber-500/40 animate-pulse"
                : "bg-indigo-500/20 text-indigo-300 border border-indigo-500/40"
            }">
              ${isOptimal ? "🟢 Perfect Rotation" : totalFatigued + " Player(s) Due for Switch"}
            </span>
          </div>
          <p class="text-xs text-slate-400 mt-0.5">Rule: Last 4 Matches • <strong class="text-rose-300">Priority 1</strong>: Streak &ge; 3 (Must Switch) • <strong class="text-amber-300">Priority 2</strong>: Streak == 2 (Recommend Switch)</p>
        </div>

        <!-- Jersey Parity Index Badge -->
        <div class="flex items-center gap-3">
          <div class="text-right">
            <div class="text-[10px] uppercase tracking-wider font-bold text-slate-400">Jersey Parity Index</div>
            <div class="text-xl font-black font-mono ${
              isOptimal ? "text-cyan-400" : isHighRisk ? "text-amber-400" : "text-indigo-400"
            }">
              ${jerseyParityIndex}%
            </div>
          </div>
          <div class="w-11 h-11 rounded-2xl flex items-center justify-center font-black text-base border ${
            isOptimal
              ? "bg-cyan-950 border-cyan-500/50 text-cyan-300 shadow-lg shadow-cyan-500/20"
              : isHighRisk
              ? "bg-amber-950 border-amber-500/50 text-amber-300 shadow-lg shadow-amber-500/20"
              : "bg-indigo-950 border-indigo-500/50 text-indigo-300 shadow-lg shadow-indigo-500/20"
          }">
            ${isOptimal ? "✨" : isHighRisk ? "⚠️" : "🔄"}
          </div>
        </div>
      </div>

      <!-- Active Lineup Jersey Fatigue Status (2-Column Grid) -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        
        <!-- Team A Jersey Status -->
        <div class="p-3.5 rounded-xl bg-slate-950/80 border border-blue-500/30 space-y-2">
          <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
            <span class="text-xs font-black text-blue-400 flex items-center gap-1.5">
              <span>🔵</span>
              <span>${teamAName}</span>
            </span>
            <span class="text-[10px] font-mono text-slate-400">${fatiguedInA.length} due for switch</span>
          </div>

          ${fatiguedInA.length > 0 ? `
            <div class="space-y-1.5">
              ${fatiguedInA.map(f => `
                <div class="flex items-center justify-between p-2 rounded-lg bg-slate-900 border ${f.stats.priority === 1 ? 'border-rose-500/50 bg-rose-950/10' : 'border-amber-500/30'} text-xs">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="font-bold text-white truncate">${f.player.name}</span>
                    <span class="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">${f.player.position}</span>
                    <span class="text-[9px] px-1.5 py-0.2 rounded font-black uppercase ${f.stats.priority === 1 ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}">
                      ${f.stats.priority === 1 ? '🚨 P1' : '⚠️ P2'}
                    </span>
                  </div>
                  <div class="flex items-center gap-1.5 flex-shrink-0 text-right">
                    <span class="text-[11px] font-medium ${f.stats.priority === 1 ? 'text-rose-400 font-bold' : 'text-amber-300'}">${f.reason}</span>
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">Due for Boots &amp; Beers</span>
                  </div>
                </div>
              `).join("")}
            </div>
          ` : `
            <div class="p-3 text-center text-xs text-slate-400 font-medium">
              🟢 No consecutive Voyagers streaks on this squad.
            </div>
          `}
        </div>

        <!-- Team B Jersey Status -->
        <div class="p-3.5 rounded-xl bg-slate-950/80 border border-red-500/30 space-y-2">
          <div class="flex items-center justify-between border-b border-slate-800 pb-1.5">
            <span class="text-xs font-black text-red-400 flex items-center gap-1.5">
              <span>🔴</span>
              <span>${teamBName}</span>
            </span>
            <span class="text-[10px] font-mono text-slate-400">${fatiguedInB.length} due for switch</span>
          </div>

          ${fatiguedInB.length > 0 ? `
            <div class="space-y-1.5">
              ${fatiguedInB.map(f => `
                <div class="flex items-center justify-between p-2 rounded-lg bg-slate-900 border ${f.stats.priority === 1 ? 'border-rose-500/50 bg-rose-950/10' : 'border-amber-500/30'} text-xs">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="font-bold text-white truncate">${f.player.name}</span>
                    <span class="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300">${f.player.position}</span>
                    <span class="text-[9px] px-1.5 py-0.2 rounded font-black uppercase ${f.stats.priority === 1 ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}">
                      ${f.stats.priority === 1 ? '🚨 P1' : '⚠️ P2'}
                    </span>
                  </div>
                  <div class="flex items-center gap-1.5 flex-shrink-0 text-right">
                    <span class="text-[11px] font-medium ${f.stats.priority === 1 ? 'text-rose-400 font-bold' : 'text-amber-300'}">${f.reason}</span>
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">Due for Voyagers</span>
                  </div>
                </div>
              `).join("")}
            </div>
          ` : `
            <div class="p-3 text-center text-xs text-slate-400 font-medium">
              🟢 No consecutive Boots &amp; Beers streaks on this squad.
            </div>
          `}
        </div>

      </div>

      <!-- Active Matchday Squad Fatigue Summary -->
      ${totalFatigued > 0 ? `
        <div class="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-black uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <span>📋</span>
              <span>Active Matchday Jersey Fatigue Summary</span>
            </span>
            <span class="text-[10px] text-slate-500 font-mono">${totalFatigued} active player(s) flagged</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
            ${[...fatiguedInA, ...fatiguedInB].sort((a, b) => a.stats.priority - b.stats.priority || b.stats.currentStreakCount - a.stats.currentStreakCount).map(f => {
              const top = f.stats;
              return `
                <div class="p-2.5 rounded-lg bg-slate-950 border ${top.priority === 1 ? 'border-rose-500/40 bg-rose-950/10' : 'border-amber-500/40 bg-amber-950/10'} space-y-1.5">
                  <div class="flex items-center justify-between">
                    <span class="font-bold text-white truncate">${f.player.name} (${f.player.position})</span>
                    <span class="text-[10px] px-1.5 py-0.2 rounded font-black ${top.priority === 1 ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}">
                      ${top.priority === 1 ? '🚨 P1' : '⚠️ P2'}
                    </span>
                  </div>
                  <div class="text-[10px] text-slate-400 font-mono">
                    Streak: <span class="font-bold text-slate-200">${top.currentStreakCount}x in ${top.currentStreakTeam === 'A' ? 'Voyagers' : 'Boots & Beers'}</span>
                  </div>
                  <div class="text-[10px] font-semibold ${top.recommendedTeam === 'B' ? 'text-amber-300' : 'text-blue-300'} truncate" title="${top.recommendation}">
                    ${top.recommendation}
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        </div>
      ` : `
        <div class="p-3 rounded-xl bg-slate-900/40 border border-slate-800/80 text-center text-xs text-slate-400 font-medium">
          🟢 All active players in this match have balanced jersey rotation.
        </div>
      `}

      <!-- Advisory 1-to-1 Balanced Swap Recommendation Banner (Non-intrusive) -->
      ${bestSwap ? `
        <div class="p-3.5 rounded-xl bg-gradient-to-r from-cyan-950/60 via-slate-900 to-indigo-950/60 border border-cyan-500/40 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-md">
          <div class="space-y-0.5 text-left">
            <div class="flex items-center gap-1.5 text-xs font-black text-cyan-300 uppercase tracking-wider">
              <span>💡</span>
              <span>Advisory 1-to-1 Jersey Balance Swap</span>
            </div>
            <p class="text-xs text-slate-200 font-medium">${bestSwap.rationale}</p>
            <p class="text-[11px] text-slate-400">Position Match: <span class="text-emerald-400 font-bold">${bestSwap.posMatch ? "Exact Match" : "Compatible"}</span> • Skill Delta: <span class="text-slate-200 font-bold">${bestSwap.ovrDiff} OVR</span> • Resolves streaks for both players without altering team balance.</p>
          </div>
          <button id="btn-apply-jersey-swap" class="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black transition-all shadow-md shadow-cyan-500/20 whitespace-nowrap flex-shrink-0 flex items-center gap-1.5 hover:scale-105 active:scale-95 cursor-pointer">
            <span>Apply Jersey Swap</span>
            <span>➜</span>
          </button>
        </div>
      ` : ""}

    </div>
  `;

  // Attach event listener for the jersey swap button
  const jerseySwapBtn = document.getElementById("btn-apply-jersey-swap");
  if (jerseySwapBtn && bestSwap) {
    jerseySwapBtn.addEventListener("click", () => {
      const { playerA, playerB } = bestSwap;

      const idxA = state.activeTeamA.findIndex(p => p.id === playerA.id);
      const idxB = state.activeTeamB.findIndex(p => p.id === playerB.id);

      if (idxA !== -1 && idxB !== -1) {
        state.activeTeamA[idxA] = playerB;
        state.activeTeamB[idxB] = playerA;

        const sizeKey = `${state.targetTeamSize}v${state.targetTeamSize}`;
        const formations = getFormationsForSize(sizeKey);
        const formA = formations[state.formationTeamA] || formations[Object.keys(formations)[0]];
        const formB = formations[state.formationTeamB] || formations[Object.keys(formations)[0]];

        state.assignedSlotsA = assignPlayersToFormation(state.activeTeamA, formA, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
        state.assignedSlotsB = assignPlayersToFormation(state.activeTeamB, formB, state.aiConstraints?.pinnedPositions, state.matchdaySettings);
        syncMatchdayPositions();

        renderPitch();
        renderTeamComparison();
        showToast(`🎽 Applied jersey balance swap: ${playerA.name} ⇄ ${playerB.name}`, "success");
      }
    });
  }
}

function renderTeamRosterList(elementId, players, teamTag) {
  const container = document.getElementById(elementId);
  if (!container) return;

  const jerseyStats = computeJerseyRotationStats(state.leagueMatches);

  const sorted = [...players].sort((a, b) => {
    const posOrder = { GK: 1, DEF: 2, MID: 3, FWD: 4 };
    const posA = a.matchdayPosition || a.position;
    const posB = b.matchdayPosition || b.position;
    return (posOrder[posA] || 5) - (posOrder[posB] || 5) || b.ovr - a.ovr;
  });

  container.innerHTML = sorted.map(p => {
    const mSetting = state.matchdaySettings[p.id] || { fitness: 100, form: "neutral" };
    const eff = getEffectivePlayerStats(p, mSetting);
    const activePos = p.matchdayPosition || p.position;
    const roleTag = p.matchdayRole ? `<span class="text-[9px] font-mono text-slate-400">(${p.matchdayRole})</span>` : "";

    const key = (p.name || "").trim().toLowerCase();
    const jStat = jerseyStats.playerJerseyStats[key];
    let jerseyPill = "";
    if (jStat && jStat.currentStreakCount >= 2) {
      if (teamTag === "A" && jStat.currentStreakTeam === "A") {
        if (jStat.priority === 1) {
          jerseyPill = `<span class="text-[9px] px-1 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold" title="Priority 1: ${jStat.currentStreakCount}x consecutive matches in Voyagers (Must switch)">🎽 P1: ${jStat.currentStreakCount}x Voyagers</span>`;
        } else {
          jerseyPill = `<span class="text-[9px] px-1 py-0.2 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30" title="Priority 2: 2x consecutive matches in Voyagers (Recommend switch)">🎽 P2: 2x Voyagers</span>`;
        }
      } else if (teamTag === "B" && jStat.currentStreakTeam === "B") {
        if (jStat.priority === 1) {
          jerseyPill = `<span class="text-[9px] px-1 py-0.2 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold" title="Priority 1: ${jStat.currentStreakCount}x consecutive matches in Boots & Beers (Must switch)">🎽 P1: ${jStat.currentStreakCount}x Boots &amp; Beers</span>`;
        } else {
          jerseyPill = `<span class="text-[9px] px-1 py-0.2 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30" title="Priority 2: 2x consecutive matches in Boots & Beers (Recommend switch)">🎽 P2: 2x Boots &amp; Beers</span>`;
        }
      }
    }

    return `
      <div class="flex items-center justify-between p-2 rounded-lg glass-card border border-slate-800 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${getPositionBadgeClass(activePos)}" title="On-pitch active position: ${activePos} (Natural: ${p.position})">
            ${activePos}
          </span>
          <span class="font-bold text-white truncate">${p.name}</span>
          ${roleTag}
          ${jerseyPill}
          <span class="text-[10px]">${eff.formMod.icon}</span>
        </div>
        <div class="flex items-center gap-1.5 flex-shrink-0">
          <span class="font-mono text-[10px] text-slate-400">🔋${mSetting.fitness}%</span>
          <span class="px-1.5 py-0.5 rounded font-black text-xs ${getFifaCardTierClass(eff.effectiveOvr)}">
            ${eff.effectiveOvr}
          </span>
        </div>
      </div>
    `;
  }).join("");
}

// ============================================================
// Player Roster Database View
// ============================================================
function setupRosterEvents() {
  document.getElementById("btn-add-player")?.addEventListener("click", () => openPlayerModal());

  const btnCards = document.getElementById("btn-roster-view-cards");
  const btnPotentials = document.getElementById("btn-roster-view-potentials");
  const btnRankings = document.getElementById("btn-roster-view-rankings");
  const cardsContainer = document.getElementById("roster-cards-container");
  const potentialsContainer = document.getElementById("roster-potentials-container");
  const rankingsContainer = document.getElementById("roster-rankings-container");

  const setRosterSubTab = (mode) => {
    state.rosterViewMode = mode;
    const activeCls = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all bg-blue-600 text-white shadow-md shadow-blue-600/30 flex items-center gap-1.5";
    const idleCls = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all bg-transparent text-slate-400 hover:text-white flex items-center gap-1.5";
    if (btnCards) btnCards.className = mode === "cards" ? activeCls : idleCls;
    if (btnPotentials) btnPotentials.className = mode === "potentials" ? activeCls : idleCls;
    if (btnRankings) btnRankings.className = mode === "rankings" ? activeCls : idleCls;
    cardsContainer?.classList.toggle("hidden", mode !== "cards");
    potentialsContainer?.classList.toggle("hidden", mode !== "potentials");
    rankingsContainer?.classList.toggle("hidden", mode !== "rankings");
    renderRosterView();
  };

  btnCards?.addEventListener("click", () => setRosterSubTab("cards"));
  btnPotentials?.addEventListener("click", () => setRosterSubTab("potentials"));
  btnRankings?.addEventListener("click", () => setRosterSubTab("rankings"));

  const btnWinAll = document.getElementById("btn-ranking-window-all");
  const btnWinLast8 = document.getElementById("btn-ranking-window-last8");
  const updateWindowBtns = () => {
    const activeW = "px-2.5 py-1 rounded-md text-[11px] font-bold bg-amber-600 text-white transition-all";
    const idleW = "px-2.5 py-1 rounded-md text-[11px] font-bold text-slate-400 hover:text-white transition-all";
    if (btnWinAll) btnWinAll.className = state.rankingWindow === "all" ? activeW : idleW;
    if (btnWinLast8) btnWinLast8.className = state.rankingWindow === "last8" ? activeW : idleW;
  };
  btnWinAll?.addEventListener("click", () => {
    state.rankingWindow = "all";
    updateWindowBtns();
    renderRosterView();
  });
  btnWinLast8?.addEventListener("click", () => {
    state.rankingWindow = "last8";
    updateWindowBtns();
    renderRosterView();
  });

  document.getElementById("roster-search-input")?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value.toLowerCase().trim();
    renderRosterView();
  });

  document.getElementById("roster-sort-select")?.addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    renderRosterView();
  });

  document.querySelectorAll("[data-filter-pos]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.filterPosition = btn.dataset.filterPos;
      document.querySelectorAll("[data-filter-pos]").forEach(b => {
        const active = b.dataset.filterPos === state.filterPosition;
        b.className = `px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
          active ? "bg-blue-600 text-white shadow-md shadow-blue-600/30" : "bg-slate-800 text-slate-400 hover:text-white"
        }`;
      });
      renderRosterView();
    });
  });
}

function renderPlayerRankingsView(filteredPlayers) {
  const podiumsEl = document.getElementById("roster-rankings-podiums");
  const tbodyEl = document.getElementById("roster-rankings-table-body");
  const metaEl = document.getElementById("roster-rankings-meta");
  const qualBadgeEl = document.getElementById("roster-rankings-qual-badge");
  if (!podiumsEl || !tbodyEl) return;

  const matches = state.leagueMatches || [];
  const windowMatches = state.rankingWindow === "last8" ? 8 : null;

  // Compute positional podiums from the full roster so Top ATT / MID / DEF always show qualified regulars (>= 50% matches)
  const allResult = computePositionPlayerRankings(db.getAll(), matches, { windowMatches });
  const filteredResult = computePositionPlayerRankings(filteredPlayers, matches, { windowMatches });
  const qualThresh = allResult.qualificationThreshold;

  if (qualBadgeEl) {
    qualBadgeEl.textContent = `Qualified: ≥ ${qualThresh}M (50%)`;
  }
  if (metaEl) {
    const windowLabel = windowMatches ? `Last ${allResult.analyzedMatchCount} Matches` : `All ${allResult.analyzedMatchCount} Matches`;
    metaEl.textContent = `${windowLabel} • Qualified: ≥ ${qualThresh}M • Avg: ${allResult.leagueAvgGF} GF / ${allResult.leagueAvgGA} GA`;
  }

  const medals = ["🥇", "🥈", "🥉"];
  const renderPodiumCard = (title, icon, accentBorder, accentText, list, metricFn) => {
    const rowsHtml = list.length > 0
      ? list.map((p, idx) => `
          <div class="flex items-center justify-between px-3.5 py-2.5 hover:bg-slate-900/60 transition-colors">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="text-sm">${medals[idx] || `#${idx + 1}`}</span>
              <div class="min-w-0">
                <div class="font-bold text-white text-xs truncate">${p.name}</div>
                <div class="text-[10px] text-slate-400 font-mono">${p.matches}M • ${p.wins}W-${p.draws}D-${p.losses}L • ${metricFn(p)}</div>
              </div>
            </div>
            <div class="text-right flex-shrink-0">
              <span class="px-2 py-0.5 rounded-md text-xs font-black font-mono bg-slate-950 border ${accentBorder} ${accentText}">${p.rankScore.toFixed(1)}</span>
            </div>
          </div>
        `).join("")
      : `<div class="px-4 py-6 text-center text-[11px] text-slate-500">No players with ≥ ${qualThresh}M yet.</div>`;

    return `
      <div class="glass-panel rounded-2xl border ${accentBorder} shadow-xl overflow-hidden flex flex-col">
        <div class="px-4 py-2.5 border-b border-slate-800/80 bg-slate-900/70 flex items-center justify-between">
          <span class="text-xs font-black uppercase tracking-wider ${accentText} flex items-center gap-1.5">
            <span>${icon}</span><span>${title}</span>
          </span>
          <span class="text-[10px] font-mono text-slate-500">Top 3 (≥${qualThresh}M)</span>
        </div>
        <div class="divide-y divide-slate-800/60">${rowsHtml}</div>
      </div>
    `;
  };

  podiumsEl.innerHTML = [
    renderPodiumCard("Top Attackers (FWD)", "⚔️", "border-red-500/30", "text-red-400", allResult.topAttackers, p => `${p.goals}G (${p.goalsPerMatch}/M)`),
    renderPodiumCard("Top Midfielders (MID)", "⚙️", "border-amber-500/30", "text-amber-400", allResult.topMidfielders, p => `GD ${p.gdPerMatch > 0 ? "+" : ""}${p.gdPerMatch}/M`),
    renderPodiumCard("Top Defenders (DEF)", "🛡️", "border-blue-500/30", "text-blue-400", allResult.topDefenders, p => `${p.gaPerMatch} GA/M`)
  ].join("");

  if (filteredResult.rankings.length === 0) {
    tbodyEl.innerHTML = `<tr><td colspan="9" class="py-8 text-center text-slate-500 text-xs">No players match your current filter.</td></tr>`;
    return;
  }

  const renderRow = (p, rankNum) => {
    const isQualified = p.isQualified;
    const rankLabel = isQualified ? (rankNum <= 3 ? medals[rankNum - 1] : `#${rankNum}`) : "—";
    const scoreBadge = p.rankScore !== null
      ? `<span class="px-2 py-0.5 rounded-md font-mono font-black text-xs ${isQualified ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30' : 'bg-slate-800/80 text-slate-300 border border-slate-700'}">${p.rankScore.toFixed(1)}</span>
         <span class="block text-[9px] font-mono mt-0.5 ${p.rankDeltaVsOvr >= 0 ? 'text-emerald-400' : 'text-rose-400'}">${p.rankDeltaVsOvr >= 0 ? '+' : ''}${p.rankDeltaVsOvr} vs OVR</span>`
      : `<span class="text-[10px] text-slate-500 font-mono">0M</span>`;
    const gdColor = p.gdPerMatch > 0 ? "text-emerald-400" : p.gdPerMatch < 0 ? "text-rose-400" : "text-slate-400";
    const underdogText = p.adverseMatches > 0 ? `${p.adverseWins}W/${p.adverseMatches}M` : "—";

    return `
      <tr class="hover:bg-slate-900/50 transition-colors ${isQualified ? '' : 'opacity-65'}">
        <td class="py-2.5 px-3 font-mono font-bold text-slate-300">${rankLabel}</td>
        <td class="py-2.5 px-3">
          <div class="flex items-center gap-2">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${getPositionBadgeClass(p.position)}">${p.position}</span>
            <span class="font-bold text-white">${p.name}</span>
            <span class="text-[10px] font-mono text-slate-500">OVR ${p.ovr}</span>
          </div>
        </td>
        <td class="py-2.5 px-3 text-center">${scoreBadge}</td>
        <td class="py-2.5 px-3 text-center font-mono text-slate-200">${p.matches}</td>
        <td class="py-2.5 px-3 text-center font-mono text-slate-300">${p.matches > 0 ? `${p.wins}-${p.draws}-${p.losses} <span class="text-slate-500">(${p.winRate}%)</span>` : "—"}</td>
        <td class="py-2.5 px-3 text-center font-mono text-slate-200">${p.matches > 0 ? `${p.goals} <span class="text-slate-500">(${p.goalsPerMatch})</span>` : "—"}</td>
        <td class="py-2.5 px-3 text-center font-mono text-slate-300">${p.matches > 0 ? `${p.gfPerMatch} / ${p.gaPerMatch}` : "—"}</td>
        <td class="py-2.5 px-3 text-center font-mono font-bold ${gdColor}">${p.matches > 0 ? `${p.gdPerMatch > 0 ? '+' : ''}${p.gdPerMatch}` : "—"}</td>
        <td class="py-2.5 px-3 text-center font-mono text-slate-400">${underdogText}</td>
      </tr>
    `;
  };

  const rows = [];
  if (filteredResult.qualifiedRankings.length > 0) {
    rows.push(`
      <tr class="bg-emerald-950/25 border-b border-emerald-500/20">
        <td colspan="9" class="py-1.5 px-3 text-[10px] font-black uppercase tracking-wider text-emerald-300">
          ✓ Qualified Players (≥ ${qualThresh} Matches • ${filteredResult.qualifiedRankings.length})
        </td>
      </tr>
    `);
    filteredResult.qualifiedRankings.forEach((p, idx) => rows.push(renderRow(p, idx + 1)));
  }

  if (filteredResult.limitedRankings.length > 0) {
    rows.push(`
      <tr class="bg-slate-900/90 border-y border-slate-700/80">
        <td colspan="9" class="py-1.5 px-3 text-[10px] font-black uppercase tracking-wider text-slate-400">
          ⏳ Not Enough Matches (&lt; ${qualThresh} Matches • ${filteredResult.limitedRankings.length})
        </td>
      </tr>
    `);
    filteredResult.limitedRankings.forEach(p => rows.push(renderRow(p, 0)));
  }

  tbodyEl.innerHTML = rows.join("");
}

function renderRosterView() {
  let players = db.getAll();

  if (state.searchQuery) {
    players = players.filter(p => 
      p.name.toLowerCase().includes(state.searchQuery) ||
      (p.notes && p.notes.toLowerCase().includes(state.searchQuery))
    );
  }

  if (state.filterPosition !== "ALL") {
    players = players.filter(p => p.position === state.filterPosition);
  }

  const totalCountEl = document.getElementById("roster-total-count");
  if (totalCountEl) totalCountEl.textContent = `${players.length} Players`;

  // Always keep sector potentials & player rankings synchronized
  renderSectorPotentialTables(players);
  renderPlayerRankingsView(players);

  const cardsContainer = document.getElementById("roster-cards-container");
  const potentialsContainer = document.getElementById("roster-potentials-container");
  const rankingsContainer = document.getElementById("roster-rankings-container");

  cardsContainer?.classList.toggle("hidden", state.rosterViewMode !== "cards");
  potentialsContainer?.classList.toggle("hidden", state.rosterViewMode !== "potentials");
  rankingsContainer?.classList.toggle("hidden", state.rosterViewMode !== "rankings");

  if (!cardsContainer) return;

  players.sort((a, b) => {
    switch (state.sortBy) {
      case "ovr_asc": return a.ovr - b.ovr;
      case "name_asc": return a.name.localeCompare(b.name);
      case "pac_desc": return (b.attributes?.pac || 0) - (a.attributes?.pac || 0);
      case "def_desc": return (b.attributes?.def || 0) - (a.attributes?.def || 0);
      case "sho_desc": return (b.attributes?.sho || 0) - (a.attributes?.sho || 0);
      case "ovr_desc":
      default:
        return b.ovr - a.ovr;
    }
  });

  if (players.length === 0) {
    cardsContainer.innerHTML = `
      <div class="col-span-full py-16 text-center text-slate-400">
        <p class="text-base font-semibold">No players match your search or filter.</p>
        <button id="btn-add-player-empty-roster" class="mt-4 px-4 py-2 bg-blue-600 text-white text-sm font-bold rounded-lg shadow-lg">
          + Add New Player
        </button>
      </div>
    `;
    document.getElementById("btn-add-player-empty-roster")?.addEventListener("click", () => openPlayerModal());
    return;
  }

    cardsContainer.innerHTML = players.map(p => {
    const cardClass = getFifaCardTierClass(p.ovr);
    const a = p.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70 };
    
    // Form Trajectory (Option 3 Step Mountain)
    const trajectory = computePlayerFormTrajectory(p.name, state.leagueMatches);
    const miniSparkline = generateMiniSparklineSvg(trajectory);
    const momentumBadge = trajectory && trajectory.totalMatches > 0
      ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold font-mono ${
          trajectory.currentMomentum > 0 
            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' 
            : trajectory.currentMomentum < 0 
            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' 
            : 'bg-slate-800 text-slate-400 border border-slate-700'
        }" title="Form Net Momentum: ${trajectory.currentMomentum > 0 ? '+' + trajectory.currentMomentum : trajectory.currentMomentum} (${trajectory.wins}W - ${trajectory.draws}D - ${trajectory.losses}L)">📈 ${trajectory.currentMomentum > 0 ? '+' + trajectory.currentMomentum : trajectory.currentMomentum}</span>`
      : `<span class="text-[9px] text-slate-500 font-mono">0 Matches</span>`;

    const recentPills = trajectory && trajectory.history.length > 0
      ? trajectory.history.slice(-4).map(h => `<span class="px-1 py-0.2 rounded text-[9px] font-bold ${
          h.outcome === 'W' 
            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' 
            : h.outcome === 'D' 
            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' 
            : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
        }">${h.outcome}</span>`).join(" ")
      : "";

    // Chemistry names
    const partnerNames = (p.chemistryPartners || [])
      .map(id => db.getById(id)?.name || id)
      .join(", ");

    return `
      <div class="glass-panel p-4 rounded-2xl border border-slate-800 hover:border-slate-600 transition-all group flex flex-col justify-between">
        <div>
          <!-- Header info -->
          <div class="flex items-start justify-between">
            <div class="flex items-center gap-3">
              <div class="w-12 h-12 rounded-xl flex items-center justify-center font-black text-lg ${cardClass} shadow-md cursor-pointer" data-open-dossier="${p.id}" title="Click to view full player dossier &amp; form trajectory">
                ${p.ovr}
              </div>
              <div>
                <h4 class="font-bold text-white text-base leading-tight group-hover:text-sky-400 transition-colors cursor-pointer flex items-center gap-1.5" data-open-dossier="${p.id}" title="Click to inspect player dossier">
                  <span>${p.name}</span>
                  <span class="text-[10px] text-sky-400 opacity-0 group-hover:opacity-100 transition-opacity">🔍</span>
                </h4>
                <div class="flex items-center gap-1.5 mt-1">
                  <span class="px-2 py-0.5 rounded text-[10px] font-bold ${getPositionBadgeClass(p.position)}">
                    ${p.position}
                  </span>
                  ${p.secondaryPosition && p.secondaryPosition !== p.position ? `
                    <span class="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-slate-800 text-slate-400">
                      SEC: ${p.secondaryPosition}
                    </span>
                  ` : ''}
                  <span class="text-[10px] text-slate-400 font-mono">🦶 ${p.preferredFoot || 'Right'}</span>
                </div>
              </div>
            </div>
            
            <!-- Actions -->
            <div class="flex items-center gap-1 opacity-80 group-hover:opacity-100 transition-opacity">
              <button class="p-1.5 hover:bg-sky-500/20 rounded-lg text-slate-400 hover:text-sky-300 transition-colors" title="Inspect Form Dossier" data-open-dossier="${p.id}">
                📈
              </button>
              <button class="p-1.5 hover:bg-indigo-500/20 rounded-lg text-slate-400 hover:text-indigo-300 transition-colors" title="Copy as New Player" data-copy-player="${p.id}">
                📋
              </button>
              <button class="p-1.5 hover:bg-slate-700/80 rounded-lg text-slate-400 hover:text-white transition-colors" title="Edit" data-edit-player="${p.id}">
                ✏️
              </button>
              <button class="p-1.5 hover:bg-red-500/20 rounded-lg text-slate-400 hover:text-red-400 transition-colors" title="Delete" data-delete-player="${p.id}">
                🗑️
              </button>
            </div>
          </div>

          <!-- Chemistry Duos tag if present -->
          ${partnerNames ? `
            <div class="mt-2 text-[10px] text-amber-300/90 font-medium flex items-center gap-1 truncate" title="Chemistry: ${partnerNames}">
              <span>⚡ Chemistry Duos:</span>
              <span class="text-slate-300 font-semibold truncate">${partnerNames}</span>
            </div>
          ` : ''}

          <!-- FIFA Attribute Hexagon / 6-stat grid -->
          <div class="grid grid-cols-6 gap-1 mt-3 p-2 bg-slate-900/80 rounded-xl border border-slate-800 text-center font-mono">
            <div><div class="text-[9px] text-slate-400 font-bold">PAC</div><div class="text-xs font-black text-white">${a.pac}</div></div>
            <div><div class="text-[9px] text-slate-400 font-bold">SHO</div><div class="text-xs font-black text-white">${a.sho}</div></div>
            <div><div class="text-[9px] text-slate-400 font-bold">PAS</div><div class="text-xs font-black text-white">${a.pas}</div></div>
            <div><div class="text-[9px] text-slate-400 font-bold">DRI</div><div class="text-xs font-black text-white">${a.dri}</div></div>
            <div><div class="text-[9px] text-slate-400 font-bold">DEF</div><div class="text-xs font-black text-white">${a.def}</div></div>
            <div><div class="text-[9px] text-slate-400 font-bold">PHY</div><div class="text-xs font-black text-white">${a.phy}</div></div>
          </div>

          <!-- Form Step Mountain Mini Sparkline Ribbon -->
          <div class="mt-3 pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 flex-wrap">
              ${momentumBadge}
              ${miniSparkline}
              <div class="hidden sm:flex items-center gap-0.5">${recentPills}</div>
            </div>
            <button class="px-2 py-1 rounded-lg bg-sky-500/10 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 hover:text-white text-[11px] font-bold transition-all flex items-center gap-1 flex-shrink-0" data-open-dossier="${p.id}" title="Inspect Form Trajectory">
              <span>📈 Dossier</span>
            </button>
          </div>

          ${p.notes ? `
            <p class="text-xs text-slate-400 italic mt-2.5 truncate" title="${p.notes}">
              💬 "${p.notes}"
            </p>
          ` : ''}
        </div>
      </div>
    `;
  }).join("");

  cardsContainer.querySelectorAll("[data-open-dossier]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openPlayerDossier(btn.dataset.openDossier);
    });
  });

  cardsContainer.querySelectorAll("[data-copy-player]").forEach(btn => {
    btn.addEventListener("click", () => openPlayerModal(null, btn.dataset.copyPlayer));
  });

  cardsContainer.querySelectorAll("[data-edit-player]").forEach(btn => {
    btn.addEventListener("click", () => openPlayerModal(btn.dataset.editPlayer));
  });

  cardsContainer.querySelectorAll("[data-delete-player]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.deletePlayer;
      const player = db.getById(id);
      if (confirm(`Are you sure you want to delete ${player ? player.name : "this player"}?`)) {
        db.deletePlayer(id);
        state.selectedPlayerIds.delete(id);
        renderRosterView();
        showToast("Player deleted successfully.", "info");
      }
    });
  });
}

function calculateSectorAttributePotential(player, sectorKey, sectorWeights) {
  const a = player.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70, gk: 50 };
  const sw = sectorWeights || DEFAULT_SECTOR_WEIGHTS;
  const aw = sw[sectorKey]?.attributes || {};

  const raw = (a.pac || 0) * (aw.pac || 0) +
              (a.sho || 0) * (aw.sho || 0) +
              (a.pas || 0) * (aw.pas || 0) +
              (a.dri || 0) * (aw.dri || 0) +
              (a.def || 0) * (aw.def || 0) +
              (a.phy || 0) * (aw.phy || 0);

  return Math.round(raw);
}

function renderSectorPotentialTables(players) {
  const attackContainer = document.getElementById("roster-attack-table-card");
  const midfieldContainer = document.getElementById("roster-midfield-table-card");
  const defenseContainer = document.getElementById("roster-defense-table-card");

  if (!attackContainer || !midfieldContainer || !defenseContainer) return;

  const sectors = [
    {
      key: "attack",
      container: attackContainer,
      title: "Attack Potential",
      icon: "⚔️",
      headerColor: "from-red-950/50 via-red-900/30 to-slate-900/80 border-red-500/30 text-red-400",
      badgeColor: "bg-red-950/80 text-red-300 border-red-500/40",
      topBadgeColor: "bg-red-600 text-white shadow-red-600/40",
      statsSubtitle: () => {
        const aw = state.sectorWeights.attack?.attributes || {};
        return `Weights: SHO (${aw.sho ?? 0.4}) · DRI (${aw.dri ?? 0.3}) · PAC (${aw.pac ?? 0.3})`;
      },
      getKeyStats: (p) => {
        const a = p.attributes || {};
        return `<span class="text-red-300 font-semibold">SHO ${a.sho || 0}</span> · DRI ${a.dri || 0} · PAC ${a.pac || 0}`;
      }
    },
    {
      key: "midfield",
      container: midfieldContainer,
      title: "Midfield Potential",
      icon: "⚙️",
      headerColor: "from-amber-950/50 via-amber-900/30 to-slate-900/80 border-amber-500/30 text-amber-400",
      badgeColor: "bg-amber-950/80 text-amber-300 border-amber-500/40",
      topBadgeColor: "bg-amber-600 text-slate-950 shadow-amber-600/40",
      statsSubtitle: () => {
        const aw = state.sectorWeights.midfield?.attributes || {};
        return `Weights: PAS (${aw.pas ?? 0.35}) · DRI (${aw.dri ?? 0.25}) · DEF (${aw.def ?? 0.2}) · PAC (${aw.pac ?? 0.2})`;
      },
      getKeyStats: (p) => {
        const a = p.attributes || {};
        return `<span class="text-amber-300 font-semibold">PAS ${a.pas || 0}</span> · DRI ${a.dri || 0} · DEF ${a.def || 0}`;
      }
    },
    {
      key: "defense",
      container: defenseContainer,
      title: "Defense Potential",
      icon: "🛡️",
      headerColor: "from-blue-950/50 via-blue-900/30 to-slate-900/80 border-blue-500/30 text-blue-400",
      badgeColor: "bg-blue-950/80 text-blue-300 border-blue-500/40",
      topBadgeColor: "bg-blue-600 text-white shadow-blue-600/40",
      statsSubtitle: () => {
        const aw = state.sectorWeights.defense?.attributes || {};
        return `Weights: DEF (${aw.def ?? 0.45}) · PHY (${aw.phy ?? 0.35}) · PAC (${aw.pac ?? 0.2})`;
      },
      getKeyStats: (p) => {
        const a = p.attributes || {};
        return `<span class="text-blue-300 font-semibold">DEF ${a.def || 0}</span> · PHY ${a.phy || 0} · PAC ${a.pac || 0}`;
      }
    }
  ];

  sectors.forEach(sector => {
    // Clone and score players for this sector purely based on attributes and slider weights
    const scoredPlayers = players.map(p => ({
      player: p,
      score: calculateSectorAttributePotential(p, sector.key, state.sectorWeights)
    }));

    // Sort descending by calculated score, tie-break by base ovr then name
    scoredPlayers.sort((a, b) => b.score - a.score || b.player.ovr - a.player.ovr || a.player.name.localeCompare(b.player.name));

    const subtitle = sector.statsSubtitle();

    let rowsHtml = "";
    if (scoredPlayers.length === 0) {
      rowsHtml = `
        <tr>
          <td colspan="4" class="py-8 text-center text-xs text-slate-500">
            No players found matching filter.
          </td>
        </tr>
      `;
    } else {
      rowsHtml = scoredPlayers.map((item, idx) => {
        const p = item.player;
        const rank = idx + 1;
        const rankBadge = rank === 1 ? "🥇 #1" : rank === 2 ? "🥈 #2" : rank === 3 ? "🥉 #3" : `#${rank}`;
        const rankClass = rank === 1 ? "text-amber-400 font-black" : rank === 2 ? "text-slate-300 font-bold" : rank === 3 ? "text-amber-600 font-bold" : "text-slate-500 font-mono";
        const ovrClass = getFifaCardTierClass(p.ovr);
        const posClass = getPositionBadgeClass(p.position);

        return `
          <tr class="border-b border-slate-800/60 hover:bg-slate-800/50 transition-colors cursor-pointer group" data-open-modal-player="${p.id}" title="Click to view/edit ${p.name}">
            <td class="py-2.5 px-3 text-xs ${rankClass} whitespace-nowrap">
              ${rankBadge}
            </td>
            <td class="py-2.5 px-3">
              <div class="flex items-center gap-2">
                <span class="font-bold text-white text-xs group-hover:text-blue-400 transition-colors truncate max-w-[100px] sm:max-w-[130px]">
                  ${p.name}
                </span>
                <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${posClass} whitespace-nowrap">
                  ${p.position}
                </span>
                ${p.secondaryPosition && p.secondaryPosition !== p.position ? `
                  <span class="hidden sm:inline px-1 py-0.5 rounded text-[8px] font-semibold bg-slate-800 text-slate-400 whitespace-nowrap">
                    ${p.secondaryPosition}
                  </span>
                ` : ''}
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5 font-mono">
                ${sector.getKeyStats(p)}
              </div>
            </td>
            <td class="py-2.5 px-2 text-center whitespace-nowrap">
              <span class="px-1.5 py-0.5 rounded text-[10px] font-black ${ovrClass}">
                ${p.ovr}
              </span>
            </td>
            <td class="py-2.5 px-3 text-right whitespace-nowrap">
              <span class="px-2.5 py-1 rounded-lg text-xs font-black font-mono border shadow-sm ${
                rank <= 3 ? `${sector.topBadgeColor} shadow-md` : sector.badgeColor
              }">
                ${item.score}
              </span>
            </td>
          </tr>
        `;
      }).join("");
    }

    sector.container.innerHTML = `
      <div class="p-3.5 bg-gradient-to-r ${sector.headerColor} border-b flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="text-lg">${sector.icon}</span>
          <div>
            <h3 class="font-black text-sm text-white tracking-wide">${sector.title}</h3>
            <p class="text-[10px] text-slate-400 font-mono mt-0.5">${subtitle}</p>
          </div>
        </div>
        <span class="text-[11px] font-mono font-bold text-slate-400 bg-slate-900/60 px-2 py-0.5 rounded border border-slate-800">
          ${scoredPlayers.length} ${scoredPlayers.length === 1 ? 'Player' : 'Players'}
        </span>
      </div>
      <div class="overflow-x-auto flex-1 max-h-[580px] overflow-y-auto">
        <table class="w-full text-left border-collapse">
          <thead>
            <tr class="text-[10px] font-bold uppercase tracking-wider text-slate-400 bg-slate-900/90 sticky top-0 z-10 border-b border-slate-800">
              <th class="py-2 px-3 w-12">Rank</th>
              <th class="py-2 px-3">Player &amp; Stats</th>
              <th class="py-2 px-2 text-center w-12">OVR</th>
              <th class="py-2 px-3 text-right w-16">Potential</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/40">
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    `;

    sector.container.querySelectorAll("[data-open-modal-player]").forEach(row => {
      row.addEventListener("click", () => {
        openPlayerModal(row.dataset.openModalPlayer);
      });
    });
  });
}

// ============================================================
// Player Add / Edit Modal & Live FIFA Card Preview
// ============================================================
function setupPlayerModalEvents() {
  const modal = document.getElementById("player-modal");
  const closeBtn = document.getElementById("btn-close-modal");
  const cancelBtn = document.getElementById("btn-cancel-modal");
  const form = document.getElementById("player-form");

  const closeModal = () => {
    modal.classList.add("hidden");
    state.editingPlayerId = null;
  };

  closeBtn?.addEventListener("click", closeModal);
  cancelBtn?.addEventListener("click", closeModal);

  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("modal-player-name").value.trim();
    const position = document.getElementById("modal-player-pos").value;
    const secondaryPosition = document.getElementById("modal-player-sec-pos").value;
    const preferredFoot = document.getElementById("modal-player-foot").value;
    const notes = document.getElementById("modal-player-notes").value.trim();

    // Chemistry partners checked
    const partnerCheckboxes = document.querySelectorAll("input[name='modal-chemistry-partner']:checked");
    const chemistryPartners = Array.from(partnerCheckboxes).map(cb => cb.value);

    const attributes = {
      pac: parseInt(document.getElementById("slider-pac").value, 10),
      sho: parseInt(document.getElementById("slider-sho").value, 10),
      pas: parseInt(document.getElementById("slider-pas").value, 10),
      dri: parseInt(document.getElementById("slider-dri").value, 10),
      def: parseInt(document.getElementById("slider-def").value, 10),
      phy: parseInt(document.getElementById("slider-phy").value, 10),
      gk: parseInt(document.getElementById("slider-gk").value, 10)
    };

    const autoCalc = document.getElementById("toggle-auto-ovr")?.checked;
    let ovr = autoCalc
      ? calculateOvr(position, attributes)
      : parseInt(document.getElementById("slider-ovr").value, 10);

    const saved = db.savePlayer({
      id: state.editingPlayerId,
      name,
      position,
      secondaryPosition,
      preferredFoot,
      ovr,
      attributes,
      notes,
      chemistryPartners
    });

    closeModal();
    renderApp();
    showToast(`✅ Saved player "${saved.name}" (OVR: ${saved.ovr})!`, "success");
  });

  const inputs = [
    "modal-player-name", "modal-player-pos", "modal-player-sec-pos",
    "slider-ovr", "slider-pac", "slider-sho", "slider-pas", "slider-dri",
    "slider-def", "slider-phy", "slider-gk", "toggle-auto-ovr"
  ];

  inputs.forEach(id => {
    document.getElementById(id)?.addEventListener("input", updateCardPreview);
  });
}

function openPlayerModal(playerId = null, copyFromId = null) {
  state.editingPlayerId = playerId;
  const modal = document.getElementById("player-modal");
  const modalTitle = document.getElementById("modal-title");

  const sourcePlayer = playerId ? db.getById(playerId) : (copyFromId ? db.getById(copyFromId) : null);
  const player = sourcePlayer
    ? {
        ...sourcePlayer,
        name: copyFromId ? `${sourcePlayer.name} (Copy)` : sourcePlayer.name,
        chemistryPartners: [...(sourcePlayer.chemistryPartners || [])],
        attributes: { ...(sourcePlayer.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70, gk: 20 }) }
      }
    : {
        name: "",
        position: "MID",
        secondaryPosition: "FWD",
        ovr: 78,
        preferredFoot: "Right",
        notes: "",
        chemistryPartners: [],
        attributes: { pac: 75, sho: 72, pas: 78, dri: 76, def: 65, phy: 72, gk: 15 }
      };

  modalTitle.textContent = playerId
    ? "Edit Player Attributes & Chemistry"
    : (copyFromId ? `Copy "${sourcePlayer?.name || "Player"}" as New Player` : "Add New Player");
  const nameInput = document.getElementById("modal-player-name");
  nameInput.value = player.name;
  document.getElementById("modal-player-pos").value = player.position;
  document.getElementById("modal-player-sec-pos").value = player.secondaryPosition || player.position;
  document.getElementById("modal-player-foot").value = player.preferredFoot || "Right";
  document.getElementById("modal-player-notes").value = player.notes || "";

  // Populate chemistry partner checkboxes
  const partnerContainer = document.getElementById("modal-chemistry-partners-list");
  if (partnerContainer) {
    const otherPlayers = db.getAll().filter(p => !playerId || p.id !== playerId);
    partnerContainer.innerHTML = otherPlayers.map(p => {
      const isChecked = (player.chemistryPartners || []).includes(p.id);
      return `
        <label class="flex items-center gap-1.5 p-1 rounded hover:bg-slate-800 cursor-pointer select-none">
          <input type="checkbox" name="modal-chemistry-partner" value="${p.id}" ${isChecked ? 'checked' : ''} class="w-3.5 h-3.5 rounded text-blue-600 focus:ring-blue-500">
          <span class="text-slate-200 truncate text-[11px]">${p.name} (${p.position})</span>
        </label>
      `;
    }).join("");
  }

  const a = player.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70, gk: 20 };
  setSliderVal("slider-ovr", player.ovr);
  setSliderVal("slider-pac", a.pac);
  setSliderVal("slider-sho", a.sho);
  setSliderVal("slider-pas", a.pas);
  setSliderVal("slider-dri", a.dri);
  setSliderVal("slider-def", a.def);
  setSliderVal("slider-phy", a.phy);
  setSliderVal("slider-gk", a.gk || 20);

  updateCardPreview();
  modal.classList.remove("hidden");
  if (copyFromId && nameInput) {
    nameInput.focus();
    nameInput.select();
  }
}

function setSliderVal(id, val) {
  const el = document.getElementById(id);
  const textEl = document.getElementById(`${id}-val`);
  if (el) el.value = val;
  if (textEl) textEl.textContent = val;
}

function updateCardPreview() {
  const name = document.getElementById("modal-player-name").value || "Player Name";
  const pos = document.getElementById("modal-player-pos").value;
  const pac = parseInt(document.getElementById("slider-pac").value, 10);
  const sho = parseInt(document.getElementById("slider-sho").value, 10);
  const pas = parseInt(document.getElementById("slider-pas").value, 10);
  const dri = parseInt(document.getElementById("slider-dri").value, 10);
  const def = parseInt(document.getElementById("slider-def").value, 10);
  const phy = parseInt(document.getElementById("slider-phy").value, 10);
  const gk = parseInt(document.getElementById("slider-gk").value, 10);

  document.getElementById("slider-pac-val").textContent = pac;
  document.getElementById("slider-sho-val").textContent = sho;
  document.getElementById("slider-pas-val").textContent = pas;
  document.getElementById("slider-dri-val").textContent = dri;
  document.getElementById("slider-def-val").textContent = def;
  document.getElementById("slider-phy-val").textContent = phy;
  document.getElementById("slider-gk-val").textContent = gk;

  const autoCalc = document.getElementById("toggle-auto-ovr")?.checked;
  const ovrSlider = document.getElementById("slider-ovr");
  let ovr = parseInt(ovrSlider.value, 10);

  if (autoCalc) {
    ovr = calculateOvr(pos, { pac, sho, pas, dri, def, phy, gk });
    ovrSlider.value = ovr;
    ovrSlider.disabled = true;
  } else {
    ovrSlider.disabled = false;
  }
  document.getElementById("slider-ovr-val").textContent = ovr;

  const preview = document.getElementById("fifa-card-preview");
  if (!preview) return;

  const cardTier = getFifaCardTier(ovr);
  preview.className = `fifa-card card-${cardTier} mx-auto`;
  preview.innerHTML = `
    <div class="flex justify-between items-start">
      <div>
        <div class="text-3xl font-black leading-none">${ovr}</div>
        <div class="text-sm font-bold tracking-wider uppercase mt-0.5">${pos}</div>
      </div>
      <div class="text-2xl">${pos === 'GK' ? '🧤' : pos === 'DEF' ? '🛡️' : pos === 'MID' ? '⚡' : '⚽'}</div>
    </div>
    
    <div class="my-auto py-2 text-center">
      <div class="text-lg font-black tracking-wide truncate border-b border-current/20 pb-1">${name}</div>
    </div>

    <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs font-mono font-bold pt-1">
      <div class="flex justify-between"><span>PAC</span><span>${pac}</span></div>
      <div class="flex justify-between"><span>DRI</span><span>${dri}</span></div>
      <div class="flex justify-between"><span>SHO</span><span>${sho}</span></div>
      <div class="flex justify-between"><span>DEF</span><span>${def}</span></div>
      <div class="flex justify-between"><span>PAS</span><span>${pas}</span></div>
      <div class="flex justify-between"><span>PHY</span><span>${phy}</span></div>
    </div>
  `;
}

// ============================================================
// Player Performance Dossier Modal (Option 3 Form Step Mountain)
// ============================================================
function setupPlayerDossierEvents() {
  const modal = document.getElementById("modal-player-dossier");
  const closeBtn = document.getElementById("btn-close-player-dossier");
  const closeBottomBtn = document.getElementById("btn-dossier-close-bottom");

  const close = () => closePlayerDossier();

  closeBtn?.addEventListener("click", close);
  closeBottomBtn?.addEventListener("click", close);

  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) close();
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal && !modal.classList.contains("hidden")) {
      close();
    }
  });
}

function openPlayerDossier(playerId) {
  const player = typeof playerId === "string" ? db.getById(playerId) : playerId;
  if (!player) return;

  const modal = document.getElementById("modal-player-dossier");
  if (!modal) return;

  const trajectory = computePlayerFormTrajectory(player.name, state.leagueMatches);
  const cardClass = getFifaCardTierClass(player.ovr);

  // Header
  const ovrBadge = document.getElementById("dossier-ovr-badge");
  if (ovrBadge) {
    ovrBadge.className = `w-12 h-12 rounded-xl flex items-center justify-center font-black text-lg ${cardClass} shadow-md`;
    ovrBadge.textContent = player.ovr;
  }

  const nameEl = document.getElementById("dossier-player-name");
  if (nameEl) nameEl.textContent = player.name;

  const posBadge = document.getElementById("dossier-pos-badge");
  if (posBadge) {
    posBadge.className = `px-2 py-0.5 rounded text-[10px] font-bold ${getPositionBadgeClass(player.position)}`;
    posBadge.textContent = player.position;
  }

  const secPosBadge = document.getElementById("dossier-sec-pos-badge");
  if (secPosBadge) {
    if (player.secondaryPosition && player.secondaryPosition !== player.position) {
      secPosBadge.textContent = `SEC: ${player.secondaryPosition}`;
      secPosBadge.classList.remove("hidden");
    } else {
      secPosBadge.classList.add("hidden");
    }
  }

  const subtitleEl = document.getElementById("dossier-subtitle");
  if (subtitleEl) {
    const foot = player.preferredFoot || 'Right';
    const a = player.attributes || {};
    subtitleEl.textContent = `Foot: ${foot} • Attributes: PAC ${a.pac || 70} | SHO ${a.sho || 70} | DRI ${a.dri || 70} | DEF ${a.def || 70} | PHY ${a.phy || 70}`;
  }

  // Summary Ribbon
  const recordText = document.getElementById("dossier-record-text");
  if (recordText) recordText.textContent = `${trajectory.wins}W - ${trajectory.draws}D - ${trajectory.losses}L (${trajectory.totalMatches}M)`;

  const winRateText = document.getElementById("dossier-winrate-text");
  if (winRateText) winRateText.textContent = `${trajectory.winRate}%`;

  const momentumText = document.getElementById("dossier-momentum-text");
  if (momentumText) {
    const m = trajectory.currentMomentum;
    momentumText.className = `text-sm font-black ${m > 0 ? 'text-emerald-400' : m < 0 ? 'text-rose-400' : 'text-slate-300'}`;
    momentumText.textContent = m > 0 ? `+${m}` : `${m}`;
  }

  const goalsStreakText = document.getElementById("dossier-goals-streak-text");
  if (goalsStreakText) {
    goalsStreakText.textContent = `${trajectory.totalGoals}⚽ • ${trajectory.streak || '-'}`;
  }

  // SVG Mountain Graph
  const mountainContainer = document.getElementById("dossier-mountain-chart-container");
  if (mountainContainer) {
    mountainContainer.innerHTML = generateFormMountainSvg(trajectory);
  }

  // Match Count Badge
  const countBadge = document.getElementById("dossier-match-count-badge");
  if (countBadge) countBadge.textContent = `${trajectory.totalMatches} Matches Recorded`;

  // Matches List
  const listEl = document.getElementById("dossier-matches-list");
  if (listEl) {
    if (!trajectory.history || trajectory.history.length === 0) {
      listEl.innerHTML = `<div class="p-3 text-center text-xs text-slate-500">No match records found for this player.</div>`;
    } else {
      listEl.innerHTML = trajectory.history.map((h, i) => {
        const isVoy = h.team === "voyagers";
        const resClass = h.outcome === "W"
          ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
          : h.outcome === "D"
          ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
          : "bg-rose-500/20 text-rose-300 border-rose-500/40";

        return `
          <div class="p-2.5 rounded-xl bg-slate-950/80 border border-slate-800/80 hover:border-slate-700 transition-colors flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-5 text-[10px] text-slate-500 font-mono">#${i + 1}</span>
              <span class="px-2 py-0.5 rounded text-[10px] font-black border font-mono ${resClass}">
                ${h.outcome}
              </span>
              <span class="text-xs font-bold text-white">${h.date}</span>
              <span class="text-[10px] px-1.5 py-0.2 rounded font-mono ${isVoy ? 'bg-blue-500/20 text-blue-300' : 'bg-red-500/20 text-red-300'}">
                ${isVoy ? '🔵 Voyagers' : '🔴 Boots & Beers'}
              </span>
            </div>
            <div class="flex items-center gap-2 font-mono flex-shrink-0">
              ${h.goals > 0 ? `<span class="text-amber-300 font-bold text-[11px]">⚽ ${h.goals}</span>` : ''}
              <span class="text-xs font-bold text-slate-200">${h.myScore} - ${h.oppScore}</span>
              <span class="text-[10px] font-bold px-1.5 py-0.2 rounded bg-slate-900 border border-slate-700 ${h.cumulativeMomentum >= 0 ? 'text-emerald-400' : 'text-rose-400'}">
                Net: ${h.cumulativeMomentum >= 0 ? '+' + h.cumulativeMomentum : h.cumulativeMomentum}
              </span>
            </div>
          </div>
        `;
      }).reverse().join("");
    }
  }

  // Jersey Split
  const voyWinrate = document.getElementById("dossier-voyagers-winrate");
  if (voyWinrate) voyWinrate.textContent = `${trajectory.jerseyStats.voyagers.winRate}%`;
  const voyRecord = document.getElementById("dossier-voyagers-record");
  if (voyRecord) voyRecord.textContent = `${trajectory.jerseyStats.voyagers.matches} matches (${trajectory.jerseyStats.voyagers.wins}W - ${trajectory.jerseyStats.voyagers.draws}D - ${trajectory.jerseyStats.voyagers.losses}L • ${trajectory.jerseyStats.voyagers.goals}⚽)`;

  const bootsWinrate = document.getElementById("dossier-boots-winrate");
  if (bootsWinrate) bootsWinrate.textContent = `${trajectory.jerseyStats.boots.winRate}%`;
  const bootsRecord = document.getElementById("dossier-boots-record");
  if (bootsRecord) bootsRecord.textContent = `${trajectory.jerseyStats.boots.matches} matches (${trajectory.jerseyStats.boots.wins}W - ${trajectory.jerseyStats.boots.draws}D - ${trajectory.jerseyStats.boots.losses}L • ${trajectory.jerseyStats.boots.goals}⚽)`;

  modal.classList.remove("hidden");
}

function closePlayerDossier() {
  document.getElementById("modal-player-dossier")?.classList.add("hidden");
}

// ============================================================
// Backup & Export / Import Management
// ============================================================
function setupBackupEvents() {
  document.getElementById("btn-export-json")?.addEventListener("click", () => {
    const data = db.exportJSON();
    downloadFile(data, "football_players_backup.json", "application/json");
    showToast("Downloaded players JSON backup.", "success");
  });

  document.getElementById("btn-export-csv")?.addEventListener("click", () => {
    const data = db.exportCSV();
    downloadFile(data, "football_players_backup.csv", "text/csv");
    showToast("Downloaded players CSV spreadsheet.", "success");
  });

  document.getElementById("file-import-json")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const res = db.importJSON(ev.target.result);
      if (res.success) {
        showToast(`Successfully imported ${res.count} players from JSON!`, "success");
        renderApp();
      } else {
        showToast(`Import failed: ${res.error}`, "error");
      }
    };
    reader.readAsText(file);
  });

  document.getElementById("file-import-csv")?.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const res = db.importCSV(ev.target.result);
      if (res.success) {
        showToast(`Successfully imported ${res.count} players from CSV with chemistry links!`, "success");
        renderApp();
      } else {
        showToast(`Import failed: ${res.error}`, "error");
      }
    };
    reader.readAsText(file);
  });

  document.getElementById("btn-reset-defaults")?.addEventListener("click", () => {
    if (confirm("Reset roster to 24 default players? Any custom players will be replaced.")) {
      db.resetToDefaults();
      state.selectedPlayerIds.clear();
      db.getAll().slice(0, 16).forEach(p => state.selectedPlayerIds.add(p.id));
      renderApp();
      showToast("Reset to default 24 players roster.", "info");
    }
  });

  document.getElementById("btn-clear-all-db")?.addEventListener("click", () => {
    if (confirm("Are you sure you want to delete ALL players from your database?")) {
      db.clearAll();
      state.selectedPlayerIds.clear();
      renderApp();
      showToast("All player data cleared.", "info");
    }
  });
}

// ============================================================
// Match Day Utilities: WhatsApp Export, Canvas Image, Coin Toss
// ============================================================
function copyWhatsAppLineup() {
  const statsA = calculateTeamStats(state.activeTeamA, state.matchdaySettings, state.sectorWeights, true, state.gkMode);
  const statsB = calculateTeamStats(state.activeTeamB, state.matchdaySettings, state.sectorWeights, true, state.gkMode);

  const formatList = (team) => {
    const sorted = [...team].sort((a, b) => {
      const pMap = { GK: 1, DEF: 2, MID: 3, FWD: 4 };
      return (pMap[a.position] || 5) - (pMap[b.position] || 5);
    });
    return sorted.map(p => {
      const mSetting = state.matchdaySettings[p.id] || { fitness: 100, form: "neutral", canRotateGk: true };
      const eff = getEffectivePlayerStats(p, mSetting);
      const formText = eff.formMod.icon;
      const fitText = mSetting.fitness < 100 ? `(Fit:${mSetting.fitness}%)` : '';
      const gkRole = mSetting.gkRole || (mSetting.canRotateGk === false ? "outfield_only" : "willing");
      const gkText = gkRole === "gk_only" ? '📌(GK Only)' : (state.gkMode === "rotating" && gkRole === "outfield_only") ? '🚫(No GK)' : '';
      return `• [${p.position}] ${p.name} (OVR: ${eff.effectiveOvr}) ${formText} ${fitText} ${gkText}`.trim();
    }).join("\n");
  };

  const formatRotationPlan = (stats) => {
    if (state.gkMode !== "rotating" || !stats?.rotationSchedule?.length) return "";
    const lines = stats.rotationSchedule.map(turn => 
      `  • Turn ${turn.turnIndex}: 🧤 ${turn.gkPlayerName} (GK ${turn.gkRating} | Turn Def: ${turn.turnDefense})`
    );
    return `\n🧤 *GK Rotation Schedule*:\n${lines.join("\n")}\n🛡️ *Expected DEF*: ${stats.defense} (Range: ${stats.sectorRanges?.defense[0]} - ${stats.sectorRanges?.defense[1]})`;
  };

  const aiBriefingText = state.aiCoachBriefing
    ? `\n🎙️ *AI Coach Tactical Preview*:\n"${state.aiCoachBriefing}"\n-----------------------------------------`
    : '';

  const text = `⚽ *MATCHDAY LINEUP & BALANCED TEAMS* ⚽
-----------------------------------------
🔵 *${state.teamAName.toUpperCase()}* (Avg OVR: ${statsA.effectiveAvgOvr})
Tactics: ${state.formationTeamA} ${statsA.synergyCount > 0 ? `| ⚡ ${statsA.synergyCount} Chemistry (+${statsA.synergyBoost} OVR)` : ''}
${formatList(state.activeTeamA)}${formatRotationPlan(statsA)}

🔴 *${state.teamBName.toUpperCase()}* (Avg OVR: ${statsB.effectiveAvgOvr})
Tactics: ${state.formationTeamB} ${statsB.synergyCount > 0 ? `| ⚡ ${statsB.synergyCount} Chemistry (+${statsB.synergyBoost} OVR)` : ''}
${formatList(state.activeTeamB)}${formatRotationPlan(statsB)}
-----------------------------------------${aiBriefingText}
GK Mode: ${state.gkMode === "rotating" ? "🔄 Dynamic Rotating Goalkeepers" : "🧤 Fixed Dedicated GK"}
Generated with 8x8 Football Team Builder 🏆`;

  navigator.clipboard.writeText(text).then(() => {
    showToast("📋 Formatted lineup copied to clipboard! Ready to paste into WhatsApp.", "success");
  }).catch(() => {
    showToast("Failed to copy automatically. Please check clipboard permissions.", "error");
  });
}

function exportPitchAsImage() {
  const pitch = document.getElementById("soccer-pitch");
  if (!pitch) return;

  showToast("🖼️ Rendering high-resolution pitch image...", "info");

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  canvas.width = 1200;
  canvas.height = 750;

  // Draw turf stripes
  const stripeWidth = canvas.width / 12;
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = i % 2 === 0 ? "#1b4d2e" : "#235e39";
    ctx.fillRect(i * stripeWidth, 0, stripeWidth, canvas.height);
  }

  // Pitch boundary lines
  ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  ctx.lineWidth = 4;
  ctx.strokeRect(30, 30, canvas.width - 60, canvas.height - 60);

  // Halfway line
  ctx.beginPath();
  ctx.moveTo(canvas.width / 2, 30);
  ctx.lineTo(canvas.width / 2, canvas.height - 30);
  ctx.stroke();

  // Center circle & spot
  ctx.beginPath();
  ctx.arc(canvas.width / 2, canvas.height / 2, 90, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(canvas.width / 2, canvas.height / 2, 6, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  ctx.fill();

  // Penalty boxes
  ctx.strokeRect(30, canvas.height * 0.2, 180, canvas.height * 0.6);
  ctx.strokeRect(canvas.width - 210, canvas.height * 0.2, 180, canvas.height * 0.6);

  // Goal areas
  ctx.strokeRect(30, canvas.height * 0.35, 60, canvas.height * 0.3);
  ctx.strokeRect(canvas.width - 90, canvas.height * 0.35, 60, canvas.height * 0.3);

  // ── Team Name Banners on Left & Right Sides ────────────────
  const CANVAS_COLOR_HEX = {
    blue: "#2563eb",
    red: "#dc2626",
    yellow: "#eab308",
    black: "#111827",
    white: "#f8fafc",
    custom_voyagers: "#f59e0b",
    custom_boots: "#d97706"
  };

  const voyagersBadgeImg = new Image();
  voyagersBadgeImg.src = "assets/voyagers_custom_badge.png";

  const bootsBadgeImg = new Image();
  bootsBadgeImg.src = "assets/boots_custom_badge.png";

  // Left Side Team Banner (VOYAGERS)
  const isCustomA = state.teamAColor === "custom_voyagers";
  const colorHexA = CANVAS_COLOR_HEX[state.teamAColor] || "#2563eb";
  ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
  ctx.beginPath();
  ctx.roundRect(50, 45, 340, 50, 25);
  ctx.fill();
  ctx.strokeStyle = isCustomA ? "rgba(245, 158, 11, 0.8)" : "rgba(255, 255, 255, 0.3)";
  ctx.lineWidth = 2;
  ctx.stroke();

  if (isCustomA && voyagersBadgeImg.complete && voyagersBadgeImg.naturalWidth > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(80, 70, 14, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(voyagersBadgeImg, 66, 56, 28, 28);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(80, 70, 14, 0, Math.PI * 2);
    ctx.strokeStyle = "#f59e0b";
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(80, 70, 10, 0, Math.PI * 2);
    ctx.fillStyle = colorHexA;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = isCustomA ? "#fbbf24" : "#ffffff";
  ctx.font = "bold 20px sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`LEFT: ${state.teamAName.toUpperCase()}`, 102, 70);

  // Right Side Team Banner (BOOTS & BEERS)
  const isCustomB = state.teamBColor === "custom_boots";
  const colorHexB = CANVAS_COLOR_HEX[state.teamBColor] || "#dc2626";
  ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
  ctx.beginPath();
  ctx.roundRect(canvas.width - 390, 45, 340, 50, 25);
  ctx.fill();
  ctx.strokeStyle = isCustomB ? "rgba(217, 119, 6, 0.8)" : "rgba(255, 255, 255, 0.3)";
  ctx.lineWidth = 2;
  ctx.stroke();

  if (isCustomB && bootsBadgeImg.complete && bootsBadgeImg.naturalWidth > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(canvas.width - 80, 70, 14, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(bootsBadgeImg, canvas.width - 94, 56, 28, 28);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(canvas.width - 80, 70, 14, 0, Math.PI * 2);
    ctx.strokeStyle = "#d97706";
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(canvas.width - 80, 70, 10, 0, Math.PI * 2);
    ctx.fillStyle = colorHexB;
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = isCustomB ? "#fbbf24" : "#ffffff";
  ctx.font = "bold 20px sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(`RIGHT: ${state.teamBName.toUpperCase()}`, canvas.width - 102, 70);

  // Draw Tokens for Team A & Team B from current assignedSlots
  const drawToken = (p, team, xPercent, yPercent) => {
    const x = (xPercent / 100) * (canvas.width - 60) + 30;
    const y = (yPercent / 100) * (canvas.height - 60) + 30;

    const mSetting = state.matchdaySettings[p.id] || { fitness: 100, form: "neutral" };
    const eff = getEffectivePlayerStats(p, mSetting);

    const teamColor = team === "A" ? state.teamAColor : state.teamBColor;
    const fillColor = CANVAS_COLOR_HEX[teamColor] || (team === "A" ? "#2563eb" : "#dc2626");

    // Jersey circle
    if (teamColor === "custom_voyagers" && voyagersBadgeImg.complete && voyagersBadgeImg.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(voyagersBadgeImg, x - 22, y - 22, 44, 44);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#f59e0b";
      ctx.stroke();
    } else if (teamColor === "custom_boots" && bootsBadgeImg.complete && bootsBadgeImg.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(bootsBadgeImg, x - 22, y - 22, 44, 44);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#d97706";
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.fillStyle = fillColor;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = teamColor === "white" ? "#94a3b8" : "#ffffff";
      ctx.stroke();
    }

    // Name badge below jersey
    ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
    const nameStr = p.name.split(" ")[0];
    ctx.font = "bold 13px sans-serif";
    const textWidth = ctx.measureText(nameStr).width;
    ctx.beginPath();
    ctx.roundRect(x - textWidth / 2 - 8, y + 26, textWidth + 16, 22, 11);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(nameStr, x, y + 37);
  };

  // Render Left Side Tokens (Team A)
  if (state.assignedSlotsA && state.assignedSlotsA.length > 0) {
    state.assignedSlotsA.forEach(({ slot, player }) => {
      const posX = 4 + (slot.y / 100) * 42;
      const posY = slot.x;
      drawToken(player, "A", posX, posY);
    });
  }

  // Render Right Side Tokens (Team B)
  if (state.assignedSlotsB && state.assignedSlotsB.length > 0) {
    state.assignedSlotsB.forEach(({ slot, player }) => {
      const posX = 96 - (slot.y / 100) * 42;
      const posY = slot.x;
      drawToken(player, "B", posX, posY);
    });
  }

  const link = document.createElement("a");
  link.download = `matchday_${state.teamAName}_vs_${state.teamBName}_${Date.now()}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
  showToast("✅ High-res pitch lineup image downloaded!", "success");
}

function swapEntireTeams() {
  if (!state.activeTeamA || state.activeTeamA.length === 0 || !state.activeTeamB || state.activeTeamB.length === 0) {
    showToast("No active teams to swap.", "warning");
    return;
  }

  // 1. Swap player rosters
  const tempTeam = state.activeTeamA;
  state.activeTeamA = state.activeTeamB;
  state.activeTeamB = tempTeam;

  // 2. Swap formations
  const tempFormation = state.formationTeamA;
  state.formationTeamA = state.formationTeamB;
  state.formationTeamB = tempFormation;

  // 3. Update formation select dropdowns in UI
  const selA = document.getElementById("formation-team-a");
  if (selA) selA.value = state.formationTeamA;
  const selB = document.getElementById("formation-team-b");
  if (selB) selB.value = state.formationTeamB;

  // 4. Swap assigned tactical slots directly to preserve exact on-pitch positions and roles
  const tempSlots = state.assignedSlotsA;
  state.assignedSlotsA = state.assignedSlotsB;
  state.assignedSlotsB = tempSlots;

  // Sync matchdayPositions on player objects to match their new side's slots
  syncMatchdayPositions();

  // 5. Clear any pending individual player swap selection
  state.selectedSwapPlayerId = null;
  state.selectedSwapTeam = null;

  // 6. Re-render pitch, team comparison, and synergy banner
  renderPitch();
  renderTeamComparison();
  renderSynergyBanner();

  showToast(`⇄ Swapped sides between ${state.teamAName} and ${state.teamBName}!`, "success");
}

function triggerCoinToss() {
  const result = Math.random() < 0.5 ? state.teamAName : state.teamBName;
  showToast(`🪙 Coin Toss: ${result} wins kickoff / choice of side!`, "info");
}

function assignRandomCaptains() {
  if (state.activeTeamA.length === 0 || state.activeTeamB.length === 0) return;
  const capA = state.activeTeamA[Math.floor(Math.random() * state.activeTeamA.length)];
  const capB = state.activeTeamB[Math.floor(Math.random() * state.activeTeamB.length)];
  showToast(`👑 Captains Chosen:\n${state.teamAName}: ${capA.name}\n${state.teamBName}: ${capB.name}`, "info");
}

// ============================================================
// Helper Utilities
// ============================================================
function getFifaCardTier(ovr) {
  if (ovr >= 87) return "special";
  if (ovr >= 80) return "gold";
  if (ovr >= 70) return "silver";
  return "bronze";
}

function getFifaCardTierClass(ovr) {
  if (ovr >= 87) return "bg-gradient-to-br from-indigo-500 via-purple-500 to-pink-500 text-white";
  if (ovr >= 80) return "bg-gradient-to-br from-amber-300 via-yellow-500 to-amber-600 text-slate-950";
  if (ovr >= 70) return "bg-gradient-to-br from-slate-100 via-slate-300 to-slate-400 text-slate-900";
  return "bg-gradient-to-br from-amber-700 via-amber-800 to-amber-900 text-amber-100";
}

function getPositionBadgeClass(pos) {
  switch (pos) {
    case "GK": return "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30";
    case "DEF": return "bg-blue-500/20 text-blue-300 border border-blue-500/30";
    case "MID": return "bg-amber-500/20 text-amber-300 border border-amber-500/30";
    case "FWD": return "bg-red-500/20 text-red-300 border border-red-500/30";
    default: return "bg-slate-700 text-slate-300";
  }
}

function showToast(message, type = "info") {
  const toast = document.getElementById("toast-notification");
  if (!toast) return;

  const bg = type === "success" ? "bg-emerald-600 border-emerald-400"
    : type === "warning" ? "bg-amber-600 border-amber-400"
    : type === "error" ? "bg-red-600 border-red-400"
    : "bg-blue-600 border-blue-400";

  toast.className = `fixed bottom-6 right-6 z-50 px-5 py-3 rounded-xl shadow-2xl text-white font-medium text-sm flex items-center gap-3 border ${bg} transition-all duration-300 transform translate-y-0 opacity-100`;
  toast.innerHTML = `<span>${message}</span>`;

  clearTimeout(window.__toastTimeout);
  window.__toastTimeout = setTimeout(() => {
    toast.className = "hidden";
  }, 4000);
}

function downloadFile(content, fileName, contentType) {
  const blob = new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

function renderApp() {
  updateFormationOptions();
  updateActiveTabUI();
  updateTeamNameColors();
}

// ============================================================
// AI Scout Modal & Performance Calibration Logic
// ============================================================
function setupAiScoutModal() {
  const btnOpen = document.getElementById("btn-ai-scout");
  const modal = document.getElementById("modal-ai-scout");
  const btnClose = document.getElementById("btn-close-ai-scout");
  const tabAttr = document.getElementById("tab-scout-attributes");
  const tabChem = document.getElementById("tab-scout-chemistry");
  const btnApplyAllAttr = document.getElementById("btn-apply-all-scout-attr");
  const btnApplyAllChem = document.getElementById("btn-apply-all-scout-chem");

  if (btnOpen) {
    btnOpen.addEventListener("click", () => openAiScoutModal());
  }

  if (btnClose) {
    btnClose.addEventListener("click", () => closeAiScoutModal());
  }

  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeAiScoutModal();
    });
  }

  if (tabAttr && tabChem) {
    tabAttr.addEventListener("click", () => switchScoutTab("attributes"));
    tabChem.addEventListener("click", () => switchScoutTab("chemistry"));
  }

  if (btnApplyAllAttr) {
    btnApplyAllAttr.addEventListener("click", () => handleApplyAllScoutAttributes());
  }

  if (btnApplyAllChem) {
    btnApplyAllChem.addEventListener("click", () => handleApplyAllScoutChemistry());
  }
}

function switchScoutTab(tab) {
  const tabAttr = document.getElementById("tab-scout-attributes");
  const tabChem = document.getElementById("tab-scout-chemistry");
  const panelAttr = document.getElementById("scout-panel-attributes");
  const panelChem = document.getElementById("scout-panel-chemistry");
  const badgeAttr = document.getElementById("badge-attr-count");
  const badgeChem = document.getElementById("badge-chem-count");

  if (tab === "attributes") {
    panelAttr?.classList.remove("hidden");
    panelChem?.classList.add("hidden");

    tabAttr.className = "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all bg-purple-600 text-white shadow-md flex items-center gap-1.5";
    tabChem.className = "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all bg-slate-900 text-slate-400 hover:text-white flex items-center gap-1.5";

    if (badgeAttr) badgeAttr.className = "px-1.5 py-0.2 rounded-full bg-purple-950 text-[10px] text-purple-200";
    if (badgeChem) badgeChem.className = "px-1.5 py-0.2 rounded-full bg-slate-800 text-[10px] text-slate-400";
  } else {
    panelAttr?.classList.add("hidden");
    panelChem?.classList.remove("hidden");

    tabChem.className = "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all bg-indigo-600 text-white shadow-md flex items-center gap-1.5";
    tabAttr.className = "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all bg-slate-900 text-slate-400 hover:text-white flex items-center gap-1.5";

    if (badgeAttr) badgeAttr.className = "px-1.5 py-0.2 rounded-full bg-slate-800 text-[10px] text-slate-400";
    if (badgeChem) badgeChem.className = "px-1.5 py-0.2 rounded-full bg-indigo-950 text-[10px] text-indigo-200";
  }
}

function openAiScoutModal() {
  const modal = document.getElementById("modal-ai-scout");
  const loading = document.getElementById("ai-scout-loading");
  const content = document.getElementById("ai-scout-content");
  const footer = document.getElementById("ai-scout-footer");
  const loadingText = document.getElementById("ai-scout-loading-text");

  if (!modal) return;
  modal.classList.remove("hidden");
  loading?.classList.remove("hidden");
  content?.classList.add("hidden");
  footer?.classList.add("hidden");
  if (loadingText) loadingText.textContent = "Scouting match history & calculating sector potentials...";

  switchScoutTab("attributes");
  handleRunAiScout();
}

function closeAiScoutModal() {
  const modal = document.getElementById("modal-ai-scout");
  if (modal) modal.classList.add("hidden");
}

async function handleRunAiScout() {
  const loading = document.getElementById("ai-scout-loading");
  const content = document.getElementById("ai-scout-content");
  const footer = document.getElementById("ai-scout-footer");
  const loadingText = document.getElementById("ai-scout-loading-text");

  try {
    if (loadingText) loadingText.textContent = "Fetching live league fixture history...";
    let matches = state.leagueMatches;
    if (!matches || matches.length === 0) {
      matches = await fetchLeagueMatches();
      state.leagueMatches = matches;
    }

    if (loadingText) loadingText.textContent = `Analyzing ${matches.length} fixtures & evaluating sector potential metrics...`;
    const allPlayers = db.getAll();
    const scoutData = buildScoutAnalysisPayload(allPlayers, matches, state.sectorWeights);

    if (loadingText) loadingText.textContent = "Generating AI Scout calibrations and chemistry synergies...";
    const results = await getAiScoutRecommendations(scoutData, state.aiConfig);
    state.aiScoutResults = results;

    loading?.classList.add("hidden");
    content?.classList.remove("hidden");
    footer?.classList.remove("hidden");

    renderAiScoutUI(results);
  } catch (err) {
    console.error("AI Scout Error:", err);
    showToast("AI Scout encountered an issue: " + (err.message || "Unknown error"), "error");
    closeAiScoutModal();
  }
}

function renderAiScoutUI(results) {
  const summaryBanner = document.getElementById("ai-scout-summary-banner");
  const attrList = document.getElementById("scout-attributes-list");
  const chemList = document.getElementById("scout-chemistry-list");
  const badgeAttr = document.getElementById("badge-attr-count");
  const badgeChem = document.getElementById("badge-chem-count");

  const attrRecs = Array.isArray(results.attributeRecommendations) ? results.attributeRecommendations : [];
  const chemRecs = Array.isArray(results.chemistryRecommendations) ? results.chemistryRecommendations : [];

  if (summaryBanner) {
    summaryBanner.innerHTML = `
      <div class="flex items-start gap-2.5">
        <span class="text-base">📊</span>
        <div class="space-y-1">
          <span class="font-bold text-purple-200">Scout Assessment:</span>
          <p class="text-slate-300 leading-relaxed">${results.scoutSummary || "Analysis completed against active league fixtures."}</p>
        </div>
      </div>
    `;
  }

  if (badgeAttr) badgeAttr.textContent = attrRecs.length;
  if (badgeChem) badgeChem.textContent = chemRecs.length;

  // Render Attributes List
  if (attrList) {
    if (attrRecs.length === 0) {
      attrList.innerHTML = `
        <div class="py-10 text-center text-slate-400 bg-slate-900/40 rounded-xl border border-slate-800">
          <p class="text-sm font-semibold">No attribute calibrations needed</p>
          <p class="text-xs text-slate-500 mt-1">Current player attributes are well-aligned with league performance.</p>
        </div>
      `;
    } else {
      attrList.innerHTML = attrRecs.map((rec, idx) => {
        const player = db.get(rec.playerId) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.playerName || "").toLowerCase().trim());
        const currentOvr = player ? player.ovr : (rec.currentOvr || 80);
        const suggestedOvr = rec.suggestedOvr || currentOvr;
        const ovrDelta = suggestedOvr - currentOvr;
        const isDowngrade = rec.calibrationType === "downgrade" || ovrDelta < 0;

        const typeBadge = isDowngrade
          ? `<span class="px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-black uppercase">📉 Downgrade</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px] font-black uppercase">📈 Upgrade</span>`;

        const ovrDeltaBadge = ovrDelta > 0
          ? `<span class="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-bold">+${ovrDelta} OVR</span>`
          : ovrDelta < 0
          ? `<span class="px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold">${ovrDelta} OVR</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-slate-700 text-slate-300 text-xs font-bold">Same OVR</span>`;

        const cardBorder = isDowngrade
          ? "border-rose-500/30 hover:border-rose-500/50 bg-gradient-to-r from-rose-950/15 via-slate-900/70 to-slate-900/70"
          : "border-emerald-500/30 hover:border-emerald-500/50 bg-gradient-to-r from-emerald-950/15 via-slate-900/70 to-slate-900/70";

        const btnClass = isDowngrade
          ? "bg-rose-600 hover:bg-rose-500 text-white shadow-rose-600/20"
          : "bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/20";

        // Generate stat diff badges
        const currentAttrs = player?.attributes || {};
        const suggestedAttrs = rec.suggestedAttributes || {};
        const attrKeys = ["pac", "sho", "pas", "dri", "def", "phy"];
        if (player?.position === "GK" || suggestedAttrs.gk !== undefined) attrKeys.push("gk");

        const statDeltasHtml = attrKeys.map(k => {
          const oldVal = currentAttrs[k] ?? 70;
          const newVal = suggestedAttrs[k] ?? oldVal;
          const diff = newVal - oldVal;
          if (diff === 0) return "";
          const color = diff > 0 ? "text-emerald-400 bg-emerald-950/40 border-emerald-500/30" : "text-rose-400 bg-rose-950/40 border-rose-500/30";
          const sign = diff > 0 ? `+${diff}` : `${diff}`;
          return `<span class="px-2 py-0.5 rounded-lg border text-[11px] font-mono font-bold ${color}">${k.toUpperCase()}: ${oldVal} → ${newVal} (${sign})</span>`;
        }).filter(Boolean).join(" ");

        return `
          <div class="p-4 rounded-xl border ${cardBorder} transition-all flex flex-col md:flex-row items-start md:items-center justify-between gap-3" data-scout-attr-card="${rec.playerId || idx}">
            <div class="space-y-1.5 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                ${typeBadge}
                <span class="font-bold text-white text-sm">${rec.playerName}</span>
                <span class="text-[10px] px-2 py-0.5 rounded-md font-bold ${getPositionBadgeClass(player?.position || "MID")}">${player?.position || "MID"}</span>
                <div class="flex items-center gap-1 font-mono text-xs">
                  <span class="text-slate-400">${currentOvr}</span>
                  <span class="text-slate-500">➔</span>
                  <span class="${isDowngrade ? "text-rose-300" : "text-emerald-300"} font-bold">${suggestedOvr}</span>
                </div>
                ${ovrDeltaBadge}
              </div>
              <p class="text-xs text-slate-300 leading-snug">${rec.reason}</p>
              ${statDeltasHtml ? `<div class="flex flex-wrap items-center gap-1.5 pt-1">${statDeltasHtml}</div>` : ""}
            </div>
            <button class="btn-apply-attr-single px-3.5 py-1.5 rounded-xl ${btnClass} text-xs font-bold transition-all shadow-md flex-shrink-0 flex items-center gap-1" data-attr-idx="${idx}">
              <span>⚡</span>
              <span>Apply</span>
            </button>
          </div>
        `;
      }).join("");

      // Bind single apply buttons
      attrList.querySelectorAll(".btn-apply-attr-single").forEach(btn => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.dataset.attrIdx, 10);
          const rec = attrRecs[idx];
          if (rec) applySingleScoutAttribute(rec, btn);
        });
      });
    }
  }

  // Render Chemistry List
  if (chemList) {
    if (chemRecs.length === 0) {
      chemList.innerHTML = `
        <div class="py-10 text-center text-slate-400 bg-slate-900/40 rounded-xl border border-slate-800">
          <p class="text-sm font-semibold">No new chemistry duos recommended</p>
          <p class="text-xs text-slate-500 mt-1">Existing teammate synergies are already mapped.</p>
        </div>
      `;
    } else {
      chemList.innerHTML = chemRecs.map((rec, idx) => {
        const p1 = db.get(rec.player1Id) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.player1Name || "").toLowerCase().trim());
        const p2 = db.get(rec.player2Id) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.player2Name || "").toLowerCase().trim());

        const alreadyPartners = p1 && p2 && ((p1.chemistryPartners || []).includes(p2.id) || (p2.chemistryPartners || []).includes(p1.id));

        return `
          <div class="p-4 rounded-xl bg-slate-900/70 border border-indigo-500/20 hover:border-indigo-500/40 transition-all flex flex-col md:flex-row items-start md:items-center justify-between gap-3" data-scout-chem-card="${idx}">
            <div class="space-y-1.5 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-bold text-white text-sm">${rec.player1Name}</span>
                <span class="text-indigo-400 font-bold">🤝</span>
                <span class="font-bold text-white text-sm">${rec.player2Name}</span>
                ${rec.winRate !== undefined ? `<span class="px-2 py-0.5 rounded-md bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-xs font-bold">${rec.winRate}% Win Rate</span>` : ""}
                ${rec.matchesTogether !== undefined ? `<span class="px-2 py-0.5 rounded-md bg-slate-800 text-slate-300 text-xs">${rec.matchesTogether} Matches</span>` : ""}
              </div>
              <p class="text-xs text-slate-400 leading-snug">${rec.reason}</p>
            </div>
            <button class="btn-apply-chem-single px-3.5 py-1.5 rounded-xl ${alreadyPartners ? "bg-slate-800 text-slate-500 cursor-not-allowed" : "bg-indigo-600 hover:bg-indigo-500 text-white shadow-md shadow-indigo-600/20"} text-xs font-bold transition-all flex-shrink-0 flex items-center gap-1" data-chem-idx="${idx}" ${alreadyPartners ? "disabled" : ""}>
              <span>${alreadyPartners ? "✓" : "🤝"}</span>
              <span>${alreadyPartners ? "Linked" : "Link Duo"}</span>
            </button>
          </div>
        `;
      }).join("");

      // Bind single chem buttons
      chemList.querySelectorAll(".btn-apply-chem-single").forEach(btn => {
        btn.addEventListener("click", () => {
          const idx = parseInt(btn.dataset.chemIdx, 10);
          const rec = chemRecs[idx];
          if (rec) applySingleScoutChemistry(rec, btn);
        });
      });
    }
  }
}

function applySingleScoutAttribute(rec, btnEl) {
  const player = db.get(rec.playerId) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.playerName || "").toLowerCase().trim());
  if (!player) {
    showToast(`Could not locate player ${rec.playerName} in database.`, "warning");
    return;
  }

  const updatedAttributes = {
    ...player.attributes,
    ...rec.suggestedAttributes
  };

  const newOvr = rec.suggestedOvr || calculateOvr(updatedAttributes, player.position);

  db.update(player.id, {
    attributes: updatedAttributes,
    ovr: newOvr
  });
  db.save();
  renderRosterView();

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.className = "px-3.5 py-1.5 rounded-xl bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold cursor-default flex items-center gap-1";
    btnEl.innerHTML = `<span>✓</span><span>Applied</span>`;
  }

  showToast(`⚡ Calibrated ${player.name} (OVR: ${player.ovr} → ${newOvr})`, "success");
}

function applySingleScoutChemistry(rec, btnEl) {
  const p1 = db.get(rec.player1Id) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.player1Name || "").toLowerCase().trim());
  const p2 = db.get(rec.player2Id) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.player2Name || "").toLowerCase().trim());

  if (!p1 || !p2) {
    showToast(`Could not locate players in database.`, "warning");
    return;
  }

  const p1Partners = Array.isArray(p1.chemistryPartners) ? [...p1.chemistryPartners] : [];
  if (!p1Partners.includes(p2.id)) p1Partners.push(p2.id);

  const p2Partners = Array.isArray(p2.chemistryPartners) ? [...p2.chemistryPartners] : [];
  if (!p2Partners.includes(p1.id)) p2Partners.push(p1.id);

  db.update(p1.id, { chemistryPartners: p1Partners });
  db.update(p2.id, { chemistryPartners: p2Partners });
  db.save();
  renderRosterView();

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.className = "px-3.5 py-1.5 rounded-xl bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold cursor-default flex items-center gap-1";
    btnEl.innerHTML = `<span>✓</span><span>Linked</span>`;
  }

  showToast(`🤝 Linked Chemistry Duo: ${p1.name} & ${p2.name}!`, "success");
}

function handleApplyAllScoutAttributes() {
  const results = state.aiScoutResults;
  if (!results || !Array.isArray(results.attributeRecommendations) || results.attributeRecommendations.length === 0) {
    showToast("No attribute recommendations available to apply.", "info");
    return;
  }

  let count = 0;
  results.attributeRecommendations.forEach(rec => {
    const player = db.get(rec.playerId) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.playerName || "").toLowerCase().trim());
    if (player) {
      const updatedAttributes = {
        ...player.attributes,
        ...rec.suggestedAttributes
      };
      const newOvr = rec.suggestedOvr || calculateOvr(updatedAttributes, player.position);
      db.update(player.id, {
        attributes: updatedAttributes,
        ovr: newOvr
      });
      count++;
    }
  });

  if (count > 0) {
    db.save();
    renderRosterView();

    // Mark all buttons as applied
    document.querySelectorAll(".btn-apply-attr-single").forEach(btn => {
      btn.disabled = true;
      btn.className = "px-3.5 py-1.5 rounded-xl bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold cursor-default flex items-center gap-1";
      btn.innerHTML = `<span>✓</span><span>Applied</span>`;
    });

    showToast(`✨ Applied attribute calibrations to ${count} players!`, "success");
  }
}

function handleApplyAllScoutChemistry() {
  const results = state.aiScoutResults;
  if (!results || !Array.isArray(results.chemistryRecommendations) || results.chemistryRecommendations.length === 0) {
    showToast("No chemistry recommendations available to apply.", "info");
    return;
  }

  let count = 0;
  results.chemistryRecommendations.forEach(rec => {
    const p1 = db.get(rec.player1Id) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.player1Name || "").toLowerCase().trim());
    const p2 = db.get(rec.player2Id) || db.getAll().find(p => p.name.toLowerCase().trim() === (rec.player2Name || "").toLowerCase().trim());

    if (p1 && p2) {
      const p1Partners = Array.isArray(p1.chemistryPartners) ? [...p1.chemistryPartners] : [];
      if (!p1Partners.includes(p2.id)) p1Partners.push(p2.id);

      const p2Partners = Array.isArray(p2.chemistryPartners) ? [...p2.chemistryPartners] : [];
      if (!p2Partners.includes(p1.id)) p2Partners.push(p1.id);

      db.update(p1.id, { chemistryPartners: p1Partners });
      db.update(p2.id, { chemistryPartners: p2Partners });
      count++;
    }
  });

  if (count > 0) {
    db.save();
    renderRosterView();

    // Mark all buttons as linked
    document.querySelectorAll(".btn-apply-chem-single").forEach(btn => {
      btn.disabled = true;
      btn.className = "px-3.5 py-1.5 rounded-xl bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold cursor-default flex items-center gap-1";
      btn.innerHTML = `<span>✓</span><span>Linked</span>`;
    });

    showToast(`🤝 Linked ${count} chemistry partner duos!`, "success");
  }
}


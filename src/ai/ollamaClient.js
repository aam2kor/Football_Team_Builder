import { testGeminiConnection, queryGeminiCoach, queryGeminiPureTeamSplit, queryGeminiLeagueInsights, refineDraftWithGemini, generateGeminiScoutRecommendations, generateGeminiPreMatchBuildUp, formatSectorWeightsExplanation, extractPositionalConstraints, GEMINI_DEFAULT_MODEL } from "./geminiClient.js";
import {
  formatLeagueSummaryForAi,
  computePlayerH2HRivalries,
  computePlayerJerseyWinRates,
  computeDefensiveLeakageStats,
  computeClutchScorers,
  computeDerbyTrends,
  computeTopWinningChemistries,
  computePlusMinusAndMoneyballStats,
  computeGiantKillersAndClosers,
  computeChemistryAndKryptoniteStats,
  computeMetaTacticalAnatomy
} from "../services/leagueService.js";

export const DEFAULT_AI_CONFIG = {
  provider: "ollama", // "ollama" | "gemini"
  endpoint: "http://localhost:11434",
  model: "qwen2.5-coder:1.5b",
  geminiApiKey: "",
  geminiModel: GEMINI_DEFAULT_MODEL,
  enabled: true
};

/**
 * Loads AI config from localStorage with defaults
 */
export function loadAiConfig() {
  try {
    const raw = localStorage.getItem("ftb_ai_config");
    if (raw) {
      return { ...DEFAULT_AI_CONFIG, ...JSON.parse(raw) };
    }
  } catch (e) {
    console.warn("Failed to load AI config from storage:", e);
  }
  return { ...DEFAULT_AI_CONFIG };
}

/**
 * Saves AI config to localStorage
 */
export function saveAiConfig(config) {
  try {
    localStorage.setItem("ftb_ai_config", JSON.stringify(config));
  } catch (e) {
    console.warn("Failed to save AI config to storage:", e);
  }
}

export { testGeminiConnection };

/**
 * Shared helper to call Ollama API with automatic CORS proxy fallback
 */
async function fetchOllamaApi(subpath, options = {}, preferredEndpoint = DEFAULT_AI_CONFIG.endpoint) {
  const cleanEndpoint = (preferredEndpoint || DEFAULT_AI_CONFIG.endpoint).replace(/\/+$/, "");
  const normalizedPath = subpath.startsWith("/") ? subpath : "/" + subpath;

  const candidates = [
    `/api/ollama${normalizedPath}`,
    `${cleanEndpoint}${normalizedPath}`
  ];

  const uniqueCandidates = [...new Set(candidates)];
  let lastError = null;

  for (const url of uniqueCandidates) {
    try {
      const res = await fetch(url, options);
      if (res.ok) {
        return res;
      }
      lastError = new Error(`HTTP ${res.status}: ${res.statusText}`);
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error("Failed to reach Ollama API");
}

/**
 * Tests connection to the local Ollama instance
 * @param {string} endpoint - e.g. "http://localhost:11434"
 * @param {string} model - e.g. "qwen2.5-coder:1.5b"
 * @returns {Promise<{ ok: boolean, error?: string, models?: string[] }>}
 */
export async function testOllamaConnection(endpoint = DEFAULT_AI_CONFIG.endpoint, model = DEFAULT_AI_CONFIG.model) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    const res = await fetchOllamaApi("/api/tags", {
      method: "GET",
      signal: controller.signal
    }, endpoint);
    clearTimeout(timeoutId);

    const data = await res.json();
    const modelList = (data.models || []).map(m => m.name);
    const hasModel = modelList.some(name => name.includes(model) || model.includes(name.split(":")[0]));

    return {
      ok: true,
      models: modelList,
      hasTargetModel: hasModel,
      targetModel: model
    };
  } catch (err) {
    let errorMsg = err.message || "Failed to reach Ollama";
    if (err.name === "AbortError") {
      errorMsg = "Connection timed out (Ollama not responding on port 11434)";
    } else if (errorMsg.includes("Failed to fetch") || errorMsg.includes("NetworkError")) {
      errorMsg = "Cannot connect to Ollama. Make sure Ollama is running (`ollama serve`).";
    }
    return { ok: false, error: errorMsg };
  }
}

/**
 * Unified test connection function supporting both Ollama and Gemini
 */
export async function testAiConnection(aiConfig = DEFAULT_AI_CONFIG) {
  if (aiConfig.provider === "gemini") {
    return testGeminiConnection(aiConfig.geminiApiKey, aiConfig.geminiModel);
  }
  return testOllamaConnection(aiConfig.endpoint, aiConfig.model);
}

/**
 * Robust JSON extractor that handles markdown blocks, trailing tokens, or truncated outputs
 */
export function extractJsonObject(rawText) {
  if (!rawText) return {};
  // 1. Direct parse attempt
  try { return JSON.parse(rawText); } catch (e) {}

  // 2. Remove markdown code fences
  let cleaned = rawText.replace(/```json/gi, "").replace(/```/g, "").trim();
  try { return JSON.parse(cleaned); } catch (e) {}

  // 3. Extract substring between first '{' and last '}'
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const sub = cleaned.substring(firstBrace, lastBrace + 1);
    try { return JSON.parse(sub); } catch (e) {}
  }

  // 4. Attempt to repair truncated JSON (e.g. missing closing quotes or brackets)
  if (firstBrace !== -1) {
    let partial = cleaned.substring(firstBrace);
    // Count open brackets
    const openBraces = (partial.match(/{/g) || []).length;
    const closeBraces = (partial.match(/}/g) || []).length;
    const openBrackets = (partial.match(/\[/g) || []).length;
    const closeBrackets = (partial.match(/\]/g) || []).length;
    
    if (openBrackets > closeBrackets) partial += "]".repeat(openBrackets - closeBrackets);
    if (openBraces > closeBraces) partial += "}".repeat(openBraces - closeBraces);
    try { return JSON.parse(partial); } catch (e) {}
  }

  // 5. Fallback: return raw text as coachBriefing without crashing
  return {
    coachBriefing: rawText.replace(/[{}[\]"]/g, "").trim() || "Tactically balanced lineup created."
  };
}

/**
 * Sends natural language coach instructions to Ollama or Gemini
 */
export async function queryAiCoach(userPrompt, players, context = {}, aiConfig = DEFAULT_AI_CONFIG) {
  if (aiConfig.provider === "gemini") {
    return queryGeminiCoach(userPrompt, players, context, aiConfig);
  }
  return queryOllamaCoach(userPrompt, players, context, aiConfig);
}

/**
 * Sends natural language coach instructions to Ollama qwen2.5-coder:1.5b
 * and returns structured constraints & tactical briefing.
 */
async function queryOllamaCoach(userPrompt, players, context = {}, aiConfig = DEFAULT_AI_CONFIG) {
  const endpoint = (aiConfig.endpoint || DEFAULT_AI_CONFIG.endpoint).replace(/\/+$/, "");
  const model = aiConfig.model || DEFAULT_AI_CONFIG.model;
  const teamAName = context.teamAName || "Voyagers";
  const teamBName = context.teamBName || "Boots & Beers";

  // Format individual player ratings (PAC, SHO, PAS, DRI, DEF, PHY, GK) compactly
  const detailedRoster = players.map(p => {
    const a = p.attributes || {};
    if (p.position === "GK") {
      return `• ${p.name} [GK | OVR:${p.ovr} | GK:${a.gk || 75} PAS:${a.pas || 60} PHY:${a.phy || 70}]`;
    }
    return `• ${p.name} [${p.position} | OVR:${p.ovr} | PAC:${a.pac || 70} SHO:${a.sho || 70} PAS:${a.pas || 70} DRI:${a.dri || 70} DEF:${a.def || 70} PHY:${a.phy || 70}]`;
  }).join("\n");

  const sectorExplanation = formatSectorWeightsExplanation(context.sectorWeights);

  const systemPrompt = `You are an elite football tactical coach. Analyze the user's instructions and player pool for an 8v8 match between ${teamAName} and ${teamBName}.
Available Players:
${detailedRoster}

${sectorExplanation}

Rules:
1. Pinned players: assign specific players to "${teamAName}" or "${teamBName}" ONLY if the user explicitly requested it or implied it strongly.
2. Pinned positions: if user specifies an on-pitch role/position (e.g. "keep Sanjay as GK", "play Alex as striker"), add { "player": "Sanjay", "position": "GK" } to pinnedPositions.
3. Separated players: if user wants players on opposite teams, pair them in separatedPairs.
4. Paired players: if user wants players together, pair them in pairedTogether.
5. Provide a 2-sentence pre-match tactical briefing explaining your strategy and highlighting a key player matchup based on sector potentials.

CRITICAL: You MUST respond ONLY with a valid JSON object matching this schema. No intro, no markdown explanation, no other text:
{
  "pinnedTeamA": ["PlayerName1"],
  "pinnedTeamB": ["PlayerName2"],
  "pinnedPositions": [{ "player": "PlayerName", "position": "GK" }],
  "separatedPairs": [["PlayerNameA", "PlayerNameB"]],
  "pairedTogether": [["PlayerNameC", "PlayerNameD"]],
  "coachBriefing": "Two-sentence tactical briefing and matchup preview."
}`;

  const payload = {
    model: model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ],
    stream: false,
    format: "json",
    options: {
      temperature: 0.1,
      num_predict: 350,
      num_ctx: 1536
    }
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetchOllamaApi("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    }, endpoint);
    clearTimeout(timeoutId);

    const data = await res.json();
    const content = (data.message?.content || "").trim();
    const parsed = extractJsonObject(content);

    const findIdByName = (nameOrId) => {
      if (!nameOrId) return null;
      const clean = nameOrId.toString().toLowerCase().trim();
      const direct = players.find(p => p.id.toLowerCase() === clean);
      if (direct) return direct.id;
      const nameMatch = players.find(p => p.name.toLowerCase().includes(clean) || clean.includes(p.name.toLowerCase().split(" ")[0]));
      return nameMatch ? nameMatch.id : null;
    };

    const pinnedA = new Set();
    const pinnedB = new Set();
    const separated = [];
    const paired = [];
    const pinnedPositions = {};

    (parsed.pinnedTeamA || []).forEach(name => {
      const id = findIdByName(name);
      if (id) pinnedA.add(id);
    });

    (parsed.pinnedTeamB || []).forEach(name => {
      const id = findIdByName(name);
      if (id) pinnedB.add(id);
    });

    (parsed.pinnedPositions || []).forEach(item => {
      if (item && item.player && item.position) {
        const id = findIdByName(item.player);
        const pos = (item.position || "").toUpperCase().trim();
        if (id && ["GK", "DEF", "MID", "FWD"].includes(pos)) {
          pinnedPositions[id] = pos;
        }
      }
    });

    // Guarantee extraction with rule-based regex fallback
    const regexPositions = extractPositionalConstraints(userPrompt, players);
    Object.assign(pinnedPositions, regexPositions);

    (parsed.separatedPairs || []).forEach(pair => {
      if (Array.isArray(pair) && pair.length >= 2) {
        const id1 = findIdByName(pair[0]);
        const id2 = findIdByName(pair[1]);
        if (id1 && id2 && id1 !== id2) separated.push([id1, id2]);
      }
    });

    (parsed.pairedTogether || []).forEach(pair => {
      if (Array.isArray(pair) && pair.length >= 2) {
        const id1 = findIdByName(pair[0]);
        const id2 = findIdByName(pair[1]);
        if (id1 && id2 && id1 !== id2) paired.push([id1, id2]);
      }
    });

    return {
      constraints: {
        pinnedA,
        pinnedB,
        pinnedTeamA: pinnedA,
        pinnedTeamB: pinnedB,
        separated,
        separatedPairs: separated,
        paired,
        pairedTogether: paired,
        pinnedPositions
      },
      coachBriefing: parsed.coachBriefing || parsed.tacticalStyle || "Balanced lineup generated based on matchday tactical requirements.",
      raw: parsed
    };
  } catch (err) {
    clearTimeout(timeoutId);
    let msg = err.message || "Failed to communicate with local AI";
    if (err.name === "AbortError") {
      msg = "AI Coach request timed out after 60s. Is Ollama running?";
    }
    throw new Error(msg);
  }
}

/**
 * Generates comprehensive tactical and historical league insights from match history.
 */
export async function queryLeagueInsights(matches = [], aiConfig = DEFAULT_AI_CONFIG, playerDb = []) {
  if (aiConfig.provider === "gemini") {
    return queryGeminiLeagueInsights(matches, { playerDb }, aiConfig);
  }
  return queryOllamaLeagueInsights(matches, aiConfig, playerDb);
}

async function queryOllamaLeagueInsights(matches = [], aiConfig = DEFAULT_AI_CONFIG, playerDb = []) {
  const endpoint = (aiConfig.endpoint || DEFAULT_AI_CONFIG.endpoint).replace(/\/+$/, "");
  const model = aiConfig.model || DEFAULT_AI_CONFIG.model;

  const leagueSummary = formatLeagueSummaryForAi(matches, null, playerDb);

  const rivalries = computePlayerH2HRivalries(matches, 2);
  const chemistries = computeTopWinningChemistries(matches);
  const clutch = computeClutchScorers(matches);
  const defensive = computeDefensiveLeakageStats(matches, 3);
  const jerseyStats = computePlayerJerseyWinRates(matches).filter(p => p.totalMatches >= 2 && p.voyagers.matches > 0 && p.boots.matches > 0);
  const trends = computeDerbyTrends(matches);
  const moneyball = computePlusMinusAndMoneyballStats(matches, playerDb);
  const giantKillers = computeGiantKillersAndClosers(matches);
  const chemKrypto = computeChemistryAndKryptoniteStats(matches, 2);
  const metaTactics = computeMetaTacticalAnatomy(matches, playerDb);

  const topRivalry = rivalries[0] || { p1: "Abey", p2: "Anoop", matches: 4, p1Wins: 2, p2Wins: 1, draws: 1 };
  const topKrypto = chemKrypto.kryptoniteRivalries[0];
  const topDuo = chemistries[0] || { p1: "Vinay", p2: "Sreekanth", wins: 2 };
  const topCursed = chemKrypto.cursedDuos[0];
  const topClutch = clutch.clutchScorers[0] || { name: "Sanjay", clutchGoals: 3 };
  const topGkiller = giantKillers.giantKillers[0];
  const topDef = defensive[0] || { name: "Mathai", goalsAgainstPerMatch: 3.5 };
  const topPm = moneyball.plusMinusLeaders[0];
  const topGem = moneyball.overperformers[0];
  const topTiger = moneyball.underperformers[0];
  const topJersey = jerseyStats[0] || { name: "Abey", voyagers: { winRate: 50 }, boots: { winRate: 33 } };

  const defaultRivalryText = topKrypto
    ? `Kryptonite Alert: ${topKrypto.dominant} has dominated ${topKrypto.victim} in ${topKrypto.matches} head-to-head clashes (${topKrypto.domWins}W-${topKrypto.draws}D-${topKrypto.vicWins}L, ${topKrypto.domWinRate}% win rate, ${topKrypto.goalDiff > 0 ? '+' : ''}${topKrypto.goalDiff} GD).`
    : `${topRivalry.p1} and ${topRivalry.p2} have clashed in ${topRivalry.matches} direct matchups (${topRivalry.p1} ${topRivalry.p1Wins}W - ${topRivalry.draws}D - ${topRivalry.p2Wins}W ${topRivalry.p2}).`;

  const defaultPartnerText = topCursed
    ? `Golden Duo ${topDuo.p1} & ${topDuo.p2} boast ${topDuo.wins} joint wins, whereas Cursed Pairing ${topCursed.p1} & ${topCursed.p2} have struggled together (${topCursed.wins}W-${topCursed.draws}D-${topCursed.losses}L, ${topCursed.goalDiff} GD).`
    : `${topDuo.p1} & ${topDuo.p2} boast a lethal joint record with ${topDuo.wins} wins when paired on the same side.`;

  const defaultClutchText = topGkiller
    ? `${topClutch.name} leads tight games with ${topClutch.clutchGoals} clutch goals, while Giant Killer ${topGkiller.name} has pulled off ${topGkiller.adverseWins} underdog win(s) (${topGkiller.adverseWinRate}% win rate when rated weaker).`
    : `${topClutch.name} leads high-pressure moments with ${topClutch.clutchGoals} clutch goals in 1-goal margin games, while CP & Vinay hold hat-trick honours.`;

  const defaultDefText = topPm
    ? `${topDef.name} anchors the backline (${topDef.goalsAgainstPerMatch} GA/match), while ${topPm.name} leads the league in on-pitch Plus/Minus impact at ${topPm.plusMinusPerMatch > 0 ? '+' : ''}${topPm.plusMinusPerMatch} GD/match.`
    : `${topDef.name} anchors defensive stability with an impressive ${topDef.goalsAgainstPerMatch} goals conceded per match.`;

  const defaultMoneyballText = topGem
    ? `${topGem.name} (${topGem.ovr} OVR) is the premier Moneyball gem with a ${topGem.winRate}% win rate (vs ${topGem.expectedWinRate}% expected) and ${topGem.plusMinusPerMatch > 0 ? '+' : ''}${topGem.plusMinusPerMatch} GD/match${topTiger ? `, while ${topTiger.name} (${topTiger.ovr} OVR) sits at ${topTiger.winRate}% (${topTiger.plusMinusPerMatch} GD/M)` : ''}.`
    : `Mid-tier OVR workhorses consistently outperform paper ratings through high-tempo two-way transitions.`;

  const defaultMetaText = `${metaTactics.topSector.label} is the #1 match-winning sector (${metaTactics.topSector.winConversionRate}% win rate when leading), paired with ${metaTactics.topAttribute.label} (${metaTactics.topAttribute.winConversionRate}% win conversion).`;

  const systemPrompt = `You are a sharp football pundit, Moneyball scout, and tactician for Third Half United League.
Match & Player History:
${leagueSummary}

Provide concrete, data-grounded insights strictly based on match history and player database attributes.
Respond with pure JSON matching this exact schema:
{
  "headline": "Punchy 1-line headline summarizing the derby status, Moneyball standouts, and tactical meta",
  "rivalryInsight": "1-2 sentences highlighting the sharpest Kryptonite H2H rivalry with win/loss record and goal diff",
  "partnershipInsight": "1-2 sentences contrasting a lethal Golden Duo with a Cursed Pairing that struggles together",
  "clutchScorerInsight": "1-2 sentences on clutch goalscorers, hat-tricks, and Giant Killer underdog winners",
  "defensiveInsight": "1-2 sentences on defensive lockdown vs goals conceded leakage and Plus/Minus (+/-) impact leaders",
  "jerseyParadoxInsight": "1-2 sentences on surprising win rate differences when wearing Voyagers vs Boots & Beers jerseys",
  "derbyDynamicInsight": "1-2 sentences forecasting derby pace and underdog upset rate",
  "moneyballInsight": "1-2 sentences on Moneyball Overperformers beating their FIFA OVR vs underperforming high-OVR stars",
  "metaTacticalInsight": "1-2 sentences explaining which sector and attribute actually convert into derby wins"
}
Rules: Be concise, cite exact player names and figures from data.`;

  const payload = {
    model: model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: "Analyze personal H2H rivalries, Golden vs Cursed partnerships, clutch scorers & Giant Killers, Plus/Minus & defensive leakage, Moneyball OVR value, and Meta-Tactical derby win rates." }
    ],
    stream: false,
    format: "json",
    options: {
      temperature: 0.15,
      num_predict: 550,
      num_ctx: 2048
    }
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetchOllamaApi("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    }, endpoint);
    clearTimeout(timeoutId);

    const data = await res.json();
    const content = (data.message?.content || "").trim();

    // Parse JSON safely
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      let cleaned = content.replace(/```json/gi, "").replace(/```/g, "").trim();
      const first = cleaned.indexOf("{");
      const last = cleaned.lastIndexOf("}");
      if (first !== -1 && last > first) {
        parsed = JSON.parse(cleaned.substring(first, last + 1));
      } else {
        parsed = {};
      }
    }

    return {
      headline: parsed.headline || `${metaTactics.topSector.label} Rules the Meta as ${topGem ? topGem.name : 'Underdogs'} Defy the Odds`,
      rivalryInsight: parsed.rivalryInsight || defaultRivalryText,
      partnershipInsight: parsed.partnershipInsight || defaultPartnerText,
      clutchScorerInsight: parsed.clutchScorerInsight || defaultClutchText,
      defensiveInsight: parsed.defensiveInsight || defaultDefText,
      jerseyParadoxInsight: parsed.jerseyParadoxInsight || `${topJersey.name} exhibits a stark jersey win rate contrast: ${topJersey.voyagers.winRate}% with Voyagers vs ${topJersey.boots.winRate}% with Boots & Beers.`,
      derbyDynamicInsight: parsed.derbyDynamicInsight || `Across ${trends.totalMatches} matches (${trends.avgGoalsPerMatch} goals/match), underdogs have pulled off a ${giantKillers.leagueUpsetSummary.upsetRate}% upset rate against paper favorites!`,
      moneyballInsight: parsed.moneyballInsight || defaultMoneyballText,
      metaTacticalInsight: parsed.metaTacticalInsight || defaultMetaText
    };
  } catch (err) {
    clearTimeout(timeoutId);
    console.warn("Ollama league insights call failed, generating data-driven fallback:", err);
    return {
      headline: `${metaTactics.topSector.label} Rules the Meta as ${topGem ? topGem.name : 'Underdogs'} Defy the Odds`,
      rivalryInsight: defaultRivalryText,
      partnershipInsight: defaultPartnerText,
      clutchScorerInsight: defaultClutchText,
      defensiveInsight: defaultDefText,
      jerseyParadoxInsight: `${topJersey.name} shows notable jersey polarity (${topJersey.voyagers.winRate}% win rate as Voyager vs ${topJersey.boots.winRate}% with Boots & Beers).`,
      derbyDynamicInsight: `Across ${trends.totalMatches} matches (${trends.avgGoalsPerMatch} goals/match), underdogs have pulled off a ${giantKillers.leagueUpsetSummary.upsetRate}% upset rate against paper favorites!`,
      moneyballInsight: defaultMoneyballText,
      metaTacticalInsight: defaultMetaText
    };
  }
}

/**
 * Reviews a balanced first draft and suggests tactical player swaps based on user instructions.
 */
export async function refineDraftWithAi(userPrompt, teamA = [], teamB = [], context = {}, aiConfig = DEFAULT_AI_CONFIG) {
  if (aiConfig.provider === "gemini") {
    return refineDraftWithGemini(userPrompt, teamA, teamB, context, aiConfig);
  }
  return refineDraftWithOllama(userPrompt, teamA, teamB, context, aiConfig);
}

async function refineDraftWithOllama(userPrompt, teamA = [], teamB = [], context = {}, aiConfig = DEFAULT_AI_CONFIG) {
  const endpoint = (aiConfig.endpoint || DEFAULT_AI_CONFIG.endpoint).replace(/\/+$/, "");
  const model = aiConfig.model || DEFAULT_AI_CONFIG.model;

  const teamAName = context.teamAName || "Voyagers";
  const teamBName = context.teamBName || "Boots & Beers";
  const statsA = context.statsA || {};
  const statsB = context.statsB || {};

  const formatRoster = (players) => players.map(p => {
    const a = p.effectiveAttributes || p.attributes || {};
    return `  - ${p.name} (${p.position}, OVR: ${p.effectiveOvr || p.ovr}, SHO: ${a.sho ?? 70}, DEF: ${a.def ?? 70}, PAS: ${a.pas ?? 75}, PAC: ${a.pac ?? 75})`;
  }).join("\n");

  const statsSummary = (statsA.avgOvr && statsB.avgOvr) ? `
CURRENT CALCULATED TEAM POTENTIALS:
- [${teamAName}]: Effective OVR: ${statsA.avgOvr} | ⚔️ Attack: ${statsA.attack} | ⚙️ Midfield: ${statsA.midfield} | 🛡️ Defense (incl GK): ${statsA.defense} (Best GK: ${statsA.goalkeeping}, Chemistry Boost: +${statsA.synergyBoost || 0} OVR)
- [${teamBName}]: Effective OVR: ${statsB.avgOvr} | ⚔️ Attack: ${statsB.attack} | ⚙️ Midfield: ${statsB.midfield} | 🛡️ Defense (incl GK): ${statsB.defense} (Best GK: ${statsB.goalkeeping}, Chemistry Boost: +${statsB.synergyBoost || 0} OVR)
` : "";

  const sectorExplanation = formatSectorWeightsExplanation(context.sectorWeights);

  const systemPrompt = `You are an elite football tactical coach refining an active 8v8 match draft.

ABSOLUTE STRICT RESTRICTION:
- There are ONLY ${teamA.length + teamB.length} players available today: exactly ${teamA.length} on ${teamAName} and ${teamB.length} on ${teamBName} as listed below.
- NO OTHER PLAYERS EXIST. You are STRICTLY FORBIDDEN from bringing in, naming, or recommending ANY player who is not in the rosters below.
- Every swap MUST be 1 player currently on ${teamAName} exchanged with 1 player currently on ${teamBName}.

CURRENT DRAFT ROSTERS:
[${teamAName} Active Squad]:
${formatRoster(teamA)}

[${teamBName} Active Squad]:
${formatRoster(teamB)}
${statsSummary}
${sectorExplanation}
${context.leagueSummary ? `\nActive Squad Form Context:\n${context.leagueSummary}\n` : ""}
USER TACTICAL DIRECTIVE: "${userPrompt}"

YOUR MISSION:
Propose 1 or 2 player swaps between the active squad of ${teamAName} and active squad of ${teamBName} to satisfy: "${userPrompt}".
In your reviewCommentary, cite the sector dynamics (Attack, Midfield, Defense, or OVR) you chose to rebalance and explain the tactical impact of the swaps.
Do NOT say "no swaps needed". You must execute concrete player swaps that fulfill the user's tactical instructions while keeping the overall match competitive and balanced.

SWAP RULES:
1. In each swap, one player MUST be from ${teamAName} and the other player MUST be from ${teamBName}.
2. Use EXACT player names as listed in the active squads above.
3. Swapping players of comparable roles (e.g. FWD for FWD, or MID for MID) preserves overall team balance.

Respond with pure JSON matching this exact schema:
{
  "reviewCommentary": "Tactical explanation of the swaps between the active players to satisfy the directive",
  "swaps": [
    {
      "playerFromTeamA": "Player name from ${teamAName} Active Squad",
      "playerFromTeamB": "Player name from ${teamBName} Active Squad",
      "rationale": "Tactical reason for this swap"
    }
  ]
}`;

  const payload = {
    model: model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: `Execute tactical player swaps between the two active squads to fulfill: "${userPrompt}"` }
    ],
    stream: false,
    format: "json",
    options: {
      temperature: 0.25,
      num_predict: 350,
      num_ctx: 1536
    }
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetchOllamaApi("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    }, endpoint);
    clearTimeout(timeoutId);

    const data = await res.json();
    const rawContent = (data.message?.content || "").trim();

    let parsed = extractJsonObject(rawContent);
    if (!parsed) {
      parsed = {
        reviewCommentary: "Draft reviewed and tactically aligned with your instructions.",
        swaps: []
      };
    }

    const matchPlayer = (team, nameStr) => {
      if (!nameStr) return null;
      const clean = nameStr.toLowerCase().replace(/\s*\([^)]*\)/g, "").trim();
      let found = team.find(p => p.name.toLowerCase().trim() === clean);
      if (found) return found;
      found = team.find(p => p.name.toLowerCase().includes(clean) || clean.includes(p.name.toLowerCase()));
      if (found) return found;
      const first = clean.split(" ")[0];
      return team.find(p => p.name.toLowerCase().split(" ")[0] === first) || null;
    };

    const validSwaps = [];
    (parsed.swaps || []).forEach(s => {
      let pA = matchPlayer(teamA, s.playerFromTeamA);
      let pB = matchPlayer(teamB, s.playerFromTeamB);

      // Check if LLM reversed Team A and Team B keys
      if (!pA || !pB) {
        const revA = matchPlayer(teamA, s.playerFromTeamB);
        const revB = matchPlayer(teamB, s.playerFromTeamA);
        if (revA && revB) {
          pA = revA;
          pB = revB;
        }
      }

      if (pA && pB && pA.id !== pB.id) {
        validSwaps.push({
          playerFromTeamA: pA.name,
          playerFromTeamB: pB.name,
          rationale: s.rationale || "Tactical adjustment"
        });
      }
    });

    return {
      reviewCommentary: parsed.reviewCommentary || "Draft tactically refined according to instructions.",
      swaps: validSwaps
    };
  } catch (err) {
    clearTimeout(timeoutId);
    throw new Error(err.message || "Failed to refine draft with AI Coach");
  }
}

/**
 * Heuristic scout recommendation generator that analyzes league records directly
 * (used as robust fallback or instant baseline).
 */
export function generateHeuristicScoutRecommendations(scoutData) {
  const { playerProfiles = [], duoList = [] } = scoutData;
  const attributeRecommendations = [];
  const chemistryRecommendations = [];

  // 1. Two-Way Calibration: Upgrades (Buffs) & Downgrades (Nerfs)
  playerProfiles.forEach(p => {
    const s = p.leagueStats || {};
    const goals = s.goals || 0;
    const matches = s.matches || 0;
    const winRate = s.winRate || 0;
    const goalsAgainst = s.goalsAgainst || 0;
    const goalDiff = s.goalDifference || 0;
    const gaPerMatch = matches > 0 ? goalsAgainst / matches : 0;
    const bc = s.balanceContext || {};
    const a = p.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70, gk: 20 };

    if (matches < 2) return; // Minimum 2 matches required for reliable calibration

    // --- UPGRADES ---
    if (goals >= 2 && (goals / matches) >= 0.60 && a.sho < 92) {
      // Lethal Finisher
      const shoBoost = goals >= 5 ? 8 : goals >= 3 ? 6 : 4;
      const pacBoost = 3;
      const driBoost = 2;
      const suggestedOvr = Math.min(95, p.ovr + (goals >= 5 ? 3 : 2));
      attributeRecommendations.push({
        playerId: p.id,
        playerName: p.name,
        calibrationType: "upgrade",
        reason: `Lethal finishing form: ${goals} goals in ${matches} matches (${(goals / matches).toFixed(2)} G/M).`,
        currentOvr: p.ovr,
        suggestedOvr,
        attributeDiffs: { sho: `+${shoBoost}`, pac: `+${pacBoost}`, dri: `+${driBoost}` },
        suggestedAttributes: {
          pac: Math.min(99, a.pac + pacBoost),
          sho: Math.min(99, a.sho + shoBoost),
          pas: a.pas,
          dri: Math.min(99, a.dri + driBoost),
          def: a.def,
          phy: Math.min(99, a.phy + 2),
          gk: a.gk || 20
        }
      });
    } else if (bc.adverseMatches >= 2 && bc.adverseWinRate >= 50) {
      // Handicap Resistance Anchor (Won/drew under adverse sector balance)
      const defBoost = 3;
      const phyBoost = 4;
      const pacBoost = 2;
      const suggestedOvr = Math.min(95, p.ovr + 2);
      attributeRecommendations.push({
        playerId: p.id,
        playerName: p.name,
        calibrationType: "upgrade",
        reason: `Handicap Resilience: Defied pre-match sector balance deficits with ${bc.adverseWins}W in ${bc.adverseMatches} adverse matches (${bc.adverseWinRate}% win rate).`,
        currentOvr: p.ovr,
        suggestedOvr,
        attributeDiffs: { phy: `+${phyBoost}`, def: `+${defBoost}`, pac: `+${pacBoost}` },
        suggestedAttributes: {
          pac: Math.min(99, a.pac + pacBoost),
          sho: a.sho,
          pas: a.pas,
          dri: a.dri,
          def: Math.min(99, a.def + defBoost),
          phy: Math.min(99, a.phy + phyBoost),
          gk: a.gk || 20
        }
      });
    } else if (winRate >= 70 && (p.position === "DEF" || p.position === "MID") && a.def < 90) {
      // Defensive/Midfield winning anchor
      const defBoost = 4;
      const phyBoost = 4;
      const suggestedOvr = Math.min(95, p.ovr + 2);
      attributeRecommendations.push({
        playerId: p.id,
        playerName: p.name,
        calibrationType: "upgrade",
        reason: `Defensive anchor with dominant ${winRate}% win rate across ${matches} matches.`,
        currentOvr: p.ovr,
        suggestedOvr,
        attributeDiffs: { def: `+${defBoost}`, phy: `+${phyBoost}` },
        suggestedAttributes: {
          pac: a.pac,
          sho: a.sho,
          pas: a.pas,
          dri: a.dri,
          def: Math.min(99, a.def + defBoost),
          phy: Math.min(99, a.phy + phyBoost),
          gk: a.gk || 20
        }
      });
    } 
    // --- DOWNGRADES ---
    else if ((p.position === "FWD" || a.sho >= 74) && goals === 0 && (goalDiff <= -1 || s.losses >= 1)) {
      // Cold Attacker (0 goals despite high SHO)
      const shoNerf = 5;
      const pacNerf = 2;
      const suggestedOvr = Math.max(65, p.ovr - 2);
      attributeRecommendations.push({
        playerId: p.id,
        playerName: p.name,
        calibrationType: "downgrade",
        reason: `Underperforming finisher: 0 goals across ${matches} fixtures despite ${a.sho} starting SHO rating.`,
        currentOvr: p.ovr,
        suggestedOvr,
        attributeDiffs: { sho: `-${shoNerf}`, pac: `-${pacNerf}` },
        suggestedAttributes: {
          pac: Math.max(50, a.pac - pacNerf),
          sho: Math.max(50, a.sho - shoNerf),
          pas: a.pas,
          dri: a.dri,
          def: a.def,
          phy: a.phy,
          gk: a.gk || 20
        }
      });
    } else if ((p.position === "DEF" || a.def >= 75) && s.losses >= 2 && gaPerMatch >= 4.0 && !(bc.adverseMatches >= 2 && bc.adverseWinRate === 0)) {
      // Leaky Backline Defender (only if not heavily victimized by adverse team handicaps)
      const defNerf = 4;
      const phyNerf = 2;
      const suggestedOvr = Math.max(65, p.ovr - 2);
      attributeRecommendations.push({
        playerId: p.id,
        playerName: p.name,
        calibrationType: "downgrade",
        reason: `Defensive leakage: Team conceded ${gaPerMatch.toFixed(1)} GA/M with ${s.losses} losses across ${matches} fixtures.`,
        currentOvr: p.ovr,
        suggestedOvr,
        attributeDiffs: { def: `-${defNerf}`, phy: `-${phyNerf}` },
        suggestedAttributes: {
          pac: a.pac,
          sho: a.sho,
          pas: a.pas,
          dri: a.dri,
          def: Math.max(50, a.def - defNerf),
          phy: Math.max(50, a.phy - phyNerf),
          gk: a.gk || 20
        }
      });
    } else if (matches >= 3 && p.ovr >= 76 && winRate <= 25) {
      // Reputation vs Impact Regression
      const suggestedOvr = Math.max(65, p.ovr - 2);
      attributeRecommendations.push({
        playerId: p.id,
        playerName: p.name,
        calibrationType: "downgrade",
        reason: `Rating regression: ${p.ovr} OVR rating exceeds empirical win impact (${winRate}% win rate over ${matches} fixtures).`,
        currentOvr: p.ovr,
        suggestedOvr,
        attributeDiffs: { pac: "-2", pas: "-2", phy: "-2" },
        suggestedAttributes: {
          pac: Math.max(50, a.pac - 2),
          sho: a.sho,
          pas: Math.max(50, a.pas - 2),
          dri: a.dri,
          def: a.def,
          phy: Math.max(50, a.phy - 2),
          gk: a.gk || 20
        }
      });
    }
  });

  // 2. Identify top winning duos who are not yet chemistry partners
  duoList.forEach(d => {
    if (d.matches >= 2 && d.winRate >= 65) {
      const p1 = playerProfiles.find(p => p.name.toLowerCase().trim() === d.p1Name.toLowerCase().trim());
      const p2 = playerProfiles.find(p => p.name.toLowerCase().trim() === d.p2Name.toLowerCase().trim());
      if (p1 && p2) {
        const alreadyPartners = (p1.chemistryPartners || []).includes(p2.id) || (p2.chemistryPartners || []).includes(p1.id);
        if (!alreadyPartners) {
          chemistryRecommendations.push({
            player1Id: p1.id,
            player1Name: p1.name,
            player2Id: p2.id,
            player2Name: p2.name,
            reason: `Proven winning partnership: ${d.wins} wins in ${d.matches} games together (${d.winRate}% win rate, ${d.goalsFor} goals).`,
            winRate: d.winRate,
            matchesTogether: d.matches
          });
        }
      }
    }
  });

  return {
    scoutSummary: `Scout analysis completed on recent fixtures. Evaluated standout performers (upgrades), handicap resilience, and overrated underperformers (downgrades).`,
    attributeRecommendations: attributeRecommendations.slice(0, 10),
    chemistryRecommendations: chemistryRecommendations.slice(0, 4)
  };
}

/**
 * AI Scout analysis via Local Ollama
 */
export async function generateOllamaScoutRecommendations(scoutData, aiConfig = {}) {
  const endpoint = aiConfig.endpoint || DEFAULT_AI_CONFIG.endpoint;
  const model = aiConfig.model || DEFAULT_AI_CONFIG.model;

  const { playerProfiles = [], duoList = [], h2h = {} } = scoutData;

  const playerRosterSummary = playerProfiles.map(p => {
    const s = p.leagueStats || {};
    const a = p.attributes || {};
    const bc = s.balanceContext || {};
    const balanceStr = bc.totalWithBalance > 0 
      ? ` | Handicap: ${bc.adverseWins}W/${bc.adverseMatches}M, Adv: ${bc.favoredWins}W/${bc.favoredMatches}M`
      : "";
    return `• ${p.name} (ID: ${p.id}, Pos: ${p.position}, OVR: ${p.ovr}): ${s.matches}M (${s.wins}W-${s.losses}L, WinRate:${s.winRate}%), Goals:${s.goals}, Conceded:${s.goalsAgainst}${balanceStr} | Attr: PAC:${a.pac} SHO:${a.sho} PAS:${a.pas} DRI:${a.dri} DEF:${a.def} PHY:${a.phy}`;
  }).join("\n");

  const duoSummary = duoList.slice(0, 8).map(d =>
    `• ${d.p1Name} & ${d.p2Name}: ${d.matches} matches, ${d.wins} wins (${d.winRate}%)`
  ).join("\n");

  const prompt = `You are the Chief Scout for the Third Half United League.
Analyze player performance from past league fixtures, taking into account pre-match sector balance handicaps, and recommend realistic attribute upgrades (for standout performers and handicap-defying anchors) and downgrades (for overrated underperformers with 0 goals or high goals conceded), along with Chemistry Partner duos.

LEAGUE H2H: ${h2h.voyagersWins || 0}W Voyagers vs ${h2h.bootsWins || 0}W Boots & Beers (${h2h.totalMatches || 4} matches)

PLAYER STATS & HANDICAP CONTEXT:
${playerRosterSummary}

TOP DUOS:
${duoSummary || "None"}

GUIDELINES:
1. Reward players who won or performed well despite pre-match sector handicaps (+DEF/+PHY/+PAC).
2. Do not unfairly downgrade defenders if they played under huge sector deficits.
3. Downgrade cold attackers (0 goals) and leaky defenses (-SHO, -DEF, -OVR).
4. Recommend winning duos (win rate >= 65%) as chemistry partners.

Respond strictly with valid JSON format:
{
  "scoutSummary": "2-3 sentences covering standout performers and necessary downward recalibrations.",
  "attributeRecommendations": [
    {
      "playerId": "string",
      "playerName": "string",
      "calibrationType": "upgrade",
      "reason": "Clear explanation",
      "currentOvr": 80,
      "suggestedOvr": 83,
      "attributeDiffs": { "sho": "+8", "pac": "+3" },
      "suggestedAttributes": { "pac": 85, "sho": 84, "pas": 78, "dri": 82, "def": 50, "phy": 78, "gk": 15 }
    }
  ],
  "chemistryRecommendations": [
    {
      "player1Id": "string",
      "player1Name": "string",
      "player2Id": "string",
      "player2Name": "string",
      "reason": "Why they have high synergy",
      "winRate": 75,
      "matchesTogether": 3
    }
  ]
}`;

  const payload = {
    model: model,
    messages: [
      {
        role: "system",
        content: "You are an expert football scout. Output valid JSON only, no markdown, no prose."
      },
      {
        role: "user",
        content: prompt
      }
    ],
    format: "json",
    stream: false,
    options: {
      temperature: 0.3,
      num_predict: 1024,
      num_ctx: 2048
    }
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetchOllamaApi("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    }, endpoint);
    clearTimeout(timeoutId);

    const data = await res.json();
    const rawContent = (data.message?.content || "").trim();
    let parsed = extractJsonObject(rawContent);

    if (!parsed || !Array.isArray(parsed.attributeRecommendations)) {
      return generateHeuristicScoutRecommendations(scoutData);
    }

    return {
      scoutSummary: parsed.scoutSummary || "AI Scout analyzed recent league fixtures.",
      attributeRecommendations: Array.isArray(parsed.attributeRecommendations) ? parsed.attributeRecommendations : [],
      chemistryRecommendations: Array.isArray(parsed.chemistryRecommendations) ? parsed.chemistryRecommendations : []
    };
  } catch (err) {
    clearTimeout(timeoutId);
    console.warn("Ollama scout failed, falling back to heuristic scout:", err);
    return generateHeuristicScoutRecommendations(scoutData);
  }
}

/**
 * Unified AI Scout Entry Point: Routes to Gemini or Ollama depending on user configuration.
 */
export async function getAiScoutRecommendations(scoutData, aiConfig = DEFAULT_AI_CONFIG) {
  if (aiConfig.provider === "gemini") {
    try {
      return await generateGeminiScoutRecommendations(scoutData, aiConfig);
    } catch (err) {
      console.warn("Gemini scout call failed, falling back to heuristic:", err);
      return generateHeuristicScoutRecommendations(scoutData);
    }
  } else {
    return await generateOllamaScoutRecommendations(scoutData, aiConfig);
  }
}

/**
 * Unified Direct Pure AI Squad Selection: Routes to Gemini or Ollama to directly build teams without math balancer.
 */
export async function queryAiPureTeamSplit(userPrompt, players, context = {}, aiConfig = DEFAULT_AI_CONFIG) {
  if (aiConfig.provider === "gemini") {
    return queryGeminiPureTeamSplit(userPrompt, players, context, aiConfig);
  }
  return queryOllamaPureTeamSplit(userPrompt, players, context, aiConfig);
}

/**
 * Pure AI Squad Selection via local Ollama LLM
 */
async function queryOllamaPureTeamSplit(userPrompt, players, context = {}, aiConfig = DEFAULT_AI_CONFIG) {
  const endpoint = (aiConfig.endpoint || DEFAULT_AI_CONFIG.endpoint).replace(/\/+$/, "");
  const model = aiConfig.model || DEFAULT_AI_CONFIG.model;
  const teamAName = context.teamAName || "Voyagers";
  const teamBName = context.teamBName || "Boots & Beers";
  const targetTeamSize = context.targetTeamSize || Math.floor(players.length / 2);
  const gkMode = context.gkMode || "rotating";
  const formationStrategy = context.formationStrategy || "dynamic";

  const rosterSection = context.dossierText || players.map(p => {
    const a = p.attributes || {};
    const setting = (context.matchdaySettings && context.matchdaySettings[p.id]) || {};
    const form = setting.form || p.form || "neutral";
    const fit = setting.fitness !== undefined ? setting.fitness : (p.fitness || 100);
    const gkRole = setting.gkRole || (setting.canRotateGk === false ? "outfield_only" : "willing");
    const chem = (p.chemistryPartners || []).join(", ") || "None";
    return `• "${p.name}" [Pos: ${p.position}/${p.secondaryPosition || p.position}, GK Role: ${gkRole}, OVR: ${p.ovr}, PAC: ${a.pac || 70}, SHO: ${a.sho || 70}, PAS: ${a.pas || 70}, DRI: ${a.dri || 70}, DEF: ${a.def || 70}, PHY: ${a.phy || 70}, GK: ${a.gk || 20}, Form: ${form}, Fit: ${fit}%, Chem: [${chem}]]`;
  }).join("\n");

  const sectorExplanation = formatSectorWeightsExplanation(context.sectorWeights);
  const auditCorrectionBlock = context.auditFeedback
    ? `\nMANDATORY SELF-CORRECTION AUDIT FEEDBACK:\n${context.auditFeedback}\nAdjust with targeted 1-2 player swaps to fix these exact issues.\n`
    : "";

  const systemPrompt = `You are a world-class football tactical director. Autonomously assign all ${players.length} players into two tightly balanced teams for ${teamAName} and ${teamBName} (${targetTeamSize} players each).
GK Mode: ${gkMode} | Formation Strategy: ${formationStrategy}
Primary objective: equalize ATTACK, MIDFIELD, and DEFENSE & GK sectors (target delta <= 2.5), respect GK_ONLY (1 per team if 2) and OUTFIELD_ONLY flags, balance positive chemistry (Golden Duos), and split negative chemistry (Cursed Pairings).

${rosterSection}
${!context.dossierText && context.leagueSummary ? `\nRecent League & Derby Context:\n${context.leagueSummary}\n` : ""}
${sectorExplanation}
${auditCorrectionBlock}
CRITICAL: Return ONLY valid JSON:
{
  "teamA": ["PlayerName1", ...],
  "teamB": ["PlayerName2", ...],
  "formationA": "1-3-3-1",
  "formationB": "1-3-3-1",
  "insightsApplied": {
    "positiveChemistry": "...",
    "negativeChemistryAvoided": "...",
    "gkAndFitnessPlan": "...",
    "balanceSummary": "..."
  },
  "tacticalRationale": "2-3 sentence analysis of the matchup and sector strengths.",
  "coachBriefing": "2-sentence pre-match locker-room speech."
}`;

  const payload = {
    model: model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt || `Construct tightly balanced derby starting lineups for ${teamAName} and ${teamBName} across Attack, Midfield, and Defense.` }
    ],
    stream: false,
    format: "json",
    options: {
      temperature: context.auditFeedback ? 0.1 : 0.2,
      num_predict: 800,
      num_ctx: 4096
    }
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);

  try {
    const res = await fetchOllamaApi("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    }, endpoint);
    clearTimeout(timeoutId);

    const data = await res.json();
    const content = (data.message?.content || "").trim();
    const parsed = extractJsonObject(content);

    return {
      teamANames: Array.isArray(parsed.teamA) ? parsed.teamA : [],
      teamBNames: Array.isArray(parsed.teamB) ? parsed.teamB : [],
      formationA: parsed.formationA || null,
      formationB: parsed.formationB || null,
      insightsApplied: parsed.insightsApplied || null,
      tacticalRationale: parsed.tacticalRationale || "",
      coachBriefing: parsed.coachBriefing || parsed.tacticalRationale || ""
    };
  } catch (err) {
    clearTimeout(timeoutId);
    throw err;
  }
}

/**
 * Deterministic funny & inspiring Pre-Match Build-Up fallback (when LLM is offline/unavailable).
 */
export function buildLocalPreMatchBuildUp(ctx) {
  const aName = ctx.teamAName || "Voyagers";
  const bName = ctx.teamBName || "Boots & Beers";
  const banterPoints = [];

  if (ctx.activeGrudges?.length > 0) {
    const g = ctx.activeGrudges[0];
    banterPoints.push(`🔥 Grudge Watch: ${g.dominant} holds a ruthless ${g.domWins}W-${g.draws}D-${g.vicWins}L record against ${g.victim}. Time for ${g.victim} to rewrite the script or buy the post-match drinks!`);
  }
  const cursedA = ctx.teamACursedDuos?.[0];
  const cursedB = ctx.teamBCursedDuos?.[0];
  if (cursedA || cursedB) {
    const c = cursedA || cursedB;
    const tLabel = cursedA ? aName : bName;
    banterPoints.push(`🚨 Curse Alert on ${tLabel}: ${c.p1} & ${c.p2} (${c.wins}W-${c.losses}L together, GD ${c.goalDiff}) are back on the same team — bold strategy, let's see if tonight breaks the jinx!`);
  }
  const goldA = ctx.teamAGoldenDuos?.[0];
  const goldB = ctx.teamBGoldenDuos?.[0];
  if (goldA || goldB) {
    const g = goldA || goldB;
    const tLabel = goldA ? aName : bName;
    banterPoints.push(`⚡ Telepathy Warning: ${tLabel} reunited ${g.p1} & ${g.p2} (${g.wins}W-${g.losses}L, ${g.winRate}% win rate). Defenders, keep your heads on a swivel.`);
  }
  if (ctx.matchdayQuirks?.length > 0) {
    banterPoints.push(`🎙️ Locker-Room Intel: ${ctx.matchdayQuirks.slice(0, 2).join(" • ")}.`);
  }
  if (banterPoints.length < 2) {
    banterPoints.push(`📊 Derby History: ${ctx.h2h?.totalMatches || 0} matches played averaging ${ctx.trends?.avgGoalsPerMatch || 10} goals/game — expect zero clean sheets and maximum chaos.`);
  }

  const topA = ctx.topScorersA?.[0];
  const topB = ctx.topScorersB?.[0];
  const headline = `🏆 ${aName} vs ${bName}: Bridesmaids, Grudges & Glory on the Line!`;
  const teamARally = `${aName}, you bring ${ctx.statsA?.attack} ATT and ${ctx.statsA?.defense} DEF to the turf${topA ? ` led by ${topA.name} (${topA.goals}G)` : ""}. Leave the excuses in the car and play like it's a cup final!`;
  const teamBRally = `${bName}, with ${ctx.statsB?.attack} ATT and ${ctx.statsB?.midfield} MID${topB ? ` plus ${topB.name} (${topB.goals}G)` : ""}, the stage is yours. Keep the tempo high and make every touch count!`;
  const predictedScoreline = ctx.matchupAudit
    ? `${aName} ${ctx.matchupAudit.scoreA} - ${ctx.matchupAudit.scoreB} ${bName}`
    : `${aName} 5 - 5 ${bName}`;
  const predictionTeaser = `With ${aName} (${ctx.statsA?.attack} ATT) clashing against ${bName} (${ctx.statsB?.defense} DEF)${ctx.matchupAudit ? ` — xG ${ctx.matchupAudit.xGA} vs ${ctx.matchupAudit.xGB}` : ""}, expect a frantic thriller decided in the final 5 minutes!`;

  const whatsappPost = [
    `*${headline}*`,
    "",
    ...banterPoints,
    "",
    `🔵 *${aName}:* ${teamARally}`,
    `🔴 *${bName}:* ${teamBRally}`,
    "",
    `🎯 *Predicted Scoreline:* ${predictedScoreline}`,
    `🔮 *Verdict:* ${predictionTeaser}`
  ].join("\n");

  return { headline, banterPoints, teamARally, teamBRally, predictedScoreline, predictionTeaser, whatsappPost, source: "Built-in Hype Engine" };
}

/**
 * Unified Pre-Match Build-Up Generator (Gemini -> Ollama -> Local Fallback).
 */
export async function generatePreMatchBuildUp(hypeContext, aiConfig = DEFAULT_AI_CONFIG) {
  try {
    if (aiConfig.provider === "gemini" && aiConfig.geminiApiKey) {
      return await generateGeminiPreMatchBuildUp(hypeContext, aiConfig);
    }
  } catch (err) {
    console.warn("Gemini Pre-Match Build-Up failed, using local fallback:", err);
  }
  return buildLocalPreMatchBuildUp(hypeContext);
}

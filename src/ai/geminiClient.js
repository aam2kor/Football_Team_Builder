/**
 * Google Gemini AI Client for Football Team Builder
 * Connects to Google Gemini API (gemini-2.5-flash, gemini-2.5-pro, etc.)
 * using structured JSON schemas and responseMimeType: "application/json".
 */

export const GEMINI_AUTO_MODEL = "auto";
export const GEMINI_DEFAULT_MODEL = "auto";
export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const GEMINI_FALLBACK_MODELS = [
  "gemini-flash-latest",
  "gemini-pro-latest",
  "gemini-2.5-flash",
  "gemini-3.8-flash",
  "gemini-flash-lite-latest"
];

let _modelListCache = { key: null, models: [], fetchedAt: 0 };
let _lastResolvedModel = "gemini-flash-latest";
const _quotaCooldown = new Map(); // modelId -> expiresAt timestamp (skip 429'd models for 5 mins)

export function getLastResolvedGeminiModel() {
  return _lastResolvedModel;
}

function sanitizeApiKey(apiKey) {
  return String(apiKey || "").replace(/[\r\n\t\s]+/g, "").trim();
}

function isLocalhostApp() {
  try {
    return typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  } catch (e) {
    return false;
  }
}

/**
 * Scores a Gemini model ID so that the latest & most capable text/reasoning model ranks #1.
 */
export function rankGeminiModelCapability(modelId = "") {
  const id = modelId.toLowerCase();
  if (!id.startsWith("gemini-")) return -1000;
  // Exclude non-chat / specialized media, embedding, or internal experimental models
  if (/(embedding|imagen|veo|tts|audio|live|aqa|robotics|computer-use|image-generation|nano|argon)/i.test(id)) {
    return -1000;
  }
  // Must be a recognized text/reasoning tier
  if (!/(pro|flash|carbon|neon|hydrogen)/.test(id)) {
    return -1000;
  }

  let score = 0;
  // Explicit "-latest" aliases get top priority for fast, stable production routing
  if (id === "gemini-flash-latest") score += 940;
  else if (id === "gemini-pro-latest") score += 920;
  else if (id === "gemini-flash-lite-latest") score += 800;

  // Generation version number (e.g. gemini-4, gemini-3.8, gemini-3.1, gemini-2.5)
  const verMatch = id.match(/^gemini-(\d+(?:\.\d+)?)/);
  if (verMatch) {
    score += parseFloat(verMatch[1]) * 200;
  }

  // Capability tier within generation
  if (/(carbon|ultra|pro)/.test(id)) score += 60;
  else if (/(neon)/.test(id)) score += 55;
  else if (/(hydrogen)/.test(id)) score += 45;
  else if (/flash-lite/.test(id)) score += 10;
  else if (/flash/.test(id)) score += 35;

  // Prefer stable over exp/preview slightly within same version+tier
  if (/exp/.test(id)) score -= 12;
  else if (/preview/.test(id)) score -= 5;

  return score;
}

/**
 * Dynamically fetches live generateContent-capable Gemini models for the user's API key,
 * sorted from latest & most capable to fastest/fallback.
 */
export async function listGeminiModels(apiKey = "", forceRefresh = false) {
  const cleanKey = sanitizeApiKey(apiKey);
  const now = Date.now();
  if (!forceRefresh && _modelListCache.key === cleanKey && _modelListCache.models.length > 0 && (now - _modelListCache.fetchedAt) < 10 * 60 * 1000) {
    return _modelListCache.models;
  }

  const encodedKey = encodeURIComponent(cleanKey);
  const directUrl = cleanKey ? `${GEMINI_API_BASE}?key=${encodedKey}` : GEMINI_API_BASE;
  const proxyUrl = "/api/gemini";
  // Prefer local server proxy first when running on localhost to avoid browser CORS/network stalls
  const urls = isLocalhostApp() ? [proxyUrl, directUrl] : (cleanKey ? [directUrl, proxyUrl] : [proxyUrl, directUrl]);

  const headers = { "Accept": "application/json" };
  if (cleanKey) headers["x-goog-api-key"] = cleanKey;

  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(url, { method: "GET", cache: "no-store", headers, signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) continue;

      const data = await res.json();
      const rawModels = Array.isArray(data.models) ? data.models : [];
      const supported = rawModels
        .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
        .map(m => ({
          id: String(m.name || "").replace(/^models\//, ""),
          displayName: m.displayName || String(m.name || "").replace(/^models\//, ""),
          score: rankGeminiModelCapability(String(m.name || "").replace(/^models\//, ""))
        }))
        .filter(m => m.id && m.score > 0)
        .sort((a, b) => b.score - a.score);

      if (supported.length > 0) {
        _modelListCache = { key: cleanKey, models: supported, fetchedAt: now };
        return supported;
      }
    } catch (e) {
      // Try next endpoint
    }
  }
  return [];
}

/**
 * Helper to call Gemini API reliably with:
 * - API key sanitization
 * - Live model discovery for "auto" (latest & most capable)
 * - Automatic model fallback on 404 / deprecated model IDs
 * - Exponential backoff retry on transient 429 / 5xx / timeout errors
 * - Direct + local proxy fallback
 */
async function callGeminiGenerateContent(model, apiKey, payload, callOptions = {}) {
  const cleanKey = sanitizeApiKey(apiKey);
  const requested = (model || GEMINI_DEFAULT_MODEL).trim();
  const timeoutMs = callOptions.timeoutMs || 28000;
  const maxRetries = callOptions.maxRetries !== undefined ? callOptions.maxRetries : 0;
  const now = Date.now();

  let modelQueue = [];
  const discovered = callOptions.skipDiscovery ? [] : await listGeminiModels(cleanKey);
  const discoveredIds = discovered.map(m => m.id);

  if (!requested || requested === GEMINI_AUTO_MODEL) {
    modelQueue = [...discoveredIds, ...GEMINI_FALLBACK_MODELS];
  } else {
    modelQueue = [requested, ...discoveredIds, ...GEMINI_FALLBACK_MODELS];
  }
  // Deduplicate and move quota/overload cooled-down models to the back so healthy models run immediately
  const uniqueModels = Array.from(new Set(modelQueue.filter(Boolean)));
  const readyModels = uniqueModels.filter(m => (_quotaCooldown.get(m) || 0) <= now);
  const cooledModels = uniqueModels.filter(m => (_quotaCooldown.get(m) || 0) > now);
  modelQueue = [...readyModels, ...cooledModels].slice(0, 4);

  const headers = { "Content-Type": "application/json" };
  if (cleanKey) headers["x-goog-api-key"] = cleanKey;

  let lastError = null;
  const encodedKey = encodeURIComponent(cleanKey);
  const preferProxy = isLocalhostApp();

  for (const targetModel of modelQueue) {
    const directUrl = `${GEMINI_API_BASE}/${encodeURIComponent(targetModel)}:generateContent${cleanKey ? `?key=${encodedKey}` : ""}`;
    // Send API key via x-goog-api-key header to local proxy (keeps key out of server URL logs)
    const proxyUrl = `/api/gemini/${encodeURIComponent(targetModel)}:generateContent`;
    const endpoints = preferProxy ? [proxyUrl, directUrl] : (cleanKey ? [directUrl, proxyUrl] : [proxyUrl, directUrl]);

    // Bound thinking tokens on thinking-capable models so responses finish in ~3-6s instead of 90s
    let requestPayload = payload;
    const supportsThinkingBudget = /(gemini-2\.5|gemini-3|gemini-flash-latest|gemini-pro-latest)/i.test(targetModel);
    if (callOptions.thinkingBudget !== undefined && supportsThinkingBudget && payload?.generationConfig) {
      requestPayload = {
        ...payload,
        generationConfig: {
          ...payload.generationConfig,
          thinkingConfig: { thinkingBudget: callOptions.thinkingBudget }
        }
      };
    }

    let switchToNextModel = false;

    for (const url of endpoints) {
      let strippedThinking = false;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

          const res = await fetch(url, {
            method: "POST",
            cache: "no-store",
            headers,
            body: JSON.stringify(requestPayload),
            signal: controller.signal
          });
          clearTimeout(timeoutId);

          if (res.ok) {
            const data = await res.json();
            _lastResolvedModel = targetModel;
            _quotaCooldown.delete(targetModel);
            return data;
          }

          const errBody = await res.text();
          let parsedErr = errBody;
          try {
            const j = JSON.parse(errBody);
            parsedErr = j.error?.message || errBody;
          } catch (e) {}

          // If this model doesn't support thinkingConfig, strip it and retry once immediately
          if (res.status === 400 && !strippedThinking && /thinkingConfig|thinkingBudget/i.test(parsedErr)) {
            strippedThinking = true;
            const { thinkingConfig, ...restGenCfg } = requestPayload.generationConfig || {};
            requestPayload = { ...requestPayload, generationConfig: restGenCfg };
            attempt--;
            continue;
          }

          lastError = new Error(`Gemini API error (HTTP ${res.status} on ${targetModel}): ${parsedErr}`);

          // Invalid API key / unauthorized -> fail fast immediately
          if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid/i.test(parsedErr)) {
            throw lastError;
          }

          // Model not found, quota exceeded (429), or overloaded (503/502/504) -> immediately fail over to next healthy model!
          if (res.status === 404 || res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504 || /not found|not supported for generateContent|quota|rate limit|overloaded|unavailable/i.test(parsedErr)) {
            if (res.status === 429 || res.status === 503) {
              _quotaCooldown.set(targetModel, Date.now() + 5 * 60 * 1000);
            }
            switchToNextModel = true;
            break;
          }

          break;
        } catch (err) {
          lastError = err;
          if (/API_KEY_INVALID|API key not valid|HTTP 401|HTTP 403/i.test(err.message || "")) {
            throw err;
          }
          // Timeout on a slow/stalled model -> cool it down briefly and immediately try next model
          if (err.name === "AbortError") {
            lastError = new Error(`Gemini timed out after ${Math.round(timeoutMs / 1000)}s on ${targetModel}`);
            _quotaCooldown.set(targetModel, Date.now() + 2 * 60 * 1000);
            switchToNextModel = true;
          }
          break;
        }
      }
      if (switchToNextModel) break;
    }
  }

  throw lastError || new Error("Failed to reach Gemini API");
}

/**
 * Tests connection to Google Gemini API and discovers live available models
 * @param {string} apiKey
 * @param {string} model
 * @returns {Promise<{ ok: boolean, error?: string, model?: string, availableModels?: Array }>}
 */
export async function testGeminiConnection(apiKey = "", model = GEMINI_DEFAULT_MODEL) {
  const cleanKey = sanitizeApiKey(apiKey);
  const targetModel = (model || GEMINI_DEFAULT_MODEL).trim();

  const payload = {
    contents: [
      {
        parts: [
          { text: "Ping test. Respond with JSON: {\"status\": \"ok\"}" }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json"
    }
  };

  try {
    const availableModels = await listGeminiModels(cleanKey, true);
    const data = await callGeminiGenerateContent(targetModel, cleanKey, payload, {
      timeoutMs: 15000,
      maxRetries: 0,
      skipDiscovery: true
    });
    const candidate = data.candidates?.[0];
    if (!candidate) {
      return { ok: false, error: "No response candidates returned by Gemini" };
    }
    return {
      ok: true,
      model: _lastResolvedModel,
      availableModels
    };
  } catch (err) {
    let msg = err.message || "Failed to reach Gemini API";
    if (/API key not valid|API_KEY_INVALID|HTTP 401|HTTP 403/i.test(msg)) {
      msg = "Invalid or unauthorized Gemini API Key. Please verify your key at https://aistudio.google.com/app/apikey";
    }
    return { ok: false, error: msg };
  }
}

/**
 * Generates dynamic text explaining the sector potential calculation rules based on active slider settings
 */
export function formatSectorWeightsExplanation(weights) {
  const sw = weights || {
    attack: { attributes: { sho: 0.45, dri: 0.30, pac: 0.25 }, positions: { FWD: 1.4, MID: 1.0, DEF: 0.5, GK: 0.5 } },
    midfield: { attributes: { pas: 0.40, dri: 0.30, def: 0.15, pac: 0.15 }, positions: { MID: 1.4, FWD: 1.0, DEF: 0.7, GK: 0.7 } },
    defense: { attributes: { def: 0.55, phy: 0.30, pac: 0.15 }, positions: { DEF: 1.4, MID: 0.9, FWD: 0.5, GK: 0.5 }, gkBlend: 0.35 }
  };

  const formatAttrs = (attrs = {}) => {
    return Object.entries(attrs)
      .filter(([_, val]) => val > 0)
      .map(([k, val]) => `${Math.round(val * 100)}% ${k.toUpperCase()}`)
      .join(" + ") || "Balanced attributes";
  };

  const attStr = formatAttrs(sw.attack?.attributes);
  const midStr = formatAttrs(sw.midfield?.attributes);
  const defStr = formatAttrs(sw.defense?.attributes);
  const gkBlendPct = Math.round((sw.defense?.gkBlend ?? 0.35) * 100);
  const outfieldPct = 100 - gkBlendPct;

  return `ACTIVE SECTOR POTENTIAL CALCULATION RULES (from user's active sliders):
1. ATTACK POTENTIAL: ${attStr} (Positional multipliers: FWD ${sw.attack?.positions?.FWD || 1.4}x, MID ${sw.attack?.positions?.MID || 1.0}x, DEF ${sw.attack?.positions?.DEF || 0.5}x), scaled by matchday fitness & form.
2. MIDFIELD POTENTIAL: ${midStr} (Positional multipliers: MID ${sw.midfield?.positions?.MID || 1.4}x, FWD ${sw.midfield?.positions?.FWD || 1.0}x, DEF ${sw.midfield?.positions?.DEF || 0.7}x).
3. DEFENSE POTENTIAL: ${outfieldPct}% Outfield Defense (${defStr}, DEF ${sw.defense?.positions?.DEF || 1.4}x) + ${gkBlendPct}% Best Goalkeeper (max GK reflex/handling attribute).
4. OVERALL POTENTIAL (OVR): Mean squad effective OVR (fitness & form scaled) + Chemistry Synergy (+1.5 OVR per verified duo link).`;
}

/**
 * Sends natural language coach instructions to Google Gemini
 * and returns structured constraints & tactical briefing.
 * 
 * @param {string} userPrompt
 * @param {Array}  players - Selected players for the match
 * @param {Object} context - { teamAName, teamBName, targetTeamSize, sectorWeights, matchdaySettings }
 * @param {Object} aiConfig - { geminiApiKey, geminiModel }
 * @returns {Promise<{ constraints: Object, coachBriefing: string, raw: Object }>}
 */
/**
 * Deterministic rule-based extractor for player on-pitch role/position constraints
 * Matches patterns like "keep Sanjay as GK", "play Abey as striker", "Manu in defense", etc.
 */
export function extractPositionalConstraints(userPrompt, players = []) {
  const result = {};
  if (!userPrompt || !players || players.length === 0) return result;

  const text = userPrompt.toLowerCase();

  const roleMap = {
    gk: "GK",
    goalkeeper: "GK",
    goalie: "GK",
    keeper: "GK",
    goal: "GK",
    def: "DEF",
    defender: "DEF",
    defense: "DEF",
    cb: "DEF",
    lb: "DEF",
    rb: "DEF",
    mid: "MID",
    midfielder: "MID",
    midfield: "MID",
    cm: "MID",
    fwd: "FWD",
    forward: "FWD",
    striker: "FWD",
    attacker: "FWD",
    attack: "FWD",
    st: "FWD"
  };

  players.forEach(p => {
    const firstName = p.name.split(" ")[0].toLowerCase();
    const fullName = p.name.toLowerCase();
    const pId = p.id.toLowerCase();

    if (text.includes(firstName) || text.includes(fullName) || text.includes(pId)) {
      const escapedFirst = firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedFull = fullName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const namePattern = `(?:${escapedFull}|${escapedFirst}|${pId})`;

      const regexes = [
        new RegExp(`(?:keep|play|put|make|set|have|use)\\s+${namePattern}\\s+(?:as|in|at|on)?\\s+(?:the\\s+)?(gk|goalkeeper|goalie|keeper|goal|def|defender|defense|cb|lb|rb|mid|midfielder|midfield|cm|fwd|forward|striker|attacker|attack|st)\\b`, "i"),
        new RegExp(`${namePattern}\\s+(?:as|in|at|to be|is|must be|should be)\\s+(?:the\\s+)?(gk|goalkeeper|goalie|keeper|goal|def|defender|defense|cb|lb|rb|mid|midfielder|midfield|cm|fwd|forward|striker|attacker|attack|st)\\b`, "i"),
        new RegExp(`(?:^|[,.;&\\s])(gk|goalkeeper|goalie|keeper|def|defender|mid|midfielder|fwd|forward|striker)\\s+${namePattern}\\b`, "i"),
        new RegExp(`\\b${namePattern}\\s+(gk|goalkeeper|goalie|keeper)\\b`, "i")
      ];

      for (const rx of regexes) {
        const match = text.match(rx);
        if (match && match[1]) {
          const roleKey = match[1].toLowerCase();
          if (roleMap[roleKey]) {
            result[p.id] = roleMap[roleKey];
            break;
          }
        }
      }
    }
  });

  return result;
}

export async function queryGeminiCoach(userPrompt, players, context = {}, aiConfig = {}) {
  const apiKey = aiConfig.geminiApiKey || "";
  const model = aiConfig.geminiModel || GEMINI_DEFAULT_MODEL;
  const teamAName = context.teamAName || "Voyagers";
  const teamBName = context.teamBName || "Boots & Beers";

  const detailedRoster = players.map(p => {
    const a = p.attributes || {};
    return `  - ${p.name} (ID: "${p.id}", Pos: ${p.position}, OVR: ${p.ovr}, PAC: ${a.pac || 70}, SHO: ${a.sho || 70}, PAS: ${a.pas || 70}, DRI: ${a.dri || 70}, DEF: ${a.def || 70}, PHY: ${a.phy || 70}, GK: ${a.gk || 20})`;
  }).join("\n");

  const sectorExplanation = formatSectorWeightsExplanation(context.sectorWeights);

  const systemInstruction = `You are an elite football tactical coach and matchmaker.
Your task is to interpret the user's natural language squad instructions and convert them into structured balancing constraints and a pre-match tactical briefing.

Available Players in Today's Match:
${detailedRoster}
${context.leagueSummary ? `\nRecent League & Derby Context:\n${context.leagueSummary}\n` : ""}
Teams Playing: Team A ("${teamAName}") vs Team B ("${teamBName}")

${sectorExplanation}

Output Rules:
1. Extract pinned players for Team A ("${teamAName}") and Team B ("${teamBName}").
2. Extract pinnedPositions: any explicit on-pitch role/position assigned to a player (e.g. "keep Sanjay as GK" -> { player: "Sanjay", position: "GK" }, "play Abey as striker" -> { player: "Abey", position: "FWD" }).
3. Extract separated pairs (rivals who must be on opposite teams).
4. Extract paired players (duos who must be on the same team).
5. Provide a passionate, insightful 2-sentence pre-match tactical briefing referencing the match dynamics and strategy based on your sector analysis.`;

  const promptText = `User Instruction: "${userPrompt || "Generate tactically balanced lineups with even attacking and defensive strength"}"`;

  const payload = {
    contents: [
      {
        parts: [
          { text: `${systemInstruction}\n\n${promptText}` }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          pinnedTeamA: {
            type: "ARRAY",
            items: { type: "STRING" },
            description: "Player names or IDs pinned to Team A"
          },
          pinnedTeamB: {
            type: "ARRAY",
            items: { type: "STRING" },
            description: "Player names or IDs pinned to Team B"
          },
          pinnedPositions: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                player: { type: "STRING", description: "Player name or ID" },
                position: { type: "STRING", enum: ["GK", "DEF", "MID", "FWD"], description: "Role/position player must play" }
              },
              required: ["player", "position"]
            },
            description: "Explicit role/position assignments requested by user (e.g. 'keep Sanjay as GK')"
          },
          separatedPairs: {
            type: "ARRAY",
            items: {
              type: "ARRAY",
              items: { type: "STRING" }
            },
            description: "Pairs of player names who must be on opposite teams"
          },
          pairedTogether: {
            type: "ARRAY",
            items: {
              type: "ARRAY",
              items: { type: "STRING" }
            },
            description: "Pairs of player names who must be on the same team"
          },
          coachBriefing: {
            type: "STRING",
            description: "2-sentence tactical pre-match briefing"
          }
        },
        required: ["pinnedTeamA", "pinnedTeamB", "separatedPairs", "pairedTogether", "coachBriefing"]
      }
    }
  };

  const data = await callGeminiGenerateContent(model, apiKey, payload, {
    timeoutMs: 25000,
    maxRetries: 0,
    thinkingBudget: 512
  });
  const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(textContent);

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
    coachBriefing: parsed.coachBriefing || "Tactically balanced lineup created.",
    raw: parsed
  };
}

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

/**
 * Analyzes historical Third Half United League match data using Google Gemini
 * @param {Array} matches
 * @param {Object} context
 * @param {Object} aiConfig
 * @returns {Promise<{ headline: string, rivalryInsight: string, partnershipInsight: string, clutchScorerInsight: string, defensiveInsight: string, jerseyParadoxInsight: string, derbyDynamicInsight: string, moneyballInsight: string, metaTacticalInsight: string }>}
 */
export async function queryGeminiLeagueInsights(matches = [], context = {}, aiConfig = {}) {
  const apiKey = aiConfig.geminiApiKey || "";
  const model = aiConfig.geminiModel || GEMINI_DEFAULT_MODEL;

  const playerDb = context.playerDb || (Array.isArray(context) ? context : []);
  const leagueContext = formatLeagueSummaryForAi(matches, null, playerDb);

  const prompt = `You are the chief tactical analyst, Moneyball scout, and master statistician for Third Half United League.
Analyze the following deep historical match statistics, raw match logs, and player database attributes from Season 2026:

${leagueContext}

Generate deep, concrete, data-grounded insights. Cross-reference player database attributes (OVR, Position, SHO, DEF, PAC, PAS) with their on-pitch historical performance, Plus/Minus (+/- GD per match), Moneyball value over expectation, Team Balance Feedback (pre-match sector advantages/handicaps and favorite vs. upset rates), Giant Killer upsets, Cursed Pairings, Kryptonite Nemeses, and Meta-Tactical Sector conversion rates:
1. "headline": Catchy, dramatic newspaper headline summarizing the derby narrative, Moneyball standouts, and tactical meta.
2. "rivalryInsight": Highlight the sharpest Kryptonite Nemesis / Head-to-Head player rivalry, citing exact win/loss records and goal differentials when on opposing sides.
3. "partnershipInsight": Contrast a lethal Golden Duo (high win rate & +/- together) with a Cursed Pairing (strong players who struggle when drafted together).
4. "clutchScorerInsight": Analyze decisive clutch goalscorers in tight 1-goal games / draws, hat-trick heroes, and Giant Killers who win as underdogs.
5. "defensiveInsight": Analyze defensive lockdown vs goals conceded leakage per match and Plus/Minus (+/-) impact leaders.
6. "jerseyParadoxInsight": Explore surprising win rate disparities or paradoxes when players wear the Voyagers (Blue) jersey vs Boots & Beers (Yellow) jersey.
7. "derbyDynamicInsight": Forecast the derby pace, upset frequency, and expected scoreline based on historical goals/match and sector correlations.
8. "moneyballInsight": Identify the top Moneyball Overperformer (beating their FIFA OVR expectation in win rate & +/-) vs any high-OVR Paper Tiger underperforming their rating.
9. "metaTacticalInsight": Explain what actually wins derbies in this league based on the Meta-Tactical Sector & Attribute win conversion rates (Attack vs Midfield vs Defense, Pace vs Passing).`;

  const payload = {
    contents: [
      {
        parts: [{ text: prompt }]
      }
    ],
    generationConfig: {
      temperature: 0.25,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          headline: { type: "STRING" },
          rivalryInsight: { type: "STRING" },
          partnershipInsight: { type: "STRING" },
          clutchScorerInsight: { type: "STRING" },
          defensiveInsight: { type: "STRING" },
          jerseyParadoxInsight: { type: "STRING" },
          derbyDynamicInsight: { type: "STRING" },
          moneyballInsight: { type: "STRING" },
          metaTacticalInsight: { type: "STRING" }
        },
        required: [
          "headline",
          "rivalryInsight",
          "partnershipInsight",
          "clutchScorerInsight",
          "defensiveInsight",
          "jerseyParadoxInsight",
          "derbyDynamicInsight",
          "moneyballInsight",
          "metaTacticalInsight"
        ]
      }
    }
  };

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

  try {
    const data = await callGeminiGenerateContent(model, apiKey, payload, {
    timeoutMs: 25000,
    maxRetries: 0,
    thinkingBudget: 512
  });
    const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const parsed = JSON.parse(textContent);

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
    console.warn("Gemini league insights call failed, generating data-driven fallback:", err);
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
 * Reviews a balanced first draft and suggests tactical player swaps with Google Gemini.
 * @param {string} userPrompt
 * @param {Array} teamA
 * @param {Array} teamB
 * @param {Object} context
 * @param {Object} aiConfig
 * @returns {Promise<{ reviewCommentary: string, swaps: Array<{ playerFromTeamA: string, playerFromTeamB: string, rationale: string }> }>}
 */
export async function refineDraftWithGemini(userPrompt, teamA = [], teamB = [], context = {}, aiConfig = {}) {
  const apiKey = aiConfig.geminiApiKey || "";
  const model = aiConfig.geminiModel || GEMINI_DEFAULT_MODEL;

  const teamAName = context.teamAName || "Voyagers";
  const teamBName = context.teamBName || "Boots & Beers";

  const formatRoster = (players) => (players || []).map(p => {
    const a = p.effectiveAttributes || p.attributes || {};
    return `  - ${p.name} (${p.position}, OVR: ${p.effectiveOvr || p.ovr}, SHO: ${a.sho ?? 70}, DEF: ${a.def ?? 70}, PAS: ${a.pas ?? 75}, PAC: ${a.pac ?? 75})`;
  }).join("\n");

  const statsSummary = (context.statsA && context.statsB) ? `
CURRENT CALCULATED TEAM POTENTIALS & BALANCE:
- [${teamAName}]: Effective OVR: ${context.statsA.avgOvr} | ⚔️ Attack: ${context.statsA.attack} | ⚙️ Midfield: ${context.statsA.midfield} | 🛡️ Defense (incl GK): ${context.statsA.defense} (Best GK: ${context.statsA.goalkeeping}, Chemistry Boost: +${context.statsA.synergyBoost || 0} OVR)
- [${teamBName}]: Effective OVR: ${context.statsB.avgOvr} | ⚔️ Attack: ${context.statsB.attack} | ⚙️ Midfield: ${context.statsB.midfield} | 🛡️ Defense (incl GK): ${context.statsB.defense} (Best GK: ${context.statsB.goalkeeping}, Chemistry Boost: +${context.statsB.synergyBoost || 0} OVR)
- Sector Deltas: OVR Δ ${Math.abs(context.statsA.avgOvr - context.statsB.avgOvr).toFixed(1)} | ATT Δ ${Math.abs(context.statsA.attack - context.statsB.attack)} | MID Δ ${Math.abs(context.statsA.midfield - context.statsB.midfield)} | DEF Δ ${Math.abs(context.statsA.defense - context.statsB.defense)}
` : "";

  const sectorExplanation = formatSectorWeightsExplanation(context.sectorWeights);

  const prompt = `You are an elite football tactical coach refining an active 8v8 match draft.

ABSOLUTE STRICT RESTRICTION:
- There are ONLY ${teamA.length + teamB.length} players available today: exactly ${teamA.length} on ${teamAName} and ${teamB.length} on ${teamBName} as listed below.
- NO OTHER PLAYERS EXIST. You are STRICTLY FORBIDDEN from bringing in or naming any player not listed in the rosters below.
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
Do NOT say "no swaps needed". Propose concrete player swaps that fulfill the user's tactical instructions while keeping the match balanced.`;

  const payload = {
    contents: [
      {
        parts: [{ text: prompt }]
      }
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          reviewCommentary: {
            type: "STRING",
            description: "Tactical explanation of the swaps made to satisfy the directive"
          },
          swaps: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                playerFromTeamA: { type: "STRING" },
                playerFromTeamB: { type: "STRING" },
                rationale: { type: "STRING" }
              },
              required: ["playerFromTeamA", "playerFromTeamB", "rationale"]
            }
          }
        },
        required: ["reviewCommentary", "swaps"]
      }
    }
  };

  const data = await callGeminiGenerateContent(model, apiKey, payload, {
    timeoutMs: 25000,
    maxRetries: 0,
    thinkingBudget: 512
  });
  const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(textContent);

  return {
    reviewCommentary: parsed.reviewCommentary || "Draft reviewed and tactically aligned with your instructions.",
    swaps: Array.isArray(parsed.swaps) ? parsed.swaps : []
  };
}

/**
 * AI Scout: Analyzes historical league performance data, goals, and partner records
 * to generate attribute calibrations and chemistry partner recommendations using Google Gemini.
 *
 * @param {Object} scoutData - { playerProfiles, duoList, h2h }
 * @param {Object} aiConfig - { apiKey, model }
 * @returns {Promise<{ scoutSummary: string, attributeRecommendations: Array, chemistryRecommendations: Array }>}
 */
export async function generateGeminiScoutRecommendations(scoutData, aiConfig = {}) {
  const apiKey = aiConfig.apiKey || "";
  const model = aiConfig.model || GEMINI_DEFAULT_MODEL;

  const { playerProfiles = [], duoList = [], h2h = {}, recentMatchesWithBalance = [] } = scoutData;

  const playerRosterSummary = playerProfiles.map(p => {
    const s = p.leagueStats || {};
    const a = p.attributes || {};
    const bc = s.balanceContext || {};
    const balanceStr = bc.totalWithBalance > 0 
      ? `\n   - Match Balance Performance: ${bc.adverseWins}W/${bc.adverseMatches}M with handicap (${bc.adverseWinRate}%), ${bc.favoredWins}W/${bc.favoredMatches}M with advantage (${bc.favoredWinRate}%)`
      : "";

    return `• ${p.name} (ID: ${p.id}, Pos: ${p.position}/${p.secondaryPosition}, OVR: ${p.ovr}):
   - League Record: ${s.matches} matches (${s.wins}W - ${s.draws}D - ${s.losses}L, WinRate: ${s.winRate}%), Goals: ${s.goals}, GoalDiff: ${s.goalDifference > 0 ? '+' + s.goalDifference : s.goalDifference}${balanceStr}
   - Current Attributes: PAC:${a.pac} SHO:${a.sho} PAS:${a.pas} DRI:${a.dri} DEF:${a.def} PHY:${a.phy} GK:${a.gk || 20}
   - Chemistry Partners: [${(p.chemistryPartners || []).join(', ')}]`;
  }).join("\n\n");

  const duoSummary = duoList.slice(0, 10).map(d =>
    `• ${d.p1Name} & ${d.p2Name}: ${d.matches} matches together, ${d.wins} wins (${d.winRate}% win rate, ${d.goalsFor} team goals)`
  ).join("\n");

  const balanceHistorySummary = recentMatchesWithBalance.slice(0, 12).map(m =>
    `• ${m.date}: ${m.balanceSummary?.summaryText || "Balanced"}`
  ).join("\n");

  const prompt = `You are the Lead Performance Scout & Chief Analyst for the Third Half United League.
Your mission is to analyze players' real match history (goals scored, win rates, goals conceded, goal differences, teammate partnerships, and pre-match sector balance handicaps) and compare them with their current FIFA-style attributes (PAC, SHO, PAS, DRI, DEF, PHY, GK, OVR).

LEAGUE CONTEXT:
Total Matches Recorded: ${h2h.totalMatches || 4}
Voyagers (${h2h.voyagersWins || 0}W) vs Boots & Beers (${h2h.bootsWins || 0}W)

RECENT MATCH TEAM BALANCE FEEDBACK:
${balanceHistorySummary || "No match balance feedback recorded"}

PLAYER PROFILES, STATS & SECTOR BALANCE CONTEXT:
${playerRosterSummary}

TOP WINNING TEAMMATE DUOS:
${duoSummary || "None recorded yet"}

SCOUTING GUIDELINES & TWO-WAY CALIBRATION:
1. MATCH BALANCE & HANDICAP CONTEXT:
   - Matches have pre-game sector balance ratings (-5.0 favors Voyagers to +5.0 favors Boots & Beers, 0.0 is even).
   - Handicap Resistance (Upgrade): If a player or unit achieved wins or kept scorelines tight despite playing with an adverse sector handicap, reward them with attribute boosts (e.g. DEF, PHY, or PAC) for defying difficult odds.
   - Fair Assessment: Do NOT unfairly downgrade players who conceded goals or lost if their squad was saddled with a massive pre-match balance deficit.
   - Dominance Validation: Players who consistently deliver match-winning goals or clean defending regardless of balance deserve recognition as core anchors.

2. UPGRADE CANDIDATES (Underrated Performers):
   - Standout Finishers: (e.g. Vinay with 7 goals, Sreekanth with 5 goals, CP) whose current SHO/PAC/DRI/OVR is underrated relative to their finishing impact. Recommend realistic upgrades (+4 to +10 SHO, +1 to +4 OVR, calibrationType: "upgrade").
   - Defensive & Midfield Anchors: (e.g. Anoop with 75% win rate, Sanjay) whose defensive solidity, recovery speed, or playmaking warrants DEF/PHY/PAC/PAS boosts (+2 to +6, calibrationType: "upgrade").

3. DOWNGRADE CANDIDATES (Overrated Underperformers):
   - Cold Attackers: Listed with high SHO (>= 74) or as FWD, but has 0 goals across >= 2 matches and negative goal differential. Recommend realistic SHO/OVR downgrades (-3 to -6 SHO, -1 to -2 OVR, calibrationType: "downgrade").
   - Leaky Defenders: Listed with high DEF (>= 75) or as DEF, but team regularly concedes high goals (>= 4.0 GA/M) with multiple losses when not facing an extreme balance handicap. Recommend realistic DEF/PHY downgrades (-3 to -5 DEF, -1 to -2 OVR, calibrationType: "downgrade").
   - Reputation vs Impact: High starting OVR (>= 76) but low win rate (<= 25%) across >= 3 matches. Recommend small downward adjustments across physical/pace/passing (-2 to -3, calibrationType: "downgrade").

4. ATTRIBUTE CALIBRATION OUTPUT:
   - For each recommended player, provide a sharp 1-2 sentence scouting rationale referencing their stats/handicap context, their calibrationType ("upgrade" or "downgrade"), currentOvr, suggestedOvr, attributeDiffs (e.g. { "sho": "+8", "pac": "+3" } or { "sho": "-5", "def": "-3" }), and complete suggestedAttributes object.

5. CHEMISTRY DUO RECOMMENDATIONS:
   - Recommend new Chemistry Partner pairs for teammates who have proven high win rates when playing together (win rate >= 65% across multiple games).

Be objective, statistically grounded, and realistic.`;

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.3,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          scoutSummary: {
            type: "STRING",
            description: "2-3 sentence executive scout summary covering both standout performers and areas requiring downward calibration."
          },
          attributeRecommendations: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                playerId: { type: "STRING" },
                playerName: { type: "STRING" },
                calibrationType: { type: "STRING", enum: ["upgrade", "downgrade"] },
                reason: { type: "STRING" },
                currentOvr: { type: "NUMBER" },
                suggestedOvr: { type: "NUMBER" },
                attributeDiffs: {
                  type: "OBJECT",
                  properties: {
                    pac: { type: "STRING" },
                    sho: { type: "STRING" },
                    pas: { type: "STRING" },
                    dri: { type: "STRING" },
                    def: { type: "STRING" },
                    phy: { type: "STRING" },
                    gk: { type: "STRING" }
                  }
                },
                suggestedAttributes: {
                  type: "OBJECT",
                  properties: {
                    pac: { type: "NUMBER" },
                    sho: { type: "NUMBER" },
                    pas: { type: "NUMBER" },
                    dri: { type: "NUMBER" },
                    def: { type: "NUMBER" },
                    phy: { type: "NUMBER" },
                    gk: { type: "NUMBER" }
                  },
                  required: ["pac", "sho", "pas", "dri", "def", "phy"]
                }
              },
              required: ["playerId", "playerName", "reason", "currentOvr", "suggestedOvr", "suggestedAttributes"]
            }
          },
          chemistryRecommendations: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                player1Id: { type: "STRING" },
                player1Name: { type: "STRING" },
                player2Id: { type: "STRING" },
                player2Name: { type: "STRING" },
                reason: { type: "STRING" },
                winRate: { type: "NUMBER" },
                matchesTogether: { type: "NUMBER" }
              },
              required: ["player1Id", "player1Name", "player2Id", "player2Name", "reason"]
            }
          }
        },
        required: ["scoutSummary", "attributeRecommendations", "chemistryRecommendations"]
      }
    }
  };

  const data = await callGeminiGenerateContent(model, apiKey, payload, {
    timeoutMs: 25000,
    maxRetries: 0,
    thinkingBudget: 512
  });
  const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(textContent);

  return {
    scoutSummary: parsed.scoutSummary || "AI Scout analyzed recent league fixtures and performance records.",
    attributeRecommendations: Array.isArray(parsed.attributeRecommendations) ? parsed.attributeRecommendations : [],
    chemistryRecommendations: Array.isArray(parsed.chemistryRecommendations) ? parsed.chemistryRecommendations : []
  };
}

/**
 * Direct Pure AI Squad Selection: Google Gemini directly allocates players to Team A and Team B without the math balancer.
 * @param {string} userPrompt - Instructions from user
 * @param {Array}  players - Selected players for the match
 * @param {Object} context - { teamAName, teamBName, targetTeamSize, sectorWeights, matchdaySettings, leagueSummary }
 * @param {Object} aiConfig - { geminiApiKey, geminiModel }
 * @returns {Promise<{ teamANames: string[], teamBNames: string[], formationA?: string, formationB?: string, tacticalRationale: string, coachBriefing: string }>}
 */
export async function queryGeminiPureTeamSplit(userPrompt, players, context = {}, aiConfig = {}) {
  const apiKey = aiConfig.geminiApiKey || "";
  const model = aiConfig.geminiModel || GEMINI_DEFAULT_MODEL;
  const teamAName = context.teamAName || "Voyagers";
  const teamBName = context.teamBName || "Boots & Beers";
  const targetTeamSize = context.targetTeamSize || Math.floor(players.length / 2);
  const gkMode = context.gkMode || "rotating";
  const formationStrategy = context.formationStrategy || "dynamic";
  const balanceMode = context.balanceMode || "balanced";

  const rosterSection = context.dossierText || players.map(p => {
    const a = p.attributes || {};
    const setting = (context.matchdaySettings && context.matchdaySettings[p.id]) || {};
    const form = setting.form || p.form || "neutral";
    const fit = setting.fitness !== undefined ? setting.fitness : (p.fitness || 100);
    const gkRole = setting.gkRole || (setting.canRotateGk === false ? "outfield_only" : "willing");
    const chem = (p.chemistryPartners || []).join(", ") || "None";
    return `  - "${p.name}" (Pos: ${p.position}/${p.secondaryPosition || p.position}, GK Role: ${gkRole}, OVR: ${p.ovr}, PAC: ${a.pac || 70}, SHO: ${a.sho || 70}, PAS: ${a.pas || 70}, DRI: ${a.dri || 70}, DEF: ${a.def || 70}, PHY: ${a.phy || 70}, GK: ${a.gk || 20}, Form: ${form}, Fit: ${fit}%, Chem: [${chem}])`;
  }).join("\n");

  const sectorExplanation = formatSectorWeightsExplanation(context.sectorWeights);
  const formationRule = formationStrategy === "dynamic"
    ? `Formation Strategy: FREE-FORM (choose the best-fitting formations for ${targetTeamSize}v${targetTeamSize}, e.g. "1-3-3-1", "1-3-2-2", "1-2-4-1").`
    : `Formation Strategy: LOCKED to "${formationStrategy}" for BOTH teams (unless the user prompt explicitly requests a different formation).`;

  const auditCorrectionBlock = context.auditFeedback
    ? `\n=== MANDATORY SELF-CORRECTION AUDIT FEEDBACK ===\nYour previous draft had balance/constraint issues:\n${context.auditFeedback}\nAdjust the teams with minimal targeted 1-2 player swaps to fix these exact issues while preserving all hard constraints and user instructions.\n`
    : "";

  const systemInstruction = `You are a world-class football tactical director and data-driven squad matchmaker.
Your mission is to split EXACTLY ${players.length} selected players into two fiercely competitive, well-balanced teams:
- Team A ("${teamAName}"): exactly ${targetTeamSize} players
- Team B ("${teamBName}"): exactly ${targetTeamSize} players

MATCHDAY CONFIGURATION:
- GK Mode: ${gkMode === "rotating" ? "ROTATING GK (every team without a GK_ONLY player rotates among WILLING_GK players)" : "FIXED GK"}
- ${formationRule}
- Balance Priority: ${balanceMode} (Primary objective: tightly balanced ATTACK, MIDFIELD, and DEFENSE & GK sectors — target delta <= 2.5 in every sector)

${rosterSection}
${!context.dossierText && context.leagueSummary ? `\nRecent League & Derby Context:\n${context.leagueSummary}\n` : ""}
${sectorExplanation}
${auditCorrectionBlock}
STRICT PRIORITY HIERARCHY:
1. HARD CONSTRAINTS:
   - Assign EVERY player to exactly ONE team (no duplicates, no omissions).
   - If 2 players are marked GK_ONLY, put 1 on ${teamAName} and 1 on ${teamBName}.
   - Respect OUTFIELD_ONLY players: ensure each team has at least 1 WILLING_GK or GK_ONLY player.
   - Follow explicit user tactical/coach instructions strictly.
2. CORE OBJECTIVE — MULTISECTOR BALANCE (ATT, MID, DEF):
   - Use each player's pre-computed Effective Sector Scores (ATT, MID, DEF), Effective OVR, Fitness, Form, and historical PerfRank/GD/M (e.g., high-performing underrated players) to equalize ATTACK, MIDFIELD, and DEFENSE & GK across both teams.
   - Match positional depth (DEF, MID, FWD, secondary positions) so neither team suffers out-of-position holes in the target formation.
3. SYNERGY & TACTICAL INTELLIGENCE:
   - Balance Positive Chemistry (Golden Duos) across both sides rather than stacking multiple elite duos on one team.
   - Split Negative Chemistry (Cursed Pairings) onto opposing teams whenever possible.
   - Factor in player notes, preferredFoot, and past match balance outcomes.`;

  const promptText = `User Coach Instructions: "${userPrompt || `Build two tightly balanced derby teams for ${teamAName} and ${teamBName} across Attack, Midfield, and Defense`}"`;

  const payload = {
    contents: [
      {
        parts: [
          { text: `${systemInstruction}\n\n${promptText}` }
        ]
      }
    ],
    generationConfig: {
      temperature: context.auditFeedback ? 0.1 : 0.2,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          teamA: {
            type: "ARRAY",
            items: { type: "STRING" },
            description: `List of exactly ${targetTeamSize} player names assigned to ${teamAName}`
          },
          teamB: {
            type: "ARRAY",
            items: { type: "STRING" },
            description: `List of exactly ${targetTeamSize} player names assigned to ${teamBName}`
          },
          formationA: {
            type: "STRING",
            description: `Recommended formation for ${teamAName} (e.g. 1-3-3-1, 1-3-2-2)`
          },
          formationB: {
            type: "STRING",
            description: `Recommended formation for ${teamBName} (e.g. 1-3-3-1, 1-3-2-2)`
          },
          insightsApplied: {
            type: "OBJECT",
            properties: {
              positiveChemistry: { type: "STRING", description: "How positive chemistry / Golden Duos were balanced." },
              negativeChemistryAvoided: { type: "STRING", description: "Which cursed pairings or lopsided clashes were avoided." },
              gkAndFitnessPlan: { type: "STRING", description: "How GK_ONLY / OUTFIELD_ONLY roles and fitness/form were handled." },
              balanceSummary: { type: "STRING", description: "How Attack, Midfield, and Defense sectors were equalized." }
            },
            required: ["positiveChemistry", "negativeChemistryAvoided", "gkAndFitnessPlan", "balanceSummary"]
          },
          tacticalRationale: {
            type: "STRING",
            description: "2-3 sentence analysis explaining how the tactical matchup and sector dynamics were constructed."
          },
          coachBriefing: {
            type: "STRING",
            description: "Passionate 2-sentence pre-match tactical locker-room briefing."
          }
        },
        required: ["teamA", "teamB", "insightsApplied", "tacticalRationale", "coachBriefing"]
      }
    }
  };

  const data = await callGeminiGenerateContent(model, apiKey, payload, {
    timeoutMs: 25000,
    maxRetries: 0,
    thinkingBudget: 512
  });
  const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(textContent);

  return {
    teamANames: Array.isArray(parsed.teamA) ? parsed.teamA : [],
    teamBNames: Array.isArray(parsed.teamB) ? parsed.teamB : [],
    formationA: parsed.formationA || null,
    formationB: parsed.formationB || null,
    insightsApplied: parsed.insightsApplied || null,
    tacticalRationale: parsed.tacticalRationale || "",
    coachBriefing: parsed.coachBriefing || parsed.tacticalRationale || ""
  };
}

/**
 * Generates a funny, witty, and inspiring Pre-Match Build-Up grounded in exact matchup stats.
 */
export async function generateGeminiPreMatchBuildUp(hypeContext, aiConfig = {}) {
  const apiKey = aiConfig.geminiApiKey || "";
  const model = aiConfig.geminiModel || GEMINI_DEFAULT_MODEL;
  const teamAName = hypeContext.teamAName || "Voyagers";
  const teamBName = hypeContext.teamBName || "Boots & Beers";

  const prompt = `You are a charismatic, hilarious Sky Sports / Champions League derby pundit and locker-room hype man for the Third Half United League.
Write a FUNNY, witty, and INSPIRING pre-match build-up for today's exact matchup using ONLY the verified stats below (never invent fake numbers or records):

${hypeContext.formattedContextText}

Tone guidelines:
- Playful locker-room banter (roast cursed pairings, hype up 1v1 grudges, tease low-fitness excuses or GK heroism, keep it light-hearted and fun for friends).
- Genuinely inspiring & epic rally cries for both ${teamAName} and ${teamBName}.
- Include a ready-to-paste WhatsApp group message ("whatsappPost") with emojis, short punchy lines, and real stats.`;

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.75,
      responseMimeType: "application/json",
      responseSchema: {
        type: "OBJECT",
        properties: {
          headline: { type: "STRING", description: "Punchy, funny, epic tabloid-style derby headline." },
          banterPoints: {
            type: "ARRAY",
            items: { type: "STRING" },
            description: "3-4 hilarious, stat-backed storylines (grudges, cursed duos, golden duos, fitness/form banter)."
          },
          teamARally: { type: "STRING", description: `Short inspiring 2-sentence locker-room hype speech for ${teamAName}.` },
          teamBRally: { type: "STRING", description: `Short inspiring 2-sentence locker-room hype speech for ${teamBName}.` },
          predictedScoreline: { type: "STRING", description: `Concrete predicted final scoreline anchored in the Model Scoreline Projection & matchup stats (e.g. "${teamAName} 6 - 5 ${teamBName}").` },
          predictionTeaser: { type: "STRING", description: "Fun 1-sentence match prediction rationale & X-factor callout." },
          whatsappPost: { type: "STRING", description: "Complete, formatted WhatsApp-ready pre-match hype message with emojis and the predicted scoreline." }
        },
        required: ["headline", "banterPoints", "teamARally", "teamBRally", "predictedScoreline", "predictionTeaser", "whatsappPost"]
      }
    }
  };

  const data = await callGeminiGenerateContent(model, apiKey, payload, {
    timeoutMs: 25000,
    maxRetries: 0,
    thinkingBudget: 512
  });
  const textContent = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(textContent);

  const fallbackScore = hypeContext.matchupAudit
    ? `${teamAName} ${hypeContext.matchupAudit.scoreA} - ${hypeContext.matchupAudit.scoreB} ${teamBName}`
    : `${teamAName} 5 - 5 ${teamBName}`;

  return {
    headline: parsed.headline || `${teamAName} vs ${teamBName}: Derby Night!`,
    banterPoints: Array.isArray(parsed.banterPoints) ? parsed.banterPoints : [],
    teamARally: parsed.teamARally || "",
    teamBRally: parsed.teamBRally || "",
    predictedScoreline: parsed.predictedScoreline || fallbackScore,
    predictionTeaser: parsed.predictionTeaser || "",
    whatsappPost: parsed.whatsappPost || "",
    source: `Gemini (${getLastResolvedGeminiModel()})`
  };
}



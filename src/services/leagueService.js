import { calculateTeamStats, getEffectivePlayerStats, getPlayerMetricScore, DEFAULT_SECTOR_WEIGHTS, cloneSectorWeights } from "../engine/balancer.js";

/**
 * League Service for Third Half United League
 * Fetches match history from public API and computes head-to-head records & player stats.
 */

export const LEAGUE_API_URL = "https://thirdhalfutdleague.lovable.app/api/public/matches";
const CACHE_KEY = "ftb_league_matches_cache";

/**
 * Fetches match history from the public API with localStorage caching and offline fallback.
 * @param {boolean} forceRefresh
 * @returns {Promise<{ matches: Array, source: 'api'|'cache'|'fallback', error?: string }>}
 */
export async function fetchLeagueMatches(forceRefresh = false) {
  if (!forceRefresh) {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && Array.isArray(parsed.matches) && parsed.matches.length > 0) {
          // Fetch fresh in background
          fetchFromApiAndCache(false).catch(e => console.warn("Background match refresh failed:", e));
          return { matches: parsed.matches, source: "cache" };
        }
      }
    } catch (e) {
      console.warn("Could not read match cache:", e);
    }
  }

  return await fetchFromApiAndCache(forceRefresh);
}

async function fetchFromApiAndCache(forceRefresh = false) {
  const bust = forceRefresh ? `t=${Date.now()}` : "";
  const proxyQuery = forceRefresh ? `?force=true&${bust}` : "";
  const directQuery = forceRefresh ? `?${bust}` : "";
  const endpointsToTry = [
    `/api/matches${proxyQuery}`,
    `${LEAGUE_API_URL}${directQuery}`
  ];

  let lastError = null;
  let staleProxyResult = null;

  for (const endpoint of endpointsToTry) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25000);

      const res = await fetch(endpoint, {
        method: "GET",
        cache: "no-store",
        headers: { "Accept": "application/json" },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        const matches = Array.isArray(data.matches) ? data.matches : [];

        if (matches.length > 0) {
          const isStaleProxy = endpoint.startsWith("/api") && res.headers.get("X-Cache") === "STALE";
          if (isStaleProxy && forceRefresh) {
            staleProxyResult = { matches, source: "proxy-stale" };
            continue;
          }
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify({ matches, fetchedAt: Date.now() }));
          } catch (e) {
            console.warn("Failed to write matches to localStorage:", e);
          }
          return { matches, source: endpoint.startsWith("/api") ? "proxy" : "api" };
        }
      } else {
        lastError = new Error(`HTTP ${res.status} from ${endpoint}`);
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (staleProxyResult) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ matches: staleProxyResult.matches, fetchedAt: Date.now() }));
    } catch (e) {
      console.warn("Failed to write stale proxy matches to localStorage:", e);
    }
    return staleProxyResult;
  }

  console.warn("Failed to fetch matches from live API/proxy, trying cache fallback:", lastError);
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed?.matches) {
        return { matches: parsed.matches, source: "cache", error: lastError?.message };
      }
    }
  } catch (e) {}

  // Hardcoded fallback data matching the live API format (4 matches up to Sept 2026)
  const fallbackMatches = [
    {
      match_date: "2026-09-02",
      season: 2026,
      balance: {
        attack: -0.5,
        midfield: 0.8,
        defense: 0.4
      },
      teams: [
        {
          team: "voyagers",
          members: ["Abey", "Arun", "Jibin", "Mathai", "Pradeep", "Ratheesh", "Varun", "Vignesh"],
          score: 2,
          scorers: [
            { name: "Arun", goals: 1, is_own_goal: false },
            { name: "Varun", goals: 1, is_own_goal: false }
          ]
        },
        {
          team: "bootsandbeers",
          members: ["Ajith", "Akash", "Anoop", "Blesson", "Prasanth", "Rajeev", "Sreekanth", "Vinay"],
          score: 3,
          scorers: [
            { name: "Sreekanth", goals: 1, is_own_goal: false },
            { name: "Vinay", goals: 1, is_own_goal: false },
            { name: "Akash", goals: 1, is_own_goal: false }
          ]
        }
      ]
    },
    {
      match_date: "2026-08-30",
      season: 2026,
      balance: {
        attack: 0.2,
        midfield: -1.0,
        defense: -0.6
      },
      teams: [
        {
          team: "voyagers",
          members: ["Anoop", "Mathai", "Pradeep", "Prasanth", "Rajeev", "Ratheesh", "Sanjay", "Vignesh"],
          score: 3,
          scorers: [
            { name: "Rajeev", goals: 1, is_own_goal: false },
            { name: "Sanjay", goals: 1, is_own_goal: false },
            { name: "Mathai", goals: 1, is_own_goal: false }
          ]
        },
        {
          team: "bootsandbeers",
          members: ["Aadi", "Abey", "Ajith", "Akash", "Anup", "Sreekanth", "Tom", "Vinay"],
          score: 2,
          scorers: [
            { name: "Aadi", goals: 1, is_own_goal: false },
            { name: "Sreekanth", goals: 1, is_own_goal: false }
          ]
        }
      ]
    },
    {
      match_date: "2026-08-26",
      season: 2026,
      balance: {
        attack: 0.0,
        midfield: 0.0,
        defense: 0.0
      },
      teams: [
        {
          team: "voyagers",
          members: ["Ajith", "Anup", "CP", "Mathai", "Rajeev", "Somu", "Tom", "Varun"],
          score: 5,
          scorers: [
            { name: "CP", goals: 3, is_own_goal: false },
            { name: "Mathai", goals: 1, is_own_goal: false },
            { name: "Rajeev", goals: 1, is_own_goal: false }
          ]
        },
        {
          team: "bootsandbeers",
          members: ["Abey", "Akash", "Anoop", "Pradeep", "Prasanth", "Sreekanth", "Sudhi", "Vinay"],
          score: 5,
          scorers: [
            { name: "Vinay", goals: 3, is_own_goal: false },
            { name: "Sreekanth", goals: 2, is_own_goal: false }
          ]
        }
      ]
    },
    {
      match_date: "2026-08-23",
      season: 2026,
      balance: {
        attack: -2.5,
        midfield: -1.8,
        defense: -1.2
      },
      teams: [
        {
          team: "voyagers",
          members: ["Abey", "Anoop", "CP", "Mathai", "Sanjay", "Sreekanth", "Sudhi", "Vinay"],
          score: 8,
          scorers: [
            { name: "Vinay", goals: 3, is_own_goal: false },
            { name: "Sanjay", goals: 2, is_own_goal: false },
            { name: "CP", goals: 1, is_own_goal: false },
            { name: "Sudhi", goals: 1, is_own_goal: false },
            { name: "Sreekanth", goals: 1, is_own_goal: false }
          ]
        },
        {
          team: "bootsandbeers",
          members: ["Ajith", "Akash", "Anup", "Mithun", "Pradeep", "Prasanth", "Rajeev", "Tom"],
          score: 4,
          scorers: [
            { name: "Mithun", goals: 2, is_own_goal: false },
            { name: "Akash", goals: 1, is_own_goal: false },
            { name: "Tom", goals: 1, is_own_goal: false }
          ]
        }
      ]
    }
  ];

  return { matches: fallbackMatches, source: "fallback", error: lastError?.message || "" };
}

/**
 * Evaluates and formats the pre-match sector balance for a match.
 * Scale: -5.0 (favors Team A / Voyagers) to +5.0 (favors Team B / Boots & Beers). Zero is balanced.
 * @param {Object} match - match object
 * @param {string} teamAName - optional display name for Team A
 * @param {string} teamBName - optional display name for Team B
 * @returns {Object}
 */
export function getMatchBalanceSummary(match, teamAName = "Voyagers", teamBName = "Boots & Beers") {
  if (!match || !match.balance || typeof match.balance !== "object") {
    return {
      hasBalance: false,
      attack: { value: 0, favoredTeam: "even", label: "Balanced", diffStr: "0.0" },
      midfield: { value: 0, favoredTeam: "even", label: "Balanced", diffStr: "0.0" },
      defense: { value: 0, favoredTeam: "even", label: "Balanced", diffStr: "0.0" },
      netScore: 0,
      netFavoredTeam: "even",
      summaryText: "Pre-match balance: Balanced"
    };
  }

  const formatSector = (val) => {
    const num = typeof val === "number" ? val : parseFloat(val) || 0;
    const rounded = Math.round(num * 10) / 10;
    let favoredTeam = "even";
    let label = "Balanced";
    if (rounded <= -0.5) {
      favoredTeam = "teamA";
      label = `Favors ${teamAName} (+${Math.abs(rounded).toFixed(1)})`;
    } else if (rounded >= 0.5) {
      favoredTeam = "teamB";
      label = `Favors ${teamBName} (+${rounded.toFixed(1)})`;
    }
    return {
      value: rounded,
      favoredTeam,
      label,
      diffStr: (rounded > 0 ? `+${rounded.toFixed(1)}` : rounded.toFixed(1))
    };
  };

  const attack = formatSector(match.balance.attack);
  const midfield = formatSector(match.balance.midfield);
  const defense = formatSector(match.balance.defense);

  const netScore = Math.round(((attack.value + midfield.value + defense.value) / 3) * 10) / 10;
  let netFavoredTeam = "even";
  if (netScore <= -0.5) netFavoredTeam = "teamA";
  else if (netScore >= 0.5) netFavoredTeam = "teamB";

  return {
    hasBalance: true,
    attack,
    midfield,
    defense,
    netScore,
    netFavoredTeam,
    summaryText: `ATT: ${attack.diffStr} | MID: ${midfield.diffStr} | DEF: ${defense.diffStr}`
  };
}

/**
 * Computes player performance across different match balance conditions (adverse vs favored).
 * @param {Array} matches
 * @param {string} playerName
 * @returns {Object}
 */
export function computePlayerBalanceContext(matches = [], playerName = "") {
  if (!playerName || !Array.isArray(matches)) {
    return { totalWithBalance: 0, adverseMatches: 0, adverseWins: 0, adverseWinRate: 0, favoredMatches: 0, favoredWins: 0, favoredWinRate: 0, evenMatches: 0, evenWins: 0 };
  }

  const targetName = playerName.toLowerCase().trim();
  let totalWithBalance = 0;
  let adverseMatches = 0;
  let adverseWins = 0;
  let favoredMatches = 0;
  let favoredWins = 0;
  let evenMatches = 0;
  let evenWins = 0;

  matches.forEach(m => {
    if (!m.balance || !Array.isArray(m.teams) || m.teams.length < 2) return;

    const teamA = m.teams[0];
    const teamB = m.teams[1];
    const inTeamA = (teamA.members || []).some(mName => mName.toLowerCase().trim() === targetName);
    const inTeamB = (teamB.members || []).some(mName => mName.toLowerCase().trim() === targetName);

    if (!inTeamA && !inTeamB) return;

    totalWithBalance++;
    const netBalance = ((m.balance.attack || 0) + (m.balance.midfield || 0) + (m.balance.defense || 0)) / 3;

    // Player perspective advantage
    const playerPerspectiveAdvantage = inTeamA ? -netBalance : netBalance;
    const isWin = inTeamA ? (teamA.score > teamB.score) : (teamB.score > teamA.score);

    if (playerPerspectiveAdvantage < -0.5) {
      adverseMatches++;
      if (isWin) adverseWins++;
    } else if (playerPerspectiveAdvantage > 0.5) {
      favoredMatches++;
      if (isWin) favoredWins++;
    } else {
      evenMatches++;
      if (isWin) evenWins++;
    }
  });

  const adverseWinRate = adverseMatches > 0 ? Math.round((adverseWins / adverseMatches) * 100) : 0;
  const favoredWinRate = favoredMatches > 0 ? Math.round((favoredWins / favoredMatches) * 100) : 0;

  return {
    totalWithBalance,
    adverseMatches,
    adverseWins,
    adverseWinRate,
    favoredMatches,
    favoredWins,
    favoredWinRate,
    evenMatches,
    evenWins
  };
}

/**
 * Computes Head-to-Head statistical summary between Voyagers and Boots & Beers.
 * @param {Array} matches
 * @returns {Object}
 */
export function computeHeadToHeadSummary(matches = []) {
  let voyagersWins = 0;
  let bootsWins = 0;
  let draws = 0;
  let voyagersGoals = 0;
  let bootsGoals = 0;

  const matchHistory = [];

  matches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("voyager"));
    const bootsTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("boot"));

    if (voyTeam && bootsTeam) {
      const vScore = Number(voyTeam.score) || 0;
      const bScore = Number(bootsTeam.score) || 0;

      voyagersGoals += vScore;
      bootsGoals += bScore;

      let result = "draw";
      if (vScore > bScore) {
        voyagersWins++;
        result = "voyagers_win";
      } else if (bScore > vScore) {
        bootsWins++;
        result = "boots_win";
      } else {
        draws++;
      }

      matchHistory.push({
        date: m.match_date,
        season: m.season,
        voyagersScore: vScore,
        bootsScore: bScore,
        result,
        balance: m.balance || null,
        balanceSummary: getMatchBalanceSummary(m),
        voyagersMembers: voyTeam.members || [],
        bootsMembers: bootsTeam.members || [],
        voyagersScorers: voyTeam.scorers || [],
        bootsScorers: bootsTeam.scorers || []
      });
    }
  });

  return {
    totalMatches: matchHistory.length,
    voyagersWins,
    bootsWins,
    draws,
    voyagersGoals,
    bootsGoals,
    matchHistory
  };
}

/**
 * Computes individual player win/loss records across historical matches.
 * @param {Array} matches
 * @returns {Object} { [playerName]: { matches, wins, draws, losses, winRate } }
 */
export function computePlayerLeagueStats(matches = []) {
  const stats = {};

  matches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("voyager"));
    const bootsTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("boot"));

    if (!voyTeam || !bootsTeam) return;

    const vScore = Number(voyTeam.score) || 0;
    const bScore = Number(bootsTeam.score) || 0;

    const recordPlayer = (name, isVoyagers) => {
      const cleanName = name.trim();
      if (!stats[cleanName]) {
        stats[cleanName] = { name: cleanName, matches: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0 };
      }
      stats[cleanName].matches++;

      if (isVoyagers) {
        stats[cleanName].goalsFor += vScore;
        stats[cleanName].goalsAgainst += bScore;
        if (vScore > bScore) stats[cleanName].wins++;
        else if (vScore < bScore) stats[cleanName].losses++;
        else stats[cleanName].draws++;
      } else {
        stats[cleanName].goalsFor += bScore;
        stats[cleanName].goalsAgainst += vScore;
        if (bScore > vScore) stats[cleanName].wins++;
        else if (bScore < vScore) stats[cleanName].losses++;
        else stats[cleanName].draws++;
      }
    };

    (voyTeam.members || []).forEach(name => recordPlayer(name, true));
    (bootsTeam.members || []).forEach(name => recordPlayer(name, false));
  });

  // Compute win rates
  Object.values(stats).forEach(p => {
    p.winRate = p.matches > 0 ? Math.round((p.wins / p.matches) * 100) : 0;
  });

  return stats;
}

/**
 * Computes Top Winning Chemistries (duos with most joint wins when playing on the same side).
 * @param {Array} matches
 * @returns {Array<{ p1: string, p2: string, wins: number, team: string }>}
 */
export function computeTopWinningChemistries(matches = []) {
  const duoMap = {};

  matches.forEach(m => {
    (m.teams || []).forEach(t => {
      const otherTeam = (m.teams || []).find(ot => ot !== t);
      const isWinner = otherTeam && Number(t.score) > Number(otherTeam.score);
      if (!isWinner) return;

      const members = (t.members || []).map(n => n.trim()).sort();
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const key = `${members[i]} & ${members[j]}`;
          if (!duoMap[key]) {
            duoMap[key] = { label: key, p1: members[i], p2: members[j], wins: 0, lastTeam: t.team };
          }
          duoMap[key].wins++;
        }
      }
    });
  });

  return Object.values(duoMap)
    .sort((a, b) => b.wins - a.wins)
    .slice(0, 3);
}

/**
 * Computes Top Win Rate Players ranked by Bayesian Average (taking into account both win rate and matches played).
 * Bayesian Rating = (C * globalAveragePoints + playerPoints) / (C + playerMatches)
 * where points = wins + 0.5 * draws, and C is the prior confidence weight (default 2).
 *
 * @param {Array} matches
 * @param {number} topN
 * @param {number} C
 * @returns {Array<{ name: string, matches: number, wins: number, draws: number, losses: number, winRate: number, bayesianScore: number }>}
 */
export function computeTopWinRatePlayers(matches = [], topN = 3, C = 2) {
  const stats = computePlayerLeagueStats(matches);
  const playerList = Object.values(stats);
  if (playerList.length === 0) return [];

  const totalPoints = playerList.reduce((sum, p) => sum + p.wins + 0.5 * p.draws, 0);
  const totalMatches = playerList.reduce((sum, p) => sum + p.matches, 0);
  const globalAvg = totalMatches > 0 ? (totalPoints / totalMatches) : 0.5;

  playerList.forEach(p => {
    const pts = p.wins + 0.5 * p.draws;
    p.bayesianScore = (C * globalAvg + pts) / (C + p.matches);
  });

  return playerList
    .sort((a, b) => {
      if (Math.abs(b.bayesianScore - a.bayesianScore) > 0.001) {
        return b.bayesianScore - a.bayesianScore;
      }
      if (b.wins !== a.wins) return b.wins - a.wins;
      return b.matches - a.matches;
    })
    .slice(0, topN);
}

/**
 * Computes Top Goal Scorers from matches (checks for individual scorers or fallback to offensive goals involved).
 * @param {Array} matches
 * @param {number} topN
 * @returns {Array<{ name: string, goals: number, isEstimated?: boolean }>}
 */
export function computeTopGoalScorers(matches = [], topN = 3) {
  const goalMap = {};

  matches.forEach(m => {
    (m.teams || []).forEach(t => {
      // If individual scorers exist in API
      if (Array.isArray(t.scorers)) {
        t.scorers.forEach(s => {
          const name = typeof s === "string" ? s.trim() : (s.name || "").trim();
          const count = typeof s === "object" && s.goals ? Number(s.goals) : 1;
          if (name) {
            goalMap[name] = (goalMap[name] || 0) + count;
          }
        });
      }
    });
  });

  const explicitScorers = Object.entries(goalMap).map(([name, goals]) => ({ name, goals }));
  if (explicitScorers.length > 0) {
    return explicitScorers.sort((a, b) => b.goals - a.goals).slice(0, topN);
  }

  // If individual scorers not separated in API, rank top offensive goal contributions
  const stats = computePlayerLeagueStats(matches);
  return Object.values(stats)
    .sort((a, b) => b.goalsFor - a.goalsFor)
    .slice(0, topN)
    .map(p => ({ name: p.name, goals: p.goalsFor, isEstimated: false }));
}

/**
 * Computes Top Consistent Losers (players seeking a redemption win).
 * @param {Array} matches
 * @param {number} topN
 * @returns {Array}
 */
export function computeTopConsistentLosers(matches = [], topN = 3) {
  const stats = computePlayerLeagueStats(matches);
  return Object.values(stats)
    .sort((a, b) => {
      if (b.losses !== a.losses) return b.losses - a.losses;
      if (a.wins !== b.wins) return a.wins - b.wins; // Fewer wins ranked higher
      return b.matches - a.matches;
    })
    .slice(0, topN);
}

/**
 * Computes Top Goal Impact Players (Team goals scored when playing).
 * @param {Array} matches
 * @param {number} topN
 * @returns {Array}
 */
export function computeTopGoalImpactPlayers(matches = [], topN = 3) {
  const stats = computePlayerLeagueStats(matches);
  return Object.values(stats)
    .sort((a, b) => b.goalsFor - a.goalsFor)
    .slice(0, topN);
}

/**
 * Computes direct player-vs-player head-to-head rivalry records across opposing teams.
 * @param {Array} matches
 * @param {number} minMatchups
 * @returns {Array<{ p1: string, p2: string, matches: number, p1Wins: number, p2Wins: number, draws: number, p1Goals: number, p2Goals: number }>}
 */
export function computePlayerH2HRivalries(matches = [], minMatchups = 2) {
  const rivalryMap = {};

  matches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("voyager"));
    const bootsTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("boot"));
    if (!voyTeam || !bootsTeam) return;

    const vScore = Number(voyTeam.score) || 0;
    const bScore = Number(bootsTeam.score) || 0;
    const voyMembers = (voyTeam.members || []).map(n => n.trim());
    const bootsMembers = (bootsTeam.members || []).map(n => n.trim());

    voyMembers.forEach(p1 => {
      bootsMembers.forEach(p2 => {
        const [a, b] = p1.localeCompare(p2) < 0 ? [p1, p2] : [p2, p1];
        const key = `${a} vs ${b}`;
        if (!rivalryMap[key]) {
          rivalryMap[key] = {
            p1: a,
            p2: b,
            matches: 0,
            p1Wins: 0,
            p2Wins: 0,
            draws: 0,
            p1Goals: 0,
            p2Goals: 0
          };
        }
        rivalryMap[key].matches++;
        const p1IsVoy = (p1 === a);
        const aScore = p1IsVoy ? vScore : bScore;
        const bScoreVal = p1IsVoy ? bScore : vScore;
        rivalryMap[key].p1Goals += aScore;
        rivalryMap[key].p2Goals += bScoreVal;

        if (aScore > bScoreVal) {
          rivalryMap[key].p1Wins++;
        } else if (bScoreVal > aScore) {
          rivalryMap[key].p2Wins++;
        } else {
          rivalryMap[key].draws++;
        }
      });
    });
  });

  return Object.values(rivalryMap)
    .filter(r => r.matches >= minMatchups)
    .sort((a, b) => {
      if (b.matches !== a.matches) return b.matches - a.matches;
      const diffA = Math.abs(a.p1Wins - a.p2Wins);
      const diffB = Math.abs(b.p1Wins - b.p2Wins);
      return diffB - diffA;
    });
}

/**
 * Computes individual player win rates segmented by jersey/team (Voyagers vs Boots & Beers).
 * @param {Array} matches
 * @returns {Array<{ name: string, voyagers: Object, boots: Object, totalMatches: number }>}
 */
export function computePlayerJerseyWinRates(matches = []) {
  const jerseyStats = {};

  matches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("voyager"));
    const bootsTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("boot"));
    if (!voyTeam || !bootsTeam) return;

    const vScore = Number(voyTeam.score) || 0;
    const bScore = Number(bootsTeam.score) || 0;

    const recordJersey = (name, isVoyagers) => {
      const cleanName = name.trim();
      if (!jerseyStats[cleanName]) {
        jerseyStats[cleanName] = {
          name: cleanName,
          voyagers: { matches: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0 },
          boots: { matches: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0 }
        };
      }
      const target = isVoyagers ? jerseyStats[cleanName].voyagers : jerseyStats[cleanName].boots;
      const myScore = isVoyagers ? vScore : bScore;
      const oppScore = isVoyagers ? bScore : vScore;

      target.matches++;
      target.goalsFor += myScore;
      target.goalsAgainst += oppScore;
      if (myScore > oppScore) target.wins++;
      else if (oppScore > myScore) target.losses++;
      else target.draws++;
    };

    (voyTeam.members || []).forEach(name => recordJersey(name, true));
    (bootsTeam.members || []).forEach(name => recordJersey(name, false));
  });

  Object.values(jerseyStats).forEach(p => {
    p.voyagers.winRate = p.voyagers.matches > 0 ? Math.round((p.voyagers.wins / p.voyagers.matches) * 100) : null;
    p.boots.winRate = p.boots.matches > 0 ? Math.round((p.boots.wins / p.boots.matches) * 100) : null;
    p.totalMatches = p.voyagers.matches + p.boots.matches;
  });

  return Object.values(jerseyStats);
}

/**
 * Computes defensive leakage and lockdown metrics per player.
 * @param {Array} matches
 * @param {number} topN
 * @returns {Array<{ name: string, matches: number, goalsAgainst: number, goalsAgainstPerMatch: number, goalDifference: number }>}
 */
export function computeDefensiveLeakageStats(matches = [], topN = 5) {
  const stats = computePlayerLeagueStats(matches);
  return Object.values(stats)
    .filter(p => p.matches >= 2)
    .map(p => ({
      name: p.name,
      matches: p.matches,
      goalsAgainst: p.goalsAgainst,
      goalsAgainstPerMatch: Number((p.goalsAgainst / p.matches).toFixed(1)),
      goalDifference: p.goalsFor - p.goalsAgainst
    }))
    .sort((a, b) => a.goalsAgainstPerMatch - b.goalsAgainstPerMatch || b.goalDifference - a.goalDifference)
    .slice(0, topN);
}

/**
 * Computes clutch goalscoring impact (goals in 1-goal margin games / draws) vs blowout goals and hat-tricks.
 * @param {Array} matches
 * @returns {{ clutchScorers: Array<{ name: string, clutchGoals: number }>, hatTricks: Array<{ name: string, goals: number, date: string, team: string, matchResult: string }> }}
 */
export function computeClutchScorers(matches = []) {
  const clutchGoalMap = {};
  const blowoutGoalMap = {};
  const hatTricks = [];

  matches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("voyager"));
    const bootsTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("boot"));
    if (!voyTeam || !bootsTeam) return;

    const vScore = Number(voyTeam.score) || 0;
    const bScore = Number(bootsTeam.score) || 0;
    const margin = Math.abs(vScore - bScore);
    const isClutchMatch = margin <= 1;

    [voyTeam, bootsTeam].forEach(team => {
      (team.scorers || []).forEach(s => {
        if (s.is_own_goal) return;
        const name = (typeof s === "string" ? s : s.name || "").trim();
        const goals = typeof s === "object" && s.goals ? Number(s.goals) : 1;
        if (!name) return;

        if (isClutchMatch) {
          clutchGoalMap[name] = (clutchGoalMap[name] || 0) + goals;
        } else {
          blowoutGoalMap[name] = (blowoutGoalMap[name] || 0) + goals;
        }

        if (goals >= 3) {
          hatTricks.push({
            name,
            goals,
            date: m.match_date,
            team: team.team,
            matchResult: `${vScore}-${bScore}`
          });
        }
      });
    });
  });

  const clutchScorers = Object.entries(clutchGoalMap)
    .map(([name, goals]) => ({ name, clutchGoals: goals }))
    .sort((a, b) => b.clutchGoals - a.clutchGoals);

  return { clutchScorers, hatTricks };
}

/**
 * Computes overall derby pace, goal averages, and scoring records.
 * @param {Array} matches
 * @returns {Object}
 */
export function computeDerbyTrends(matches = []) {
  const h2h = computeHeadToHeadSummary(matches);
  const totalMatches = matches.length;
  const totalGoals = (h2h.voyagersGoals || 0) + (h2h.bootsGoals || 0);
  const avgGoalsPerMatch = totalMatches > 0 ? Number((totalGoals / totalMatches).toFixed(1)) : 0;

  let highestScoringMatch = null;
  let maxGoals = -1;
  (h2h.matchHistory || []).forEach(m => {
    const sum = m.voyagersScore + m.bootsScore;
    if (sum > maxGoals) {
      maxGoals = sum;
      highestScoringMatch = m;
    }
  });

  return {
    totalMatches,
    totalGoals,
    avgGoalsPerMatch,
    voyagersWins: h2h.voyagersWins,
    bootsWins: h2h.bootsWins,
    draws: h2h.draws,
    voyagersGoals: h2h.voyagersGoals,
    bootsGoals: h2h.bootsGoals,
    highestScoringMatch
  };
}

/**
 * Computes Plus/Minus (+/- Goal Differential per match) and Moneyball Value Over Expectation
 * by comparing each player's FIFA OVR rating against their real on-pitch results.
 * @param {Array} matches
 * @param {Array} playerDb
 * @returns {Object} { plusMinusLeaders, overperformers, underperformers, allPlayerMetrics, avgLeagueOvr }
 */
export function computePlusMinusAndMoneyballStats(matches = [], playerDb = []) {
  const stats = computePlayerLeagueStats(matches);
  const topScorers = computeTopGoalScorers(matches, 100);
  const scorerMap = {};
  topScorers.forEach(s => {
    scorerMap[s.name.toLowerCase().trim()] = s.goals;
  });

  const resolveDbPlayer = (name) => {
    if (!name || !Array.isArray(playerDb)) return null;
    const clean = name.toLowerCase().trim();
    return playerDb.find(
      p => p.name?.toLowerCase().trim() === clean ||
           p.name?.toLowerCase().split(" ")[0] === clean
    ) || null;
  };

  const playerEntries = Object.values(stats).filter(p => p.matches > 0);
  if (playerEntries.length === 0) {
    return { plusMinusLeaders: [], overperformers: [], underperformers: [], allPlayerMetrics: [], avgLeagueOvr: 80 };
  }

  const mappedWithOvr = playerEntries.map(p => {
    const dbP = resolveDbPlayer(p.name);
    return {
      ...p,
      ovr: dbP?.ovr || 80,
      position: dbP?.position || "MID"
    };
  });

  const avgLeagueOvr = Math.round(
    (mappedWithOvr.reduce((acc, p) => acc + p.ovr, 0) / mappedWithOvr.length) * 10
  ) / 10;

  const allPlayerMetrics = mappedWithOvr.map(p => {
    const cleanName = p.name.toLowerCase().trim();
    const individualGoals = scorerMap[cleanName] || 0;
    const goalDiff = p.goalsFor - p.goalsAgainst;
    const plusMinusPerMatch = Number((goalDiff / p.matches).toFixed(1));
    const goalsPerMatch = Number((individualGoals / p.matches).toFixed(2));

    const bc = computePlayerBalanceContext(matches, p.name);
    const balanceTiltAdjustment = bc.totalWithBalance > 0
      ? ((bc.favoredMatches - bc.adverseMatches) / bc.totalWithBalance) * 10
      : 0;

    // Expected win rate based on player OVR relative to league mean OVR, adjusted for team balance difficulty
    const expectedWinRate = Math.max(20, Math.min(85, Math.round(50 + (p.ovr - avgLeagueOvr) * 3.0 + balanceTiltAdjustment)));
    const winRateDelta = p.winRate - expectedWinRate;

    // Sample confidence weight (ramps up to 1.0 at 2+ matches)
    const sampleWeight = Math.min(1.0, p.matches / 2);
    const moneyballScore = Number(
      ((plusMinusPerMatch * 12 + winRateDelta * 0.75 + goalsPerMatch * 10) * sampleWeight).toFixed(1)
    );

    return {
      name: p.name,
      position: p.position,
      ovr: p.ovr,
      matches: p.matches,
      wins: p.wins,
      draws: p.draws,
      losses: p.losses,
      winRate: p.winRate,
      expectedWinRate,
      winRateDelta,
      individualGoals,
      goalsPerMatch,
      goalsFor: p.goalsFor,
      goalsAgainst: p.goalsAgainst,
      goalDiff,
      plusMinusPerMatch,
      moneyballScore,
      balanceContext: bc
    };
  });

  const minGames = allPlayerMetrics.some(p => p.matches >= 2) ? 2 : 1;

  const plusMinusLeaders = [...allPlayerMetrics]
    .filter(p => p.matches >= minGames)
    .sort((a, b) => b.plusMinusPerMatch - a.plusMinusPerMatch || b.goalDiff - a.goalDiff || b.wins - a.wins);

  const overperformers = [...allPlayerMetrics]
    .filter(p => p.matches >= minGames && (p.moneyballScore > 0 || p.winRateDelta > 0))
    .sort((a, b) => b.moneyballScore - a.moneyballScore || b.winRateDelta - a.winRateDelta);

  const underperformers = [...allPlayerMetrics]
    .filter(p => p.matches >= minGames && (p.moneyballScore < 0 || p.winRateDelta < 0))
    .sort((a, b) => a.moneyballScore - b.moneyballScore || a.winRateDelta - b.winRateDelta);

  return {
    plusMinusLeaders,
    overperformers,
    underperformers,
    allPlayerMetrics,
    avgLeagueOvr
  };
}

/**
 * Computes Giant Killers (players who win when their team is rated weaker pre-match)
 * and Safe Closers / Front-Runners (players who convert favored matchups into wins),
 * plus overall league upset rates.
 * @param {Array} matches
 * @returns {Object} { giantKillers, frontRunners, upsetVictims, leagueUpsetSummary }
 */
export function computeGiantKillersAndClosers(matches = []) {
  const stats = computePlayerLeagueStats(matches);
  const playerNames = Object.keys(stats);

  const profiles = playerNames.map(name => {
    const bc = computePlayerBalanceContext(matches, name);
    const pStat = stats[name];
    return {
      name,
      matches: pStat.matches,
      wins: pStat.wins,
      winRate: pStat.winRate,
      ...bc
    };
  });

  const giantKillers = profiles
    .filter(p => p.adverseMatches > 0 && p.adverseWins > 0)
    .sort((a, b) => b.adverseWins - a.adverseWins || b.adverseWinRate - a.adverseWinRate || b.winRate - a.winRate);

  const frontRunners = profiles
    .filter(p => p.favoredMatches > 0 && p.favoredWins > 0)
    .sort((a, b) => b.favoredWinRate - a.favoredWinRate || b.favoredWins - a.favoredWins || b.winRate - a.winRate);

  const upsetVictims = profiles
    .filter(p => p.favoredMatches > 0 && p.favoredWins < p.favoredMatches)
    .map(p => ({ ...p, favoredDrops: p.favoredMatches - p.favoredWins }))
    .sort((a, b) => b.favoredDrops - a.favoredDrops || a.favoredWinRate - b.favoredWinRate);

  // League-wide favorite vs underdog match outcomes
  let tiltedMatches = 0;
  let favoriteWins = 0;
  let underdogUpsets = 0;
  let tiltedDraws = 0;

  (matches || []).forEach(m => {
    if (!m.balance || !Array.isArray(m.teams) || m.teams.length < 2) return;
    const netBalance = ((m.balance.attack || 0) + (m.balance.midfield || 0) + (m.balance.defense || 0)) / 3;
    if (Math.abs(netBalance) < 0.2) return; // Even match

    tiltedMatches++;
    const teamAScore = Number(m.teams[0].score) || 0;
    const teamBScore = Number(m.teams[1].score) || 0;
    const favIsA = netBalance < 0; // negative favors Team A / Voyagers

    if (teamAScore === teamBScore) {
      tiltedDraws++;
    } else if ((favIsA && teamAScore > teamBScore) || (!favIsA && teamBScore > teamAScore)) {
      favoriteWins++;
    } else {
      underdogUpsets++;
    }
  });

  const upsetRate = tiltedMatches > 0 ? Math.round((underdogUpsets / tiltedMatches) * 100) : 0;
  const favoriteWinRate = tiltedMatches > 0 ? Math.round((favoriteWins / tiltedMatches) * 100) : 0;

  return {
    giantKillers,
    frontRunners,
    upsetVictims,
    leagueUpsetSummary: {
      tiltedMatches,
      favoriteWins,
      underdogUpsets,
      tiltedDraws,
      upsetRate,
      favoriteWinRate
    }
  };
}

/**
 * Computes Golden Duos, Cursed Pairings (teammates who struggle when paired together),
 * and Kryptonite Nemeses (most lopsided 1v1 opposing records).
 * @param {Array} matches
 * @param {number} minMatches
 * @returns {Object} { goldenDuos, cursedDuos, kryptoniteRivalries }
 */
export function computeChemistryAndKryptoniteStats(matches = [], minMatches = 2) {
  const duoMap = {};

  (matches || []).forEach(m => {
    if (!Array.isArray(m.teams) || m.teams.length < 2) return;
    m.teams.forEach(t => {
      const otherTeam = m.teams.find(ot => ot !== t);
      if (!otherTeam) return;

      const myScore = Number(t.score) || 0;
      const oppScore = Number(otherTeam.score) || 0;
      const gd = myScore - oppScore;
      const isWin = myScore > oppScore;
      const isDraw = myScore === oppScore;

      const members = (t.members || []).map(n => n.trim()).filter(Boolean).sort();
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const key = `${members[i]} & ${members[j]}`;
          if (!duoMap[key]) {
            duoMap[key] = {
              label: key,
              p1: members[i],
              p2: members[j],
              matches: 0,
              wins: 0,
              draws: 0,
              losses: 0,
              goalsFor: 0,
              goalsAgainst: 0,
              goalDiff: 0
            };
          }
          const d = duoMap[key];
          d.matches++;
          d.goalsFor += myScore;
          d.goalsAgainst += oppScore;
          d.goalDiff += gd;
          if (isWin) d.wins++;
          else if (isDraw) d.draws++;
          else d.losses++;
        }
      }
    });
  });

  const qualifiedDuos = Object.values(duoMap)
    .filter(d => d.matches >= minMatches)
    .map(d => ({
      ...d,
      winRate: Math.round((d.wins / d.matches) * 100),
      plusMinusPerMatch: Number((d.goalDiff / d.matches).toFixed(1))
    }));

  const goldenDuos = [...qualifiedDuos]
    .filter(d => d.wins > 0)
    .sort((a, b) => b.winRate - a.winRate || b.wins - a.wins || b.goalDiff - a.goalDiff);

  const cursedDuos = [...qualifiedDuos]
    .filter(d => d.losses > 0 && d.winRate <= 50)
    .sort((a, b) => a.winRate - b.winRate || b.losses - a.losses || a.goalDiff - b.goalDiff);

  // Kryptonite Nemeses from opposing H2H rivalries
  const rawRivalries = computePlayerH2HRivalries(matches, minMatches);
  const kryptoniteRivalries = rawRivalries
    .filter(r => r.p1Wins !== r.p2Wins)
    .map(r => {
      const p1Dominant = r.p1Wins > r.p2Wins;
      const dominant = p1Dominant ? r.p1 : r.p2;
      const victim = p1Dominant ? r.p2 : r.p1;
      const domWins = p1Dominant ? r.p1Wins : r.p2Wins;
      const vicWins = p1Dominant ? r.p2Wins : r.p1Wins;
      const domGoals = p1Dominant ? r.p1Goals : r.p2Goals;
      const vicGoals = p1Dominant ? r.p2Goals : r.p1Goals;
      const winDiff = domWins - vicWins;
      const domWinRate = Math.round((domWins / r.matches) * 100);

      return {
        dominant,
        victim,
        matches: r.matches,
        domWins,
        vicWins,
        draws: r.draws,
        winDiff,
        domWinRate,
        domGoals,
        vicGoals,
        goalDiff: domGoals - vicGoals
      };
    })
    .sort((a, b) => b.winDiff - a.winDiff || b.domWinRate - a.domWinRate || b.goalDiff - a.goalDiff);

  return {
    goldenDuos,
    cursedDuos,
    kryptoniteRivalries
  };
}

/**
 * Computes Meta-Tactical Anatomy ("What Actually Wins Derbies?"):
 * Evaluates every historical match to determine which tactical sectors (Attack, Midfield, Defense)
 * and team attributes (Pace, Passing, Shooting, Physicality, Chemistry) actually convert into wins.
 * @param {Array} matches
 * @param {Array} playerDb
 * @param {Object} sectorWeights
 * @returns {Object}
 */
export function computeMetaTacticalAnatomy(matches = [], playerDb = [], sectorWeights = null) {
  const sw = sectorWeights || DEFAULT_SECTOR_WEIGHTS;
  const modelVal = validateBalancerModel(matches, playerDb, sw);

  const resolvePlayer = (name) => {
    if (!name || !Array.isArray(playerDb)) return null;
    const clean = name.toLowerCase().trim();
    return playerDb.find(
      p => p.name?.toLowerCase().trim() === clean ||
           p.id?.toLowerCase() === clean ||
           p.name?.toLowerCase().split(" ")[0] === clean
    ) || null;
  };

  const factors = {
    attack:    { key: "attack",    label: "⚔️ Attack Sector",     category: "sector",    ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0, corr: modelVal.sectorCorrelations?.attack || 0 },
    midfield:  { key: "midfield",  label: "⚙️ Midfield Control",  category: "sector",    ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0, corr: modelVal.sectorCorrelations?.midfield || 0 },
    defense:   { key: "defense",   label: "🛡️ Defense & GK Wall", category: "sector",    ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0, corr: modelVal.sectorCorrelations?.defense || 0 },
    pace:      { key: "pace",      label: "⚡ Team Pace (PAC)",   category: "attribute", ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0 },
    passing:   { key: "passing",   label: "🎯 Passing & Vision",  category: "attribute", ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0 },
    physical:  { key: "physical",  label: "💪 Physical & Stamina",category: "attribute", ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0 },
    chemistry: { key: "chemistry", label: "🤝 Chemistry Links",   category: "attribute", ledMatches: 0, winsWhenLeading: 0, drawsWhenLeading: 0 }
  };

  let analyzedMatches = 0;

  (matches || []).forEach(m => {
    if (!Array.isArray(m.teams) || m.teams.length < 2) return;
    const tA = m.teams[0];
    const tB = m.teams[1];
    const scoreA = Number(tA.score);
    const scoreB = Number(tB.score);
    if (Number.isNaN(scoreA) || Number.isNaN(scoreB)) return;

    const playersA = (tA.members || []).map(resolvePlayer).filter(Boolean);
    const playersB = (tB.members || []).map(resolvePlayer).filter(Boolean);

    let valsA, valsB;
    if (playersA.length >= 2 && playersB.length >= 2) {
      const sA = calculateTeamStats(playersA, {}, sw, false);
      const sB = calculateTeamStats(playersB, {}, sw, false);
      valsA = {
        attack: sA.attack,
        midfield: sA.midfield,
        defense: sA.defense,
        pace: sA.pace,
        passing: sA.passing,
        physical: sA.physical,
        chemistry: sA.synergyCount
      };
      valsB = {
        attack: sB.attack,
        midfield: sB.midfield,
        defense: sB.defense,
        pace: sB.pace,
        passing: sB.passing,
        physical: sB.physical,
        chemistry: sB.synergyCount
      };
    } else if (m.balance) {
      // Fallback to recorded pre-match balance if playerDb wasn't passed
      valsA = {
        attack: -(m.balance.attack || 0),
        midfield: -(m.balance.midfield || 0),
        defense: -(m.balance.defense || 0),
        pace: 0, passing: 0, physical: 0, chemistry: 0
      };
      valsB = {
        attack: (m.balance.attack || 0),
        midfield: (m.balance.midfield || 0),
        defense: (m.balance.defense || 0),
        pace: 0, passing: 0, physical: 0, chemistry: 0
      };
    } else {
      return;
    }

    analyzedMatches++;
    const aWon = scoreA > scoreB;
    const bWon = scoreB > scoreA;
    const isDraw = scoreA === scoreB;

    Object.keys(factors).forEach(k => {
      const diff = (valsA[k] || 0) - (valsB[k] || 0);
      if (Math.abs(diff) < 0.1) return; // Tied in this metric
      const f = factors[k];
      f.ledMatches++;
      const leaderWon = (diff > 0 && aWon) || (diff < 0 && bWon);
      if (leaderWon) f.winsWhenLeading++;
      else if (isDraw) f.drawsWhenLeading++;
    });
  });

  const factorList = Object.values(factors).map(f => {
    const winConversionRate = f.ledMatches > 0 ? Math.round((f.winsWhenLeading / f.ledMatches) * 100) : 50;
    const unbeatenRate = f.ledMatches > 0 ? Math.round(((f.winsWhenLeading + f.drawsWhenLeading) / f.ledMatches) * 100) : 50;
    return {
      ...f,
      winConversionRate,
      unbeatenRate
    };
  });

  const sectors = factorList.filter(f => f.category === "sector").sort((a, b) => b.winConversionRate - a.winConversionRate || Math.abs(b.corr) - Math.abs(a.corr));
  const attributes = factorList.filter(f => f.category === "attribute" && f.ledMatches > 0).sort((a, b) => b.winConversionRate - a.winConversionRate || b.unbeatenRate - a.unbeatenRate);

  const topSector = sectors[0] || { label: "⚙️ Midfield Control", winConversionRate: 67, corr: 0.5 };
  const topAttribute = attributes[0] || { label: "⚡ Team Pace (PAC)", winConversionRate: 67, unbeatenRate: 75 };

  return {
    analyzedMatches,
    alignmentRate: modelVal.alignmentRate,
    meanError: modelVal.meanError,
    sectors,
    attributes,
    topSector,
    topAttribute,
    matchEvaluations: modelVal.matchEvaluations
  };
}

/**
 * Formats a comprehensive historical league summary string suitable for LLM analysis.
 * Implements the Grounded Hybrid Architecture:
 * Layer 1: Match-by-Match Raw Log (lineups, scorelines, scorers)
 * Layer 2: Player Database Attribute Matrix (OVR, positions, PAC/SHO/PAS/DEF/PHY/GK)
 * Layer 3: Verified Statistical Ground-Truth Anchors (exact H2H, duos, clutch, leakage)
 *
 * @param {Array} matches
 * @param {Array|null} filterPlayers
 * @param {Array|null} playerDb
 * @returns {string}
 */
export function formatLeagueSummaryForAi(matches = [], filterPlayers = null, playerDb = null) {
  const h2h = computeHeadToHeadSummary(matches);
  if (h2h.totalMatches === 0) return "";

  const allowedNames = filterPlayers && filterPlayers.length > 0
    ? new Set(filterPlayers.map(p => (typeof p === "string" ? p : p.name).toLowerCase().trim()))
    : null;

  // Layer 1: Raw Match-by-Match Log
  const rawMatchLines = h2h.matchHistory.map(m => {
    const voyScorers = (m.voyagersScorers || [])
      .filter(s => !s.is_own_goal)
      .map(s => `${s.name}${s.goals > 1 ? ` (${s.goals}G)` : ''}`)
      .join(", ") || "none";
    const bootsScorers = (m.bootsScorers || [])
      .filter(s => !s.is_own_goal)
      .map(s => `${s.name}${s.goals > 1 ? ` (${s.goals}G)` : ''}`)
      .join(", ") || "none";

    const balanceLine = m.balanceSummary?.hasBalance
      ? `\n  Team Balance Feedback: ATT (${m.balanceSummary.attack.label}) | MID (${m.balanceSummary.midfield.label}) | DEF (${m.balanceSummary.defense.label})`
      : "";

    return `• Date ${m.date}: Voyagers ${m.voyagersScore} [Scorers: ${voyScorers}] vs ${m.bootsScore} Boots & Beers [Scorers: ${bootsScorers}]${balanceLine}
  Voyagers Lineup: ${(m.voyagersMembers || []).join(", ")}
  Boots Lineup: ${(m.bootsMembers || []).join(", ")}`;
  }).join("\n");

  // Layer 2: Player Database Attributes
  let playerAttributesText = "";
  if (Array.isArray(playerDb) && playerDb.length > 0) {
    const playerLines = playerDb
      .filter(p => !allowedNames || allowedNames.has(p.name.toLowerCase().trim()))
      .map(p => {
        const a = p.attributes || {};
        const pos = p.position || "MID";
        const secPos = p.secondaryPosition && p.secondaryPosition !== pos ? ` (Sec: ${p.secondaryPosition})` : "";
        const gkStr = a.gk ? `, GK: ${a.gk}` : "";
        return `• ${p.name}: ${pos}${secPos} | OVR: ${p.ovr || 75} [PAC: ${a.pac ?? 70}, SHO: ${a.sho ?? 70}, PAS: ${a.pas ?? 70}, DRI: ${a.dri ?? 70}, DEF: ${a.def ?? 70}, PHY: ${a.phy ?? 70}${gkStr}]`;
      });
    if (playerLines.length > 0) {
      playerAttributesText = `\n=== PLAYER DATABASE ATTRIBUTE MATRIX ===\n${playerLines.join("\n")}\n`;
    }
  }

  // Layer 3: Verified Statistical Anchors
  const trends = computeDerbyTrends(matches);
  const rivalries = computePlayerH2HRivalries(matches, 2).slice(0, 5);
  const chemistries = computeTopWinningChemistries(matches).slice(0, 4);
  const clutch = computeClutchScorers(matches);
  const defensive = computeDefensiveLeakageStats(matches, 5);
  const jerseyStats = computePlayerJerseyWinRates(matches).filter(p => p.totalMatches >= 2 && p.voyagers.matches > 0 && p.boots.matches > 0).slice(0, 5);
  const moneyball = computePlusMinusAndMoneyballStats(matches, playerDb || []);
  const giantKillers = computeGiantKillersAndClosers(matches);
  const chemKrypto = computeChemistryAndKryptoniteStats(matches, 2);
  const metaTactics = computeMetaTacticalAnatomy(matches, playerDb || []);

  const allScorers = computeTopGoalScorers(matches, 30);
  const activeScorers = (allowedNames ? allScorers.filter(s => allowedNames.has(s.name.toLowerCase().trim())) : allScorers).slice(0, 5);

  let out = `=== MATCH-BY-MATCH HISTORICAL LOG (Season 2026) ===\n${rawMatchLines}\n`;
  if (playerAttributesText) {
    out += playerAttributesText;
  }
  out += `\n=== VERIFIED STATISTICAL GROUND-TRUTH (CITE THESE EXACT FIGURES) ===\n`;
  out += `• Derby Record: Voyagers ${h2h.voyagersWins}W - ${h2h.draws}D - ${h2h.bootsWins}L Boots & Beers (${trends.totalGoals} total goals, ${trends.avgGoalsPerMatch} goals/match avg).\n`;
  out += `• Top Scorers: ${activeScorers.map(s => `${s.name} (${s.goals}G)`).join(", ")}\n`;
  out += `• Plus/Minus (+/- GD per match) Leaders: ${moneyball.plusMinusLeaders.slice(0, 4).map(p => `${p.name} (${p.plusMinusPerMatch > 0 ? '+' : ''}${p.plusMinusPerMatch}/M, Total GD: ${p.goalDiff > 0 ? '+' : ''}${p.goalDiff})`).join(", ")}\n`;
  if (moneyball.overperformers.length > 0) {
    out += `• Moneyball Overperformers (vs OVR expectation): ${moneyball.overperformers.slice(0, 4).map(p => `${p.name} (${p.ovr} OVR, ${p.winRate}% Win vs ${p.expectedWinRate}% Exp, ${p.plusMinusPerMatch > 0 ? '+' : ''}${p.plusMinusPerMatch} GD/M)`).join(", ")}\n`;
  }
  if (giantKillers.giantKillers.length > 0) {
    out += `• Giant Killers (Underdog Wins): ${giantKillers.giantKillers.slice(0, 4).map(g => `${g.name} (${g.adverseWins}W/${g.adverseMatches}M as underdog, ${g.adverseWinRate}%)`).join(", ")}\n`;
  }
  const upsetSummary = giantKillers.leagueUpsetSummary;
  if (upsetSummary && upsetSummary.tiltedMatches > 0) {
    out += `• Team Balance Feedback Record: Favorites ${upsetSummary.favoriteWins}W - ${upsetSummary.tiltedDraws}D - ${upsetSummary.underdogUpsets}L (${upsetSummary.favoriteWinRate}% favorite win rate, ${upsetSummary.upsetRate}% upset rate across ${upsetSummary.tiltedMatches} tilted matches)\n`;
  }
  out += `• Verified Hat-Tricks: ${clutch.hatTricks.map(ht => `${ht.name} (${ht.goals}G on ${ht.date})`).join(", ") || 'None'}\n`;
  out += `• Clutch Scorers (<=1 goal margins/draws): ${clutch.clutchScorers.slice(0, 4).map(c => `${c.name} (${c.clutchGoals} clutch goals)`).join(", ")}\n`;
  out += `• Top Winning Duos: ${chemistries.map(c => `${c.p1} & ${c.p2} (${c.wins} wins)`).join(", ")}\n`;
  if (chemKrypto.cursedDuos.length > 0) {
    out += `• Cursed Pairings (Struggle Together): ${chemKrypto.cursedDuos.slice(0, 3).map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.draws}D-${d.losses}L, ${d.winRate}% win rate, ${d.goalDiff} GD)`).join(", ")}\n`;
  }
  if (chemKrypto.kryptoniteRivalries.length > 0) {
    out += `• Kryptonite Nemeses (1v1 Dominance): ${chemKrypto.kryptoniteRivalries.slice(0, 4).map(k => `${k.dominant} dominates ${k.victim} (${k.domWins}W-${k.draws}D-${k.vicWins}L in ${k.matches} clashes)`).join("; ")}\n`;
  }
  out += `• Top Player H2H Rivalries: ${rivalries.map(r => `${r.p1} vs ${r.p2} (${r.matches} matches: ${r.p1} ${r.p1Wins}W - ${r.draws}D - ${r.p2Wins}W ${r.p2})`).join("; ")}\n`;
  out += `• Defensive Leakage (Goals conceded/match): ${defensive.map(d => `${d.name} (${d.goalsAgainstPerMatch} GA/match)`).join(", ")}\n`;
  if (jerseyStats.length > 0) {
    out += `• Jersey Win Rates: ${jerseyStats.map(j => `${j.name} (Voyagers: ${j.voyagers.winRate}% vs Boots: ${j.boots.winRate}%)`).join(", ")}\n`;
  }
  out += `• Meta-Tactical Sector Win Conversion: ${metaTactics.sectors.map(s => `${s.label}: ${s.winConversionRate}% win rate when leading (r=${s.corr})`).join(" | ")}\n`;

  return out;
}

/**
 * Builds structured performance and sector potential data for all players in the database
 * to be analyzed by AI Scout.
 * @param {Array} players - list of players from db.getAll()
 * @param {Array} matches - list of match records from fetchLeagueMatches()
 * @param {Object} sectorWeights - active sector weights
 * @returns {Object} { playerProfiles, topDuoPerformances, leagueOverview }
 */
export function buildScoutAnalysisPayload(players = [], matches = [], sectorWeights = null) {
  const playerStats = computePlayerLeagueStats(matches);
  const topScorers = computeTopGoalScorers(matches, 50);
  const scorerMap = {};
  topScorers.forEach(s => scorerMap[s.name.toLowerCase().trim()] = s.goals);

  // Compute all teammate duos and their combined win records
  const duoMap = {};
  matches.forEach(m => {
    (m.teams || []).forEach(t => {
      const otherTeam = (m.teams || []).find(ot => ot !== t);
      const isWinner = otherTeam && Number(t.score) > Number(otherTeam.score);
      const isDraw = otherTeam && Number(t.score) === Number(otherTeam.score);

      const members = (t.members || []).map(n => n.trim()).sort();
      for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) {
          const key = `${members[i]}|||${members[j]}`;
          if (!duoMap[key]) {
            duoMap[key] = { p1Name: members[i], p2Name: members[j], matches: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0 };
          }
          duoMap[key].matches++;
          duoMap[key].goalsFor += Number(t.score) || 0;
          if (isWinner) duoMap[key].wins++;
          else if (isDraw) duoMap[key].draws++;
          else duoMap[key].losses++;
        }
      }
    });
  });

  const duoList = Object.values(duoMap).map(d => ({
    ...d,
    winRate: d.matches > 0 ? Math.round((d.wins / d.matches) * 100) : 0
  })).filter(d => d.matches >= 2); // At least 2 matches together

  // Map each player to their historical performance + current attributes & positions
  const playerProfiles = players.map(p => {
    const cleanName = p.name.trim().toLowerCase();
    const stats = Object.entries(playerStats).find(([k]) => k.toLowerCase() === cleanName)?.[1] || {
      matches: 0, wins: 0, draws: 0, losses: 0, winRate: 0, goalsFor: 0, goalsAgainst: 0
    };
    const goals = scorerMap[cleanName] || 0;
    const a = p.attributes || { pac: 70, sho: 70, pas: 70, dri: 70, def: 70, phy: 70, gk: 20 };

    const balanceContext = computePlayerBalanceContext(matches, p.name);

    return {
      id: p.id,
      name: p.name,
      position: p.position,
      secondaryPosition: p.secondaryPosition || p.position,
      ovr: p.ovr || 75,
      attributes: { ...a },
      chemistryPartners: p.chemistryPartners || [],
      leagueStats: {
        matches: stats.matches,
        wins: stats.wins,
        draws: stats.draws,
        losses: stats.losses,
        winRate: stats.winRate,
        goals: goals,
        goalsFor: stats.goalsFor,
        goalsAgainst: stats.goalsAgainst,
        goalsPerMatch: stats.matches > 0 ? Number((goals / stats.matches).toFixed(1)) : 0,
        goalsAgainstPerMatch: stats.matches > 0 ? Number((stats.goalsAgainst / stats.matches).toFixed(1)) : 0,
        goalDifference: stats.goalsFor - stats.goalsAgainst,
        bayesianScore: stats.bayesianScore || 0,
        balanceContext
      }
    };
  });

  const recentMatchesWithBalance = matches.filter(m => m.balance).map(m => ({
    date: m.match_date,
    balance: m.balance,
    balanceSummary: getMatchBalanceSummary(m)
  }));

  return {
    playerProfiles,
    duoList: duoList.sort((a, b) => b.winRate - a.winRate || b.matches - a.matches),
    h2h: computeHeadToHeadSummary(matches),
    recentMatchesWithBalance
  };
}

/**
 * AI Matchup Auditor & Scoreline Predictor
 * Evaluates drafted Team A vs Team B using the 3-pillar model:
 * 1. Historical goal production rate (xG)
 * 2. Cross-sector mismatch (ATT_A vs DEF_B and ATT_B vs DEF_A)
 * 3. Pairwise Head-to-Head player clashes
 *
 * @param {Array} teamA - List of players on Team A
 * @param {Array} teamB - List of players on Team B
 * @param {Array} matches - League match records
 * @param {Object} [sectorWeights] - Sector weights (optional)
 * @param {Object} [matchdaySettings] - Matchday settings (fitness/form)
 * @returns {Object|null} Full audit report with predicted scoreline, xG, parity index, and micro-swap recommendation
 */
export function auditTeamMatchup(teamA = [], teamB = [], matches = [], sectorWeights = null, matchdaySettings = {}) {
  if (!teamA || !teamB || teamA.length === 0 || teamB.length === 0) return null;

  // 1. League Baseline Pace
  const trends = computeDerbyTrends(matches);
  const totalMatches = trends.totalMatches || 1;
  const leagueTotalGoals = trends.totalGoals || 32;
  const baselineTeamPace = leagueTotalGoals / (2 * totalMatches); // e.g. 4.0 goals / team / match

  // 2. Extract Player Historical Stats & Goalscoring rates
  const playerStats = computePlayerLeagueStats(matches);
  const topScorers = computeTopGoalScorers(matches, 50);
  const scorerMap = {};
  topScorers.forEach(s => scorerMap[s.name.toLowerCase().trim()] = s.goals);

  // Helper to extract stats for a player
  const getPlayerHistory = (p) => {
    const clean = p.name.trim().toLowerCase();
    const stat = Object.entries(playerStats).find(([k]) => k.toLowerCase() === clean)?.[1] || {
      matches: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0
    };
    const goals = scorerMap[clean] || 0;
    const gPerMatch = stat.matches > 0 ? (goals / stat.matches) : (p.position === 'FWD' ? 0.7 : p.position === 'MID' ? 0.4 : 0.1);
    const gaPerMatch = stat.matches > 0 ? (stat.goalsAgainst / stat.matches) : 4.0;
    return { ...stat, goals, gPerMatch, gaPerMatch };
  };

  const histA = teamA.map(p => ({ player: p, ...getPlayerHistory(p) }));
  const histB = teamB.map(p => ({ player: p, ...getPlayerHistory(p) }));

  const totalGoalsA = histA.reduce((sum, h) => sum + h.goals, 0);
  const totalGoalsB = histB.reduce((sum, h) => sum + h.goals, 0);

  const squadOffensiveThreatA = histA.reduce((sum, h) => sum + h.gPerMatch, 0);
  const squadOffensiveThreatB = histB.reduce((sum, h) => sum + h.gPerMatch, 0);

  const squadDefensiveLeakageA = histA.reduce((sum, h) => sum + h.gaPerMatch, 0) / histA.length;
  const squadDefensiveLeakageB = histB.reduce((sum, h) => sum + h.gaPerMatch, 0) / histB.length;

  // 3. Sector Potential & Attribute Cross-Factor (Evaluates exact on-pitch matchday positions)
  const statsA = calculateTeamStats(teamA, matchdaySettings, sectorWeights, true);
  const statsB = calculateTeamStats(teamB, matchdaySettings, sectorWeights, true);

  const attA = statsA.attack || 75;
  const defA = statsA.defense || 75;
  const attB = statsB.attack || 75;
  const defB = statsB.defense || 75;

  const crossRatioA = Math.max(0.6, Math.min(1.5, attA / (defB || 75)));
  const crossRatioB = Math.max(0.6, Math.min(1.5, attB / (defA || 75)));

  // 4. Expected Goals (xG) Calculation
  const baselineSquadOffense = 4.0; // standard 8v8 expected squad finishing rate
  const normThreatA = squadOffensiveThreatA / baselineSquadOffense;
  const normThreatB = squadOffensiveThreatB / baselineSquadOffense;
  const normLeakageA = squadDefensiveLeakageA / 4.0;
  const normLeakageB = squadDefensiveLeakageB / 4.0;

  // xG Formula: combines historical finishing against opposing leakage (55%) with attribute cross-delta (45%)
  let xGA = baselineTeamPace * (0.55 * normThreatA * normLeakageB + 0.45 * crossRatioA);
  let xGB = baselineTeamPace * (0.55 * normThreatB * normLeakageA + 0.45 * crossRatioB);

  // Clamp within reasonable recreational football bounds (1.5 to 7.5 goals)
  xGA = Math.max(1.5, Math.min(7.5, Number(xGA.toFixed(1))));
  xGB = Math.max(1.5, Math.min(7.5, Number(xGB.toFixed(1))));

  const scoreA = Math.round(xGA);
  const scoreB = Math.round(xGB);
  const goalDelta = Number((xGA - xGB).toFixed(1));

  // 5. Parity Index (0 - 100%)
  const ovrDelta = Math.abs((statsA.overall || 75) - (statsB.overall || 75));
  const sectorDelta = Math.abs(attA - attB) + Math.abs(defA - defB);
  const parityIndex = Math.max(0, Math.min(100, Math.round(100 - (Math.abs(goalDelta) * 28 + ovrDelta * 2 + sectorDelta * 1.5))));

  let status = "golden_balance";
  let statusLabel = "High Parity (Golden Balance)";
  let statusColor = "emerald";
  if (parityIndex >= 88) {
    status = "golden_balance";
    statusLabel = "High Parity (Golden Balance)";
    statusColor = "emerald";
  } else if (parityIndex >= 72) {
    status = "competitive";
    statusLabel = "Competitive Matchup (Slight Edge)";
    statusColor = "amber";
  } else {
    status = "blowout_risk";
    statusLabel = "Asymmetric Matchup (Blowout Risk)";
    statusColor = "rose";
  }

  // 6. Tactical Audit Bullet Points
  const tacticalObservations = [];
  
  // Firepower comparison
  const topFinisherA = [...histA].sort((a, b) => b.goals - a.goals)[0];
  const topFinisherB = [...histB].sort((a, b) => b.goals - a.goals)[0];
  if (topFinisherA && topFinisherB) {
    const shoA = topFinisherA.player.effectiveAttributes?.sho ?? topFinisherA.player.attributes?.sho ?? 75;
    const shoB = topFinisherB.player.effectiveAttributes?.sho ?? topFinisherB.player.attributes?.sho ?? 75;
    tacticalObservations.push({
      icon: "⚽",
      title: "Finisher Showdown",
      text: `${topFinisherA.player.name} (${topFinisherA.goals}G, ${shoA} SHO) vs ${topFinisherB.player.name} (${topFinisherB.goals}G, ${shoB} SHO)`
    });
  }

  // Defensive Resistance
  tacticalObservations.push({
    icon: "🛡️",
    title: "Defensive Resistance",
    text: `Team A Defense (${defA} DEF, ${squadDefensiveLeakageA.toFixed(1)} GA/M) vs Team B Attack (${attB} ATT) • Team B Defense (${defB} DEF, ${squadDefensiveLeakageB.toFixed(1)} GA/M) vs Team A Attack (${attA} ATT)`
  });

  // Goal Threat Share
  const totalThreat = (squadOffensiveThreatA + squadOffensiveThreatB) || 1;
  const threatShareA = Math.round((squadOffensiveThreatA / totalThreat) * 100);
  const threatShareB = 100 - threatShareA;
  tacticalObservations.push({
    icon: "⚖️",
    title: "Historical Firepower Share",
    text: `Team A holds ${threatShareA}% (${totalGoalsA} historical goals) vs Team B with ${threatShareB}% (${totalGoalsB} historical goals)`
  });

  // 7. Micro-Swap Recommendation (if blowout risk or noticeable imbalance)
  let suggestedSwap = null;
  if (parityIndex < 88 || Math.abs(goalDelta) > 0.8) {
    let bestSwap = null;
    let minDiff = Math.abs(goalDelta);

    for (const pA of teamA) {
      for (const pB of teamB) {
        // Test swapped rosters
        const swappedA = teamA.map(p => p.id === pA.id ? pB : p);
        const swappedB = teamB.map(p => p.id === pB.id ? pA : p);

        // Fast evaluate
        const sHistA = swappedA.map(p => ({ player: p, ...getPlayerHistory(p) }));
        const sHistB = swappedB.map(p => ({ player: p, ...getPlayerHistory(p) }));
        const sThreatA = sHistA.reduce((sum, h) => sum + h.gPerMatch, 0);
        const sThreatB = sHistB.reduce((sum, h) => sum + h.gPerMatch, 0);
        const sStatsA = calculateTeamStats(swappedA, matchdaySettings, sectorWeights);
        const sStatsB = calculateTeamStats(swappedB, matchdaySettings, sectorWeights);

        const sXGA = baselineTeamPace * (0.55 * (sThreatA / baselineSquadOffense) + 0.45 * (sStatsA.attack / (sStatsB.defense || 75)));
        const sXGB = baselineTeamPace * (0.55 * (sThreatB / baselineSquadOffense) + 0.45 * (sStatsB.attack / (sStatsA.defense || 75)));
        const diff = Math.abs(sXGA - sXGB);

        // Positional compatibility bonus
        const posMatch = (pA.position === pB.position) ? 0.2 : 0;
        const scoreVal = diff - posMatch;

        if (scoreVal < minDiff) {
          minDiff = scoreVal;
          const newParity = Math.max(0, Math.min(100, Math.round(100 - (diff * 28 + Math.abs(sStatsA.overall - sStatsB.overall) * 2))));
          bestSwap = {
            playerA: pA,
            playerB: pB,
            newXGA: Number(sXGA.toFixed(1)),
            newXGB: Number(sXGB.toFixed(1)),
            newScoreline: `${Math.round(sXGA)} - ${Math.round(sXGB)}`,
            newParityIndex: newParity,
            rationale: `Swapping ${pA.name} (${pA.position}) for ${pB.name} (${pB.position}) shifts predicted score to ${Math.round(sXGA)} - ${Math.round(sXGB)} (${newParity}% Parity)`
          };
        }
      }
    }
    suggestedSwap = bestSwap;
  }

  return {
    xGA,
    xGB,
    scoreA,
    scoreB,
    predictedScoreline: `${scoreA} - ${scoreB}`,
    goalDelta,
    parityIndex,
    status,
    statusLabel,
    statusColor,
    threatShareA,
    threatShareB,
    totalGoalsA,
    totalGoalsB,
    tacticalObservations,
    suggestedSwap,
    statsA,
    statsB
  };
}

/**
 * Computes Dual-Window Jersey Rotation & Fatigue Statistics for all players.
 * Analyzes short window (default 2 matches) for immediate streaks and long window (default 4 matches) for cumulative exposure.
 * @param {Array} matches - Historical matches array
 * @param {number} shortWindow - Short window size in matches (default 2)
 * @param {number} longWindow - Long window size in matches (default 4)
 * @returns {Object} Jersey rotation stats, streaks, window distributions, and topper rankings.
 */
export function computeJerseyRotationStats(matches = [], shortWindow = 2, longWindow = 4) {
  const validMatches = (matches || [])
    .filter(m => m && Array.isArray(m.teams) && m.teams.length >= 2)
    .sort((a, b) => new Date(b.match_date || 0) - new Date(a.match_date || 0));

  const playerAppearances = {}; // playerNameLower -> [{ date, teamName, isTeamA, isTeamB }]

  validMatches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => (t.team || "").toLowerCase().includes("voyager")) || m.teams[0];
    const bootsTeam = (m.teams || []).find(t => (t.team || "").toLowerCase().includes("boot")) || m.teams[1];

    const teamAName = voyTeam.team || "Voyagers";
    const teamBName = bootsTeam.team || "Boots & Beers";

    (voyTeam.members || []).forEach(name => {
      const trimmed = (name || "").trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (!playerAppearances[key]) {
        playerAppearances[key] = { displayName: trimmed, history: [] };
      }
      playerAppearances[key].history.push({
        date: m.match_date,
        teamName: teamAName,
        teamType: "A",
        isTeamA: true,
        isTeamB: false
      });
    });

    (bootsTeam.members || []).forEach(name => {
      const trimmed = (name || "").trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (!playerAppearances[key]) {
        playerAppearances[key] = { displayName: trimmed, history: [] };
      }
      playerAppearances[key].history.push({
        date: m.match_date,
        teamName: teamBName,
        teamType: "B",
        isTeamA: false,
        isTeamB: true
      });
    });
  });

  const playerJerseyStats = {};
  const allToppers = [];

  Object.entries(playerAppearances).forEach(([key, data]) => {
    const history = data.history; // already newest first
    const totalMatches = history.length;
    if (totalMatches === 0) return;

    // 1. Evaluate last 4 played matches for consecutive streaks (Newest to Oldest)
    const windowSlice = history.slice(0, 4);
    const windowTotal = windowSlice.length;
    const windowCountA = windowSlice.filter(h => h.isTeamA).length;
    const windowCountB = windowSlice.filter(h => h.isTeamB).length;

    // Calculate consecutive streak starting from the most recent match
    let currentStreakCount = 0;
    let currentStreakTeam = null; // 'A' or 'B'
    if (history.length > 0) {
      currentStreakTeam = history[0].teamType;
      for (const h of history) {
        if (h.teamType === currentStreakTeam) {
          currentStreakCount++;
        } else {
          break;
        }
      }
    }

    // 2. Priority Hierarchy:
    // Prio 1: Streak >= 3 (High Fatigue -> Must Switch)
    // Prio 2: Streak == 2 (Medium Fatigue -> Recommend Switch)
    // Prio 3: Streak <= 1 (Neutral -> Can play for either)
    let priority = 3;
    let priorityLabel = "Priority 3 (Neutral)";
    let urgency = "neutral";
    let biasScore = 0;
    let recommendation = "🟢 Neutral (Can play for either)";
    let recommendedTeam = "any";

    if (currentStreakCount >= 3) {
      priority = 1;
      priorityLabel = "Priority 1 (High Fatigue)";
      urgency = "high";
      if (currentStreakTeam === "A") {
        biasScore = 4.0;
        recommendation = "🚨 Priority 1: Must switch to Boots & Beers";
        recommendedTeam = "B";
      } else {
        biasScore = -4.0;
        recommendation = "🚨 Priority 1: Must switch to Voyagers";
        recommendedTeam = "A";
      }
    } else if (currentStreakCount === 2) {
      priority = 2;
      priorityLabel = "Priority 2 (Medium Fatigue)";
      urgency = "medium";
      if (currentStreakTeam === "A") {
        biasScore = 2.0;
        recommendation = "⚠️ Priority 2: Recommend Boots & Beers";
        recommendedTeam = "B";
      } else {
        biasScore = -2.0;
        recommendation = "⚠️ Priority 2: Recommend Voyagers";
        recommendedTeam = "A";
      }
    }

    const statObj = {
      name: data.displayName,
      totalMatches,
      windowSize: 4,
      currentStreakTeam,
      currentStreakCount,
      priority,
      priorityLabel,
      urgency,
      biasScore,
      recommendation,
      recommendedTeam,
      windowCountA,
      windowCountB,
      windowTotal,
      lastPlayedTeam: history[0]?.teamName || "N/A",
      recentHistory: history.slice(0, 4).map(h => h.teamType) // e.g. ['A', 'A', 'A', 'B']
    };

    playerJerseyStats[key] = statObj;
    allToppers.push(statObj);
  });

  // Sort toppers: Priority 1 first, then Priority 2, then by streak count
  const sortedToppers = [...allToppers].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.currentStreakCount - a.currentStreakCount;
  });

  const toppersA = allToppers.filter(p => p.biasScore > 0).sort((a, b) => a.priority - b.priority || b.currentStreakCount - a.currentStreakCount);
  const toppersB = allToppers.filter(p => p.biasScore < 0).sort((a, b) => a.priority - b.priority || b.currentStreakCount - a.currentStreakCount);

  return {
    windowSize: 4,
    playerJerseyStats,
    toppers: sortedToppers,
    toppersA,
    toppersB
  };
}

/**
 * Audits the Jersey Balance of the currently drafted Team A vs Team B.
 * Identifies active jersey fatigue (Priority 1: >=3 streak, Priority 2: ==2 streak) on each team and suggests 1-to-1 balanced swaps.
 * @param {Array} teamA - Players drafted for Team A
 * @param {Array} teamB - Players drafted for Team B
 * @param {Array} matches - Historical match array
 * @returns {Object} Jersey audit report with fatigue warnings, balance score, and advisory swaps.
 */
export function auditJerseyBalance(teamA = [], teamB = [], matches = []) {
  const jerseyStats = computeJerseyRotationStats(matches);
  const pStats = jerseyStats.playerJerseyStats;

  const getStats = (player) => {
    const key = (player.name || "").trim().toLowerCase();
    return pStats[key] || {
      name: player.name,
      priority: 3,
      priorityLabel: "Priority 3 (Neutral)",
      biasScore: 0,
      urgency: "neutral",
      currentStreakTeam: null,
      currentStreakCount: 0,
      recommendation: "🟢 Neutral (Can play for either)",
      recommendedTeam: "any",
      recentHistory: []
    };
  };

  const fatiguedInA = []; // In Team A, but due for Team B
  const fatiguedInB = []; // In Team B, but due for Team A

  teamA.forEach(p => {
    const s = getStats(p);
    if (s.biasScore > 0 && s.priority < 3) {
      fatiguedInA.push({
        player: p,
        stats: s,
        reason: s.priority === 1 
          ? `Priority 1: Wore Voyagers ${s.currentStreakCount}x in a row`
          : `Priority 2: Wore Voyagers ${s.currentStreakCount}x in a row`
      });
    }
  });

  teamB.forEach(p => {
    const s = getStats(p);
    if (s.biasScore < 0 && s.priority < 3) {
      fatiguedInB.push({
        player: p,
        stats: s,
        reason: s.priority === 1 
          ? `Priority 1: Wore Boots & Beers ${s.currentStreakCount}x in a row`
          : `Priority 2: Wore Boots & Beers ${s.currentStreakCount}x in a row`
      });
    }
  });

  // Calculate overall Jersey Balance Index (0 - 100)
  const totalFatigued = fatiguedInA.length + fatiguedInB.length;
  const highFatigued = fatiguedInA.filter(f => f.stats.urgency === "high").length + 
                       fatiguedInB.filter(f => f.stats.urgency === "high").length;
  
  let jerseyParityIndex = Math.max(0, Math.min(100, Math.round(100 - (highFatigued * 20 + (totalFatigued - highFatigued) * 10))));

  // Generate Suggested Advisory 1-to-1 Swaps
  const suggestedSwaps = [];
  fatiguedInA.forEach(itemA => {
    fatiguedInB.forEach(itemB => {
      const pA = itemA.player;
      const pB = itemB.player;
      const ovrDiff = Math.abs((pA.overall || 75) - (pB.overall || 75));
      const posMatch = pA.position === pB.position;

      // Good candidate swap if skill delta is small (<= 4 points) or same position
      if (ovrDiff <= 5 || posMatch) {
        const swapScore = (Math.abs(itemA.stats.biasScore) + Math.abs(itemB.stats.biasScore)) * 10 - ovrDiff * 3 + (posMatch ? 15 : 0);
        suggestedSwaps.push({
          playerA: pA,
          playerB: pB,
          statsA: itemA.stats,
          statsB: itemB.stats,
          ovrDiff,
          posMatch,
          swapScore,
          rationale: `Swap ${pA.name} (${pA.position}, ${itemA.reason}) ↔ ${pB.name} (${pB.position}, ${itemB.reason})`
        });
      }
    });
  });

  suggestedSwaps.sort((a, b) => b.swapScore - a.swapScore);

  return {
    windowSize: 4,
    fatiguedInA,
    fatiguedInB,
    totalFatigued,
    jerseyParityIndex,
    bestSwap: suggestedSwaps[0] || null,
    suggestedSwaps: suggestedSwaps.slice(0, 3),
    getStats
  };
}

/**
 * Option 3: Computes player form step trajectory (+1 Win, 0 Draw, -1 Loss)
 * across chronological match history.
 *
 * @param {string} playerName
 * @param {Array} matches
 * @returns {Object|null}
 */
export function computePlayerFormTrajectory(playerName, matches = []) {
  if (!playerName) return null;
  const cleanName = playerName.trim().toLowerCase();

  // Chronological sorting (oldest match to newest)
  const chronMatches = [...matches].sort((a, b) => new Date(a.match_date) - new Date(b.match_date));

  const history = [];
  let cumulativeMomentum = 0;
  let wins = 0, draws = 0, losses = 0, totalGoals = 0;
  const jerseyStats = {
    voyagers: { matches: 0, wins: 0, draws: 0, losses: 0, goals: 0 },
    boots:    { matches: 0, wins: 0, draws: 0, losses: 0, goals: 0 }
  };

  chronMatches.forEach(m => {
    const voyTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("voyager"));
    const bootsTeam = (m.teams || []).find(t => t.team?.toLowerCase().includes("boot"));
    if (!voyTeam || !bootsTeam) return;

    const isVoy = (voyTeam.members || []).some(n => n.trim().toLowerCase() === cleanName);
    const isBoots = (bootsTeam.members || []).some(n => n.trim().toLowerCase() === cleanName);
    if (!isVoy && !isBoots) return;

    const myTeamObj = isVoy ? voyTeam : bootsTeam;
    const oppTeamObj = isVoy ? bootsTeam : voyTeam;
    const myScore = Number(myTeamObj.score) || 0;
    const oppScore = Number(oppTeamObj.score) || 0;
    const teamKey = isVoy ? "voyagers" : "boots";

    let outcome = "D";
    let delta = 0;
    if (myScore > oppScore) {
      outcome = "W";
      delta = 1;
      wins++;
      jerseyStats[teamKey].wins++;
    } else if (myScore < oppScore) {
      outcome = "L";
      delta = -1;
      losses++;
      jerseyStats[teamKey].losses++;
    } else {
      outcome = "D";
      delta = 0;
      draws++;
      jerseyStats[teamKey].draws++;
    }

    jerseyStats[teamKey].matches++;
    cumulativeMomentum += delta;

    // Count individual goals scored in this match
    let goals = 0;
    if (Array.isArray(myTeamObj.scorers)) {
      myTeamObj.scorers.forEach(s => {
        const sName = (typeof s === "string" ? s : s.name || "").trim().toLowerCase();
        if (sName === cleanName) {
          goals += (typeof s === "object" && s.goals ? Number(s.goals) : 1);
        }
      });
    }
    totalGoals += goals;
    jerseyStats[teamKey].goals += goals;

    let balanceLabel = "Even";
    if (m.balance && typeof m.balance === "object") {
      const netBalance = ((m.balance.attack || 0) + (m.balance.midfield || 0) + (m.balance.defense || 0)) / 3;
      const playerAdv = isVoy ? -netBalance : netBalance;
      if (playerAdv < -0.5) balanceLabel = "Handicap";
      else if (playerAdv > 0.5) balanceLabel = "Favored";
    }

    history.push({
      date: m.match_date,
      season: m.season,
      team: teamKey,
      teamLabel: isVoy ? "Voyagers" : "Boots & Beers",
      myScore,
      oppScore,
      scoreText: `${myScore} - ${oppScore}`,
      outcome,
      delta,
      cumulativeMomentum,
      goals,
      balance: m.balance || null,
      balanceLabel
    });
  });

  const totalMatches = history.length;
  const winRate = totalMatches > 0 ? Math.round((wins / totalMatches) * 100) : 0;

  // Compute current streak from most recent match backwards
  let streakType = "";
  let streakCount = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    if (!streakType) {
      streakType = history[i].outcome;
      streakCount = 1;
    } else if (history[i].outcome === streakType) {
      streakCount++;
    } else {
      break;
    }
  }

  // Win rates per jersey
  if (jerseyStats.voyagers.matches > 0) {
    jerseyStats.voyagers.winRate = Math.round((jerseyStats.voyagers.wins / jerseyStats.voyagers.matches) * 100);
  } else {
    jerseyStats.voyagers.winRate = 0;
  }

  if (jerseyStats.boots.matches > 0) {
    jerseyStats.boots.winRate = Math.round((jerseyStats.boots.wins / jerseyStats.boots.matches) * 100);
  } else {
    jerseyStats.boots.winRate = 0;
  }

  return {
    name: playerName,
    totalMatches,
    wins,
    draws,
    losses,
    totalGoals,
    winRate,
    currentMomentum: cumulativeMomentum,
    streak: streakType ? `${streakCount}${streakType}` : "-",
    streakType,
    streakCount,
    jerseyStats,
    history
  };
}

/**
 * Generates an SVG string for Option 3: Form Step Mountain (+1 Win / 0 Draw / -1 Loss)
 * @param {Object} trajectory Result of computePlayerFormTrajectory
 * @returns {string} SVG HTML string
 */
export function generateFormMountainSvg(trajectory) {
  if (!trajectory || !trajectory.history || trajectory.history.length === 0) {
    return `
      <div class="h-44 flex flex-col items-center justify-center text-slate-500 text-xs bg-slate-950/60 rounded-xl border border-slate-800/80">
        <span>📉 No historical matches recorded yet for this player.</span>
      </div>
    `;
  }

  const history = trajectory.history;
  const n = history.length;
  
  // Dimensions
  const W = 520;
  const H = 190;
  const padL = 45;
  const padR = 30;
  const padT = 30;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  // Calculate momentum range
  const momentums = [0, ...history.map(h => h.cumulativeMomentum)];
  const minM = Math.min(-1, ...momentums) - 0.5;
  const maxM = Math.max(1, ...momentums) + 0.5;
  const rangeM = maxM - minM;

  const getX = (idx) => padL + (idx / n) * plotW;
  const getY = (val) => padT + plotH - ((val - minM) / rangeM) * plotH;
  const yZero = getY(0);

  // Points starting at origin (Match 0 at momentum 0)
  const pts = [{ x: getX(0), y: yZero, momentum: 0, isOrigin: true }];
  history.forEach((h, i) => {
    pts.push({
      x: getX(i + 1),
      y: getY(h.cumulativeMomentum),
      momentum: h.cumulativeMomentum,
      data: h,
      matchIdx: i + 1
    });
  });

  // Build SVG Path (step/mountain line)
  let linePath = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    linePath += ` L ${pts[i].x} ${pts[i].y}`;
  }

  // Build Area Path under line to yZero
  const areaPath = `${linePath} L ${pts[pts.length - 1].x} ${yZero} L ${pts[0].x} ${yZero} Z`;

  // Colors based on latest momentum
  const isPositive = trajectory.currentMomentum > 0;
  const isNegative = trajectory.currentMomentum < 0;
  const strokeColor = isPositive ? "#10b981" : isNegative ? "#f43f5e" : "#38bdf8";

  // Build Marker Nodes
  const nodesSvg = pts.slice(1).map((pt) => {
    const h = pt.data;
    const nodeColor = h.outcome === "W" ? "#10b981" : h.outcome === "D" ? "#f59e0b" : "#ef4444";
    const badgeText = h.cumulativeMomentum > 0 ? `+${h.cumulativeMomentum}` : `${h.cumulativeMomentum}`;
    const textYOffset = h.cumulativeMomentum >= 0 ? -12 : 16;
    const cleanDate = h.date ? h.date.slice(5) : `M${pt.matchIdx}`;

    return `
      <g class="transition-transform group cursor-pointer">
        <!-- Vertical connector to baseline -->
        <line x1="${pt.x}" y1="${yZero}" x2="${pt.x}" y2="${pt.y}" stroke="${nodeColor}" stroke-width="1" stroke-dasharray="2,2" opacity="0.4"/>
        
        <!-- Interactive node circle -->
        <circle cx="${pt.x}" cy="${pt.y}" r="6" fill="#0f172a" stroke="${nodeColor}" stroke-width="2.5" class="hover:r-8 transition-all"/>
        <circle cx="${pt.x}" cy="${pt.y}" r="2.5" fill="${nodeColor}"/>
        
        <!-- Momentum Badge Text above/below node -->
        <text x="${pt.x}" y="${pt.y + textYOffset}" fill="${nodeColor}" font-size="10" font-weight="900" font-family="monospace" text-anchor="middle">
          ${badgeText}
        </text>

        <!-- X-Axis Match Label & Result -->
        <text x="${pt.x}" y="${H - 20}" fill="#94a3b8" font-size="9" font-weight="bold" font-family="monospace" text-anchor="middle">
          ${cleanDate}
        </text>
        <text x="${pt.x}" y="${H - 8}" fill="${nodeColor}" font-size="9" font-weight="black" font-family="monospace" text-anchor="middle">
          ${h.outcome} (${h.myScore}-${h.oppScore})
        </text>
      </g>
    `;
  }).join("");

  return `
    <svg viewBox="0 0 ${W} ${H}" class="w-full h-auto overflow-visible select-none">
      <defs>
        <linearGradient id="formAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${strokeColor}" stop-opacity="0.35"/>
          <stop offset="100%" stop-color="${strokeColor}" stop-opacity="0.0"/>
        </linearGradient>
      </defs>

      <!-- Background Grid & Zero Baseline -->
      <line x1="${padL}" y1="${yZero}" x2="${W - padR}" y2="${yZero}" stroke="#475569" stroke-width="1.5" stroke-dasharray="4,4" opacity="0.6"/>
      <text x="${padL - 6}" y="${yZero + 3}" fill="#64748b" font-size="9" font-weight="bold" font-family="monospace" text-anchor="end">0 (Base)</text>

      <!-- Area fill under mountain -->
      <path d="${areaPath}" fill="url(#formAreaGrad)"/>

      <!-- Mountain Step Line -->
      <path d="${linePath}" fill="none" stroke="${strokeColor}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>

      <!-- Starting Origin Dot -->
      <circle cx="${pts[0].x}" cy="${pts[0].y}" r="3.5" fill="#64748b"/>

      <!-- Match Points & Labels -->
      ${nodesSvg}
    </svg>
  `;
}

/**
 * Generates a compact mini sparkline SVG for Roster Cards (Option 3 Step Mountain)
 * @param {Object} trajectory
 * @returns {string} SVG HTML string
 */
export function generateMiniSparklineSvg(trajectory) {
  if (!trajectory || !trajectory.history || trajectory.history.length === 0) {
    return `<span class="text-[10px] text-slate-500 font-mono">No History</span>`;
  }

  const history = trajectory.history;
  const n = history.length;
  const W = 54;
  const H = 18;
  const pad = 3;

  const momentums = [0, ...history.map(h => h.cumulativeMomentum)];
  const minM = Math.min(-1, ...momentums);
  const maxM = Math.max(1, ...momentums);
  const rangeM = maxM - minM || 1;

  const getX = (i) => pad + (i / n) * (W - pad * 2);
  const getY = (val) => pad + (H - pad * 2) - ((val - minM) / rangeM) * (H - pad * 2);
  const yZero = getY(0);

  let d = `M ${getX(0)} ${yZero}`;
  history.forEach((h, i) => {
    d += ` L ${getX(i + 1)} ${getY(h.cumulativeMomentum)}`;
  });

  const isPositive = trajectory.currentMomentum > 0;
  const isNegative = trajectory.currentMomentum < 0;
  const strokeColor = isPositive ? "#10b981" : isNegative ? "#f43f5e" : "#38bdf8";

  return `
    <svg width="${W}" height="${H}" class="overflow-visible inline-block align-middle">
      <line x1="${pad}" y1="${yZero}" x2="${W - pad}" y2="${yZero}" stroke="#475569" stroke-width="1" stroke-dasharray="2,2" opacity="0.4"/>
      <path d="${d}" fill="none" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${getX(n)}" cy="${getY(trajectory.currentMomentum)}" r="2.5" fill="${strokeColor}"/>
    </svg>
  `;
}

/**
 * Backtests and validates the Team Balancer model against historical league matches.
 * Computes model alignment accuracy, sector correlations with goal differentials,
 * and generates empirical auto-calibrated weights.
 * 
 * @param {Array} matches - Completed league matches
 * @param {Array} allPlayers - Full squad player list with attributes
 * @param {Object} currentSectorWeights - Active sector weights configuration
 * @returns {Object} { matchCount, alignmentRate, meanError, sectorCorrelations, matchEvaluations, insights, recommendedWeights }
 */
export function validateBalancerModel(matches = [], allPlayers = [], currentSectorWeights = null) {
  const sw = currentSectorWeights || DEFAULT_SECTOR_WEIGHTS;
  if (!Array.isArray(matches) || matches.length === 0 || !Array.isArray(allPlayers) || allPlayers.length === 0) {
    return {
      matchCount: 0,
      alignmentRate: 0,
      meanError: 0,
      sectorCorrelations: { attack: 0, midfield: 0, defense: 0 },
      matchEvaluations: [],
      insights: ["Insufficient match history or player data to validate model."],
      recommendedWeights: cloneSectorWeights(sw)
    };
  }

  const resolvePlayer = (name) => {
    if (!name) return null;
    const clean = name.toLowerCase().trim();
    return allPlayers.find(p => p.name?.toLowerCase().trim() === clean || p.id?.toLowerCase() === clean || p.name?.toLowerCase().split(" ")[0] === clean);
  };

  const matchEvaluations = [];
  const attDeltas = [];
  const midDeltas = [];
  const defDeltas = [];
  const actualScoreDeltas = [];

  let correctOutcomes = 0;
  let totalError = 0;
  let balanceFeedbackMatches = 0;
  let feedbackAlignedCount = 0;
  let feedbackTotalError = 0;

  matches.forEach(m => {
    if (!Array.isArray(m.teams) || m.teams.length < 2) return;
    const teamA = m.teams[0];
    const teamB = m.teams[1];
    if (teamA.score === undefined || teamB.score === undefined) return;

    const teamAPlayers = (teamA.members || []).map(resolvePlayer).filter(Boolean);
    const teamBPlayers = (teamB.members || []).map(resolvePlayer).filter(Boolean);

    if (teamAPlayers.length < 2 || teamBPlayers.length < 2) return;

    const statsA = calculateTeamStats(teamAPlayers, {}, sw, false, "rotating");
    const statsB = calculateTeamStats(teamBPlayers, {}, sw, false, "rotating");

    // Deltas: Positive favors Team B, Negative favors Team A
    const attDiff = Math.round((statsB.attack - statsA.attack) * 10) / 10;
    const midDiff = Math.round((statsB.midfield - statsA.midfield) * 10) / 10;
    const defDiff = Math.round((statsB.defense - statsA.defense) * 10) / 10;
    const netPredDiff = Math.round(((attDiff + midDiff + defDiff) / 3) * 10) / 10;

    const scoreA = Number(teamA.score) || 0;
    const scoreB = Number(teamB.score) || 0;
    const actualScoreDiff = scoreB - scoreA;

    attDeltas.push(attDiff);
    midDeltas.push(midDiff);
    defDeltas.push(defDiff);
    actualScoreDeltas.push(actualScoreDiff);

    const actualWinner = actualScoreDiff > 0 ? "teamB" : actualScoreDiff < 0 ? "teamA" : "draw";
    let predWinner = "draw";
    if (netPredDiff >= 0.5) predWinner = "teamB";
    else if (netPredDiff <= -0.5) predWinner = "teamA";

    const isAligned = (predWinner === actualWinner) || (predWinner !== "draw" && actualWinner !== "draw" && Math.sign(netPredDiff) === Math.sign(actualScoreDiff));
    if (isAligned) correctOutcomes++;

    totalError += Math.abs(netPredDiff - actualScoreDiff);

    let recordedBalance = null;
    if (m.balance && typeof m.balance === "object") {
      const rAtt = Number(m.balance.attack) || 0;
      const rMid = Number(m.balance.midfield) || 0;
      const rDef = Number(m.balance.defense) || 0;
      const rNet = Math.round(((rAtt + rMid + rDef) / 3) * 10) / 10;
      recordedBalance = { attack: rAtt, midfield: rMid, defense: rDef, net: rNet };

      balanceFeedbackMatches++;
      feedbackTotalError += Math.abs(netPredDiff - rNet);
      const feedbackWinner = rNet >= 0.5 ? "teamB" : rNet <= -0.5 ? "teamA" : "draw";
      if (predWinner === feedbackWinner || (predWinner !== "draw" && feedbackWinner !== "draw" && Math.sign(netPredDiff) === Math.sign(rNet))) {
        feedbackAlignedCount++;
      }
    }

    matchEvaluations.push({
      matchDate: m.match_date || "Unknown",
      teamAName: teamA.team || "Voyagers",
      teamBName: teamB.team || "Boots & Beers",
      scoreA,
      scoreB,
      actualScoreDiff,
      predictedBalance: {
        attack: attDiff,
        midfield: midDiff,
        defense: defDiff,
        net: netPredDiff
      },
      recordedBalance,
      predWinner,
      actualWinner,
      isAligned
    });
  });

  const n = matchEvaluations.length;
  if (n === 0) {
    return {
      matchCount: 0,
      alignmentRate: 0,
      meanError: 0,
      sectorCorrelations: { attack: 0, midfield: 0, defense: 0 },
      matchEvaluations: [],
      insights: ["No completed matches with verifiable rosters."],
      recommendedWeights: cloneSectorWeights(sw)
    };
  }

  const alignmentRate = Math.round((correctOutcomes / n) * 100);
  const meanError = Math.round((totalError / n) * 10) / 10;
  const feedbackAlignmentRate = balanceFeedbackMatches > 0 ? Math.round((feedbackAlignedCount / balanceFeedbackMatches) * 100) : 0;
  const feedbackMeanError = balanceFeedbackMatches > 0 ? Math.round((feedbackTotalError / balanceFeedbackMatches) * 10) / 10 : 0;

  // Pearson Correlation Helper
  const calcCorrelation = (xArr, yArr) => {
    if (xArr.length !== yArr.length || xArr.length < 2) return 0;
    const meanX = xArr.reduce((a, b) => a + b, 0) / xArr.length;
    const meanY = yArr.reduce((a, b) => a + b, 0) / yArr.length;
    let num = 0, denX = 0, denY = 0;
    for (let i = 0; i < xArr.length; i++) {
      const dx = xArr[i] - meanX;
      const dy = yArr[i] - meanY;
      num += dx * dy;
      denX += dx * dx;
      denY += dy * dy;
    }
    const den = Math.sqrt(denX * denY);
    return den > 0 ? Math.round((num / den) * 100) / 100 : 0;
  };

  const attCorr = calcCorrelation(attDeltas, actualScoreDeltas);
  const midCorr = calcCorrelation(midDeltas, actualScoreDeltas);
  const defCorr = calcCorrelation(defDeltas, actualScoreDeltas);

  // Generate Insights based on statistical findings
  const insights = [];
  insights.push(`Analyzed ${n} completed derby matches: Balancer predicted match direction with ${alignmentRate}% alignment rate.`);
  if (balanceFeedbackMatches > 0) {
    insights.push(`Compared against recorded team balance feedback across ${balanceFeedbackMatches} matches: ${feedbackAlignmentRate}% directional agreement (MAE: ${feedbackMeanError}).`);
  }
  
  if (midCorr >= 0.4) {
    insights.push(`Midfield advantage shows strong correlation (${midCorr > 0 ? '+' : ''}${midCorr}) with winning margin. Keeping Midfield PAC and PAS weighted prevents fast playmaker clusters.`);
  } else if (attCorr >= 0.4) {
    insights.push(`Attack finishing power was the primary decider (${attCorr > 0 ? '+' : ''}${attCorr} correlation) in historical match scorelines.`);
  } else {
    insights.push(`Defensive discipline and goalkeeper floor anchor tight margins across high-scoring matches (${defCorr > 0 ? '+' : ''}${defCorr} correlation).`);
  }

  // Loop 2 + PHY: Walk-Forward Empirical Sector Weight Optimizer
  // Trains ONLY on chronological earlier matches (65%), validates blind on unseen recent matches (35%).
  const chronResolved = [...matches]
    .sort((a, b) => new Date(a.match_date || 0) - new Date(b.match_date || 0))
    .map(m => {
      if (!Array.isArray(m.teams) || m.teams.length < 2) return null;
      const tA = m.teams[0];
      const tB = m.teams[1];
      if (tA.score === undefined || tB.score === undefined) return null;
      const pA = (tA.members || []).map(resolvePlayer).filter(Boolean);
      const pB = (tB.members || []).map(resolvePlayer).filter(Boolean);
      if (pA.length < 2 || pB.length < 2) return null;
      return { pA, pB, actualScoreDiff: (Number(tB.score) || 0) - (Number(tA.score) || 0) };
    })
    .filter(Boolean);

  const evalWeightSlice = (slice, candidateSw, sectorKey = null) => {
    if (!slice.length) return { alignmentRate: 0, rawAlignmentRate: 0, meanError: 0, rawMeanError: 0, aligned: 0, total: 0 };
    let aligned = 0;
    let errSum = 0;
    slice.forEach(item => {
      const sA = calculateTeamStats(item.pA, {}, candidateSw, false, "rotating");
      const sB = calculateTeamStats(item.pB, {}, candidateSw, false, "rotating");
      let pred;
      if (sectorKey === "attack") pred = Math.round((sB.attack - sA.attack) * 10) / 10;
      else if (sectorKey === "midfield") pred = Math.round((sB.midfield - sA.midfield) * 10) / 10;
      else if (sectorKey === "defense") pred = Math.round((sB.defense - sA.defense) * 10) / 10;
      else {
        const aD = Math.round((sB.attack - sA.attack) * 10) / 10;
        const mD = Math.round((sB.midfield - sA.midfield) * 10) / 10;
        const dD = Math.round((sB.defense - sA.defense) * 10) / 10;
        pred = Math.round(((aD + mD + dD) / 3) * 10) / 10;
      }
      errSum += Math.abs(pred - item.actualScoreDiff);
      const actualW = item.actualScoreDiff > 0 ? "B" : item.actualScoreDiff < 0 ? "A" : "D";
      const predW = pred >= 0.5 ? "B" : pred <= -0.5 ? "A" : "D";
      if (predW === actualW || (predW !== "D" && actualW !== "D" && Math.sign(pred) === Math.sign(item.actualScoreDiff))) {
        aligned++;
      }
    });
    const rawRate = (aligned / slice.length) * 100;
    const rawMae = errSum / slice.length;
    return {
      alignmentRate: Math.round(rawRate),
      rawAlignmentRate: rawRate,
      meanError: Math.round(rawMae * 100) / 100,
      rawMeanError: rawMae,
      aligned,
      total: slice.length
    };
  };

  let rec = cloneSectorWeights(sw);
  let optimizationSummary = null;

  if (chronResolved.length >= 6) {
    const trainCount = Math.max(4, Math.floor(chronResolved.length * 0.65));
    const trainSlice = chronResolved.slice(0, trainCount);
    const testSlice = chronResolved.slice(trainCount);

    const scoreObj = (wSet, sectorKey = null) => {
      const r = evalWeightSlice(trainSlice, wSet, sectorKey);
      return r.rawAlignmentRate - r.rawMeanError * 12.0;
    };

    const searchGrid = [
      {
        sector: "attack",
        keys: ["sho", "dri", "pac", "phy"],
        tuples: [
          [0.6, 0.2, 0.2, 0.0], [0.5, 0.2, 0.2, 0.1], [0.5, 0.1, 0.2, 0.2],
          [0.5, 0.1, 0.3, 0.1], [0.4, 0.1, 0.3, 0.2], [0.6, 0.1, 0.2, 0.1]
        ]
      },
      {
        sector: "midfield",
        keys: ["pas", "dri", "pac", "phy"],
        tuples: [
          [0.3, 0.3, 0.4, 0.0], [0.2, 0.2, 0.3, 0.3], [0.2, 0.1, 0.4, 0.3],
          [0.3, 0.1, 0.3, 0.3], [0.2, 0.2, 0.4, 0.2], [0.1, 0.2, 0.4, 0.3]
        ]
      },
      {
        sector: "defense",
        keys: ["def", "pac", "pas", "phy"],
        tuples: [
          [0.6, 0.4, 0.0, 0.0], [0.5, 0.3, 0.0, 0.2], [0.4, 0.3, 0.0, 0.3],
          [0.5, 0.2, 0.0, 0.3], [0.4, 0.2, 0.0, 0.4], [0.6, 0.2, 0.0, 0.2]
        ]
      }
    ];

    // Step 1: Optimize each sector independently on trainSlice to escape joint local plateaus
    let bestSw = cloneSectorWeights(sw);
    searchGrid.forEach(({ sector, keys, tuples }) => {
      let bestSecObj = scoreObj(bestSw, sector);
      let bestVals = null;
      tuples.forEach(vals => {
        const trial = cloneSectorWeights(bestSw);
        keys.forEach((k, idx) => { trial[sector].attributes[k] = vals[idx]; });
        const obj = scoreObj(trial, sector);
        if (obj > bestSecObj + 0.05) {
          bestSecObj = obj;
          bestVals = vals;
        }
      });
      if (bestVals) {
        keys.forEach((k, idx) => { bestSw[sector].attributes[k] = bestVals[idx]; });
      }
    });

    // Optimize gkBlend on Defense sector independently
    let bestDefGkObj = scoreObj(bestSw, "defense");
    [0.15, 0.20, 0.25, 0.35].forEach(gkb => {
      const trial = cloneSectorWeights(bestSw);
      trial.defense.gkBlend = gkb;
      const obj = scoreObj(trial, "defense");
      if (obj > bestDefGkObj + 0.05) {
        bestDefGkObj = obj;
        bestSw.defense.gkBlend = gkb;
      }
    });

    // Step 2: 1 joint coordinate refinement pass on combined netPred
    let bestObj = scoreObj(bestSw, null);
    searchGrid.forEach(({ sector, keys, tuples }) => {
      tuples.forEach(vals => {
        const trial = cloneSectorWeights(bestSw);
        keys.forEach((k, idx) => { trial[sector].attributes[k] = vals[idx]; });
        const obj = scoreObj(trial, null);
        if (obj > bestObj + 0.05) {
          bestObj = obj;
          bestSw = trial;
        }
      });
    });
    [0.15, 0.20, 0.25, 0.35].forEach(gkb => {
      const trial = cloneSectorWeights(bestSw);
      trial.defense.gkBlend = gkb;
      const obj = scoreObj(trial, null);
      if (obj > bestObj + 0.05) {
        bestObj = obj;
        bestSw = trial;
      }
    });

    // Ensure physical penalty is active if PHY weights were learned > 0
    const usesPhy = (bestSw.attack.attributes.phy || 0) > 0 || (bestSw.midfield.attributes.phy || 0) > 0 || (bestSw.defense.attributes.phy || 0) > 0;
    if (usesPhy && bestSw.physical && (bestSw.physical.penaltyMult || 0) === 0) {
      bestSw.physical.penaltyMult = 5.0;
    }

    const beforeAll = evalWeightSlice(chronResolved, sw);
    const afterAll = evalWeightSlice(chronResolved, bestSw);
    const beforeOos = evalWeightSlice(testSlice, sw);
    const afterOos = evalWeightSlice(testSlice, bestSw);

    const oosImproved =
      afterOos.alignmentRate > beforeOos.alignmentRate ||
      (afterOos.alignmentRate === beforeOos.alignmentRate && afterOos.meanError < beforeOos.meanError);

    if (oosImproved) {
      rec = bestSw;
      insights.push(
        `Walk-forward Loop 2 optimizer (trained on first ${trainCount}M, tested blind on last ${testSlice.length}M) lifted unseen match accuracy from ${beforeOos.alignmentRate}% → ${afterOos.alignmentRate}% (MAE ${beforeOos.meanError} → ${afterOos.meanError}).`
      );
    } else {
      insights.push(
        `Walk-forward check across last ${testSlice.length} unseen matches confirmed current weights (${beforeOos.alignmentRate}%, MAE ${beforeOos.meanError}) are already near-optimal.`
      );
    }

    optimizationSummary = {
      trainCount,
      testCount: testSlice.length,
      beforeAll,
      afterAll: oosImproved ? afterAll : beforeAll,
      beforeOos,
      afterOos: oosImproved ? afterOos : beforeOos,
      improved: oosImproved
    };
  }

  return {
    matchCount: n,
    alignmentRate,
    meanError,
    balanceFeedbackMatches,
    feedbackAlignmentRate,
    feedbackMeanError,
    sectorCorrelations: {
      attack: attCorr,
      midfield: midCorr,
      defense: defCorr
    },
    matchEvaluations,
    insights,
    recommendedWeights: rec,
    optimizationSummary
  };
}

/**
 * Computes position-aware Empirical-Bayes player rankings using W-D-L (adjusted for pre-match balance feedback),
 * individual goals scored (G/M), team goals for (GF/M), team goals against (GA/M), and games played.
 *
 * @param {Array} players - Player database array
 * @param {Array} matches - Historical league matches
 * @param {Object} [options] - { windowMatches: number|null, minMatches: number, priorWeight: number }
 * @returns {Object} { rankings, topAttackers, topMidfielders, topDefenders, leagueAvgGF, leagueAvgGA, analyzedMatchCount }
 */
export function computePositionPlayerRankings(players = [], matches = [], options = {}) {
  const { windowMatches = null, minMatches = null, priorWeight = 3.0 } = options;

  const sortedMatches = [...(matches || [])].sort(
    (a, b) => new Date(b.match_date || 0) - new Date(a.match_date || 0)
  );
  const activeMatches = windowMatches && windowMatches > 0
    ? sortedMatches.slice(0, windowMatches)
    : sortedMatches;
  const qualificationThreshold = minMatches !== null && minMatches !== undefined
    ? Number(minMatches)
    : (activeMatches.length > 0 ? Math.ceil(activeMatches.length / 2) : 1);

  const statsMap = {};
  let totalTeamGoals = 0;
  let totalTeamApps = 0;

  activeMatches.forEach(m => {
    const teams = m.teams || [];
    if (teams.length < 2) return;
    const t0 = teams[0];
    const t1 = teams[1];
    const s0 = Number(t0.score);
    const s1 = Number(t1.score);
    if (Number.isNaN(s0) || Number.isNaN(s1)) return;

    const bal = m.balance && typeof m.balance === "object" ? m.balance : null;
    const netBal = bal
      ? ((Number(bal.attack) || 0) + (Number(bal.midfield) || 0) + (Number(bal.defense) || 0)) / 3.0
      : 0;

    totalTeamGoals += s0 + s1;
    totalTeamApps += 2;

    const pairs = [
      { team: t0, myScore: s0, oppScore: s1, adv: -netBal },
      { team: t1, myScore: s1, oppScore: s0, adv: netBal }
    ];

    pairs.forEach(({ team, myScore, oppScore, adv }) => {
      let pts = 0;
      if (myScore > oppScore) {
        pts = 1.0 + (bal ? (adv < -0.5 ? 0.15 : adv > 0.5 ? -0.05 : 0) : 0);
      } else if (myScore === oppScore) {
        pts = 0.5 + (bal && adv < -0.5 ? 0.05 : 0);
      } else {
        pts = bal && adv > 0.5 ? -0.05 : 0;
      }
      pts = Math.max(0, Math.min(1.15, pts));

      const scorerGoals = {};
      (team.scorers || []).forEach(sc => {
        if (typeof sc === "object" && sc.is_own_goal) return;
        const scName = (typeof sc === "string" ? sc : sc.name || "").trim().toLowerCase();
        if (!scName) return;
        const gCount = typeof sc === "object" && sc.goals ? Number(sc.goals) : 1;
        scorerGoals[scName] = (scorerGoals[scName] || 0) + gCount;
      });

      (team.members || []).forEach(member => {
        const key = String(member || "").trim().toLowerCase();
        if (!key) return;
        if (!statsMap[key]) {
          statsMap[key] = {
            matches: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            weightedPts: 0,
            goals: 0,
            goalsFor: 0,
            goalsAgainst: 0,
            adverseMatches: 0,
            adverseWins: 0
          };
        }
        const st = statsMap[key];
        st.matches++;
        if (myScore > oppScore) st.wins++;
        else if (myScore === oppScore) st.draws++;
        else st.losses++;
        st.weightedPts += pts;
        st.goals += scorerGoals[key] || 0;
        st.goalsFor += myScore;
        st.goalsAgainst += oppScore;
        if (bal && adv < -0.5) {
          st.adverseMatches++;
          if (myScore > oppScore) st.adverseWins++;
        }
      });
    });
  });

  const leagueAvgGoals = totalTeamApps > 0 ? totalTeamGoals / totalTeamApps : 5.0;
  const leagueAvgGF = Math.round(leagueAvgGoals * 100) / 100;
  const leagueAvgGA = leagueAvgGF;

  const POS_WEIGHTS = {
    FWD: { win: 0.30, indGoals: 0.45, teamGf: 0.15, teamGa: 0.10 },
    MID: { win: 0.40, indGoals: 0.20, teamGf: 0.20, teamGa: 0.20 },
    DEF: { win: 0.35, indGoals: 0.05, teamGf: 0.10, teamGa: 0.50 },
    GK:  { win: 0.30, indGoals: 0.00, teamGf: 0.05, teamGa: 0.65 }
  };

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const baseline = 65.0;

  const allRanked = (players || []).map(p => {
    const key = (p.name || "").trim().toLowerCase();
    const st = statsMap[key] || {
      matches: 0, wins: 0, draws: 0, losses: 0,
      weightedPts: 0, goals: 0, goalsFor: 0, goalsAgainst: 0,
      adverseMatches: 0, adverseWins: 0
    };
    const m = st.matches;
    const pos = p.position || "MID";
    const weights = POS_WEIGHTS[pos] || POS_WEIGHTS.MID;

    if (m === 0) {
      return {
        id: p.id,
        name: p.name,
        position: pos,
        secondaryPosition: p.secondaryPosition || pos,
        ovr: p.ovr || 70,
        matches: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        winRate: 0,
        goals: 0,
        goalsPerMatch: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        gfPerMatch: 0,
        gaPerMatch: 0,
        goalDiff: 0,
        gdPerMatch: 0,
        adverseMatches: 0,
        adverseWins: 0,
        rankScore: null,
        rankDeltaVsOvr: null
      };
    }

    const winRate = Math.round((st.wins / m) * 100);
    const winScore = (st.weightedPts / m) * 100.0;
    const goalsPerMatch = Number((st.goals / m).toFixed(2));
    const gfPerMatch = Number((st.goalsFor / m).toFixed(2));
    const gaPerMatch = Number((st.goalsAgainst / m).toFixed(2));
    const goalDiff = st.goalsFor - st.goalsAgainst;
    const gdPerMatch = Number((goalDiff / m).toFixed(2));

    const indGoalScore = clamp(40.0 + goalsPerMatch * 45.0, 30.0, 100.0);
    const teamGfScore = clamp(65.0 + (gfPerMatch - leagueAvgGF) * 10.0, 30.0, 100.0);
    const teamGaScore = clamp(65.0 + (leagueAvgGA - gaPerMatch) * 10.0, 30.0, 100.0);

    const rawScore =
      weights.win * winScore +
      weights.indGoals * indGoalScore +
      weights.teamGf * teamGfScore +
      weights.teamGa * teamGaScore;

    const rankScore = Number(((rawScore * m + baseline * priorWeight) / (m + priorWeight)).toFixed(1));
    const rankDeltaVsOvr = Number((rankScore - (p.ovr || 70)).toFixed(1));

    return {
      id: p.id,
      name: p.name,
      position: pos,
      secondaryPosition: p.secondaryPosition || pos,
      ovr: p.ovr || 70,
      matches: m,
      wins: st.wins,
      draws: st.draws,
      losses: st.losses,
      winRate,
      goals: st.goals,
      goalsPerMatch,
      goalsFor: st.goalsFor,
      goalsAgainst: st.goalsAgainst,
      gfPerMatch,
      gaPerMatch,
      goalDiff,
      gdPerMatch,
      adverseMatches: st.adverseMatches,
      adverseWins: st.adverseWins,
      rankScore,
      rankDeltaVsOvr
    };
  });

  const sortByPerformance = (a, b) => {
    const aHasGames = a.rankScore !== null;
    const bHasGames = b.rankScore !== null;
    if (aHasGames !== bHasGames) return aHasGames ? -1 : 1;
    if (aHasGames && b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.gdPerMatch !== a.gdPerMatch) return b.gdPerMatch - a.gdPerMatch;
    return (b.ovr || 0) - (a.ovr || 0);
  };

  const withQualification = allRanked.map(r => ({
    ...r,
    isQualified: r.rankScore !== null && r.matches >= qualificationThreshold
  }));

  const qualifiedRankings = withQualification.filter(r => r.isQualified).sort(sortByPerformance);
  const limitedRankings = withQualification.filter(r => !r.isQualified).sort(sortByPerformance);
  const rankings = [...qualifiedRankings, ...limitedRankings];

  return {
    rankings,
    qualifiedRankings,
    limitedRankings,
    qualificationThreshold,
    topAttackers: qualifiedRankings.filter(r => r.position === "FWD").slice(0, 3),
    topMidfielders: qualifiedRankings.filter(r => r.position === "MID").slice(0, 3),
    topDefenders: qualifiedRankings.filter(r => r.position === "DEF").slice(0, 3),
    leagueAvgGF,
    leagueAvgGA,
    analyzedMatchCount: activeMatches.length
  };
}

/**
 * Builds a grounded, active-squad-only dossier for Pure AI Squad Selection.
 * Includes full player DB details, fitness/form/GK roles, pre-computed effective ATT/MID/DEF scores,
 * performance rankings, and active-squad-filtered synergies (Golden Duos, Cursed Pairings, 1v1 Rivalries)
 * plus recent match outcomes and team balance feedback.
 */
export function buildActiveSquadAiDossier(selectedPlayers = [], matches = [], matchdaySettings = {}, sectorWeights = null, options = {}) {
  const sw = sectorWeights || DEFAULT_SECTOR_WEIGHTS;
  const activeNamesLower = new Set(selectedPlayers.map(p => (p.name || "").trim().toLowerCase()));

  const rankResult = computePositionPlayerRankings(selectedPlayers, matches);
  const rankByName = {};
  (rankResult.rankings || []).forEach(r => {
    rankByName[(r.name || "").trim().toLowerCase()] = r;
  });

  const playerProfiles = selectedPlayers.map(p => {
    const setting = (matchdaySettings && matchdaySettings[p.id]) || {};
    const fitness = setting.fitness !== undefined ? setting.fitness : (p.fitness ?? 100);
    const form = setting.form || p.form || "neutral";
    const gkRole = setting.gkRole || (setting.canRotateGk === false ? "outfield_only" : "willing");
    const eff = getEffectivePlayerStats(p, { fitness, form });
    const a = eff.effectiveAttributes || p.attributes || {};
    const effAtt = getPlayerMetricScore(p, { fitness, form }, "attack", sw, false);
    const effMid = getPlayerMetricScore(p, { fitness, form }, "midfield", sw, false);
    const effDef = getPlayerMetricScore(p, { fitness, form }, "defense", sw, false);
    const hist = rankByName[(p.name || "").trim().toLowerCase()] || null;

    return {
      id: p.id,
      name: p.name,
      position: p.position || "MID",
      secondaryPosition: p.secondaryPosition || p.position || "MID",
      preferredFoot: p.preferredFoot || "Right",
      notes: (p.notes || "").trim(),
      chemistryPartners: (p.chemistryPartners || []).filter(n => activeNamesLower.has(String(n).trim().toLowerCase())),
      fitness,
      form,
      gkRole,
      ovr: p.ovr || 70,
      effectiveOvr: eff.effectiveOvr,
      effectiveAttributes: a,
      sectorScores: { attack: effAtt, midfield: effMid, defense: effDef },
      history: hist && hist.matches > 0 ? {
        matches: hist.matches,
        wins: hist.wins,
        draws: hist.draws,
        losses: hist.losses,
        winRate: hist.winRate,
        goals: hist.goals,
        gdPerMatch: hist.gdPerMatch,
        rankScore: hist.rankScore,
        adverseWins: hist.adverseWins,
        adverseMatches: hist.adverseMatches
      } : null
    };
  });

  // Filter historical synergies strictly to pairs where BOTH players are in today's active squad
  const chemKrypto = computeChemistryAndKryptoniteStats(matches, 2);
  const activeGoldenDuos = (chemKrypto.goldenDuos || [])
    .filter(d => activeNamesLower.has(d.p1.toLowerCase()) && activeNamesLower.has(d.p2.toLowerCase()))
    .slice(0, 5);
  const activeCursedDuos = (chemKrypto.cursedDuos || [])
    .filter(d => activeNamesLower.has(d.p1.toLowerCase()) && activeNamesLower.has(d.p2.toLowerCase()))
    .slice(0, 4);
  const activeRivalries = (chemKrypto.kryptoniteRivalries || [])
    .filter(k => activeNamesLower.has(k.dominant.toLowerCase()) && activeNamesLower.has(k.victim.toLowerCase()))
    .slice(0, 4);

  const h2h = computeHeadToHeadSummary(matches);
  const recentMatches = (h2h.matchHistory || []).slice(0, 5);
  const giantKillers = computeGiantKillersAndClosers(matches);
  const upsetSummary = giantKillers.leagueUpsetSummary || {};

  // Compact 1-line-per-player format (~45% fewer tokens for fast LLM response)
  const playerLines = playerProfiles.map(p => {
    const a = p.effectiveAttributes;
    const secStr = p.secondaryPosition && p.secondaryPosition !== p.position ? `/${p.secondaryPosition}` : "";
    const gkTag = p.gkRole === "gk_only" ? "GK_ONLY" : p.gkRole === "outfield_only" ? "OUTFIELD_ONLY" : "WILLING_GK";
    const chemStr = p.chemistryPartners.length > 0 ? ` Chem:[${p.chemistryPartners.join(",")}]` : "";
    const histStr = p.history
      ? ` ${p.history.matches}M(${p.history.wins}W-${p.history.losses}L,${p.history.goals}G,GD${p.history.gdPerMatch >= 0 ? "+" : ""}${p.history.gdPerMatch},Rk:${p.history.rankScore})`
      : "";
    const notesStr = p.notes ? ` Note:"${p.notes.slice(0, 60)}"` : "";
    return `- ${p.name} [${p.position}${secStr},${p.preferredFoot[0]},${gkTag},Fit:${p.fitness}%,${p.form},OVR:${p.ovr}->${p.effectiveOvr}] ATT:${p.sectorScores.attack} MID:${p.sectorScores.midfield} DEF:${p.sectorScores.defense} GK:${a.gk || 20} PAC:${a.pac || 70} SHO:${a.sho || 70}${chemStr}${histStr}${notesStr}`;
  }).join("\n");

  let insightsSection = "\n=== ACTIVE-SQUAD HISTORICAL INSIGHTS (FILTERED TO TODAY'S PLAYERS) ===\n";
  insightsSection += activeGoldenDuos.length > 0
    ? `• Positive Chemistry (Golden Duos — balance across both sides, avoid stacking all on one team): ${activeGoldenDuos.map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.draws}D-${d.losses}L, ${d.winRate}%, GD ${d.goalDiff >= 0 ? "+" : ""}${d.goalDiff})`).join("; ")}\n`
    : "• Positive Chemistry (Golden Duos): None with >=2 matches together.\n";
  insightsSection += activeCursedDuos.length > 0
    ? `• Negative Chemistry (Cursed Pairings — prefer splitting apart): ${activeCursedDuos.map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.draws}D-${d.losses}L, ${d.winRate}%, GD ${d.goalDiff})`).join("; ")}\n`
    : "• Negative Chemistry (Cursed Pairings): None flagged.\n";
  if (activeRivalries.length > 0) {
    insightsSection += `• Lopsided 1v1 Clashes: ${activeRivalries.map(k => `${k.dominant} vs ${k.victim} (${k.domWins}W-${k.draws}D-${k.vicWins}L)`).join("; ")}\n`;
  }
  if (upsetSummary.tiltedMatches > 0) {
    insightsSection += `• Past Team Balance Feedback Record: Favorites ${upsetSummary.favoriteWins}W-${upsetSummary.tiltedDraws}D-${upsetSummary.underdogUpsets}L (${upsetSummary.favoriteWinRate}% favorite win rate across ${upsetSummary.tiltedMatches} tilted matches)\n`;
  }

  const recentLogSection = recentMatches.length > 0
    ? `\n=== RECENT MATCH OUTCOMES & TEAM BALANCE FEEDBACK (Last ${recentMatches.length}) ===\n` + recentMatches.map(m => {
        const balStr = m.balanceSummary?.hasBalance
          ? ` | Balance Feedback: ATT ${m.balanceSummary.attack.diffStr}, MID ${m.balanceSummary.midfield.diffStr}, DEF ${m.balanceSummary.defense.diffStr}`
          : "";
        return `• ${m.date}: Voyagers ${m.voyagersScore}-${m.bootsScore} Boots${balStr}\n  Voy: ${(m.voyagersMembers || []).join(", ")} | Boots: ${(m.bootsMembers || []).join(", ")}`;
      }).join("\n")
    : "";

  const gkOnlyNames = playerProfiles.filter(p => p.gkRole === "gk_only").map(p => p.name);
  const outfieldOnlyNames = playerProfiles.filter(p => p.gkRole === "outfield_only").map(p => p.name);
  const willingGkNames = playerProfiles.filter(p => p.gkRole === "willing").map(p => p.name);

  return {
    playerProfiles,
    activeGoldenDuos,
    activeCursedDuos,
    activeRivalries,
    gkSummary: { gkOnlyNames, outfieldOnlyNames, willingGkNames },
    formattedPromptText: `=== ACTIVE SELECTED PLAYERS (${playerProfiles.length}) ===\n${playerLines}\n${insightsSection}${recentLogSection}`
  };
}

/**
 * Builds a fact-grounded matchup dossier for the interactive Team A vs Team B
 * to power the funny & inspiring Pre-Match Build-Up generator.
 */
export function buildPreMatchHypeContext(teamA = [], teamB = [], matches = [], matchdaySettings = {}, sectorWeights = null, options = {}) {
  const teamAName = options.teamAName || "Voyagers";
  const teamBName = options.teamBName || "Boots & Beers";
  const gkMode = options.gkMode || "rotating";
  const sw = sectorWeights || DEFAULT_SECTOR_WEIGHTS;

  const namesA = new Set(teamA.map(p => (p.name || "").trim().toLowerCase()));
  const namesB = new Set(teamB.map(p => (p.name || "").trim().toLowerCase()));

  const statsA = calculateTeamStats(teamA, matchdaySettings, sw, true, gkMode);
  const statsB = calculateTeamStats(teamB, matchdaySettings, sw, true, gkMode);
  const matchupAudit = auditTeamMatchup(teamA, teamB, matches, sw, matchdaySettings);
  const h2h = computeHeadToHeadSummary(matches);
  const trends = computeDerbyTrends(matches);
  const chemKrypto = computeChemistryAndKryptoniteStats(matches, 2);
  const allScorers = computeTopGoalScorers(matches, 50);
  const scorerMap = {};
  allScorers.forEach(s => {
    scorerMap[(s.name || "").trim().toLowerCase()] = s.goals;
  });

  const activeGrudges = (chemKrypto.kryptoniteRivalries || []).filter(k => {
    const d = k.dominant.toLowerCase();
    const v = k.victim.toLowerCase();
    return (namesA.has(d) && namesB.has(v)) || (namesB.has(d) && namesA.has(v));
  }).slice(0, 4);

  const filterDuos = (list, set) =>
    (list || []).filter(d => set.has(d.p1.toLowerCase()) && set.has(d.p2.toLowerCase())).slice(0, 3);

  const teamAGoldenDuos = filterDuos(chemKrypto.goldenDuos, namesA);
  const teamBGoldenDuos = filterDuos(chemKrypto.goldenDuos, namesB);
  const teamACursedDuos = filterDuos(chemKrypto.cursedDuos, namesA);
  const teamBCursedDuos = filterDuos(chemKrypto.cursedDuos, namesB);

  const topScorersA = teamA
    .map(p => ({ name: p.name, goals: scorerMap[(p.name || "").trim().toLowerCase()] || 0 }))
    .filter(x => x.goals > 0)
    .sort((a, b) => b.goals - a.goals)
    .slice(0, 3);
  const topScorersB = teamB
    .map(p => ({ name: p.name, goals: scorerMap[(p.name || "").trim().toLowerCase()] || 0 }))
    .filter(x => x.goals > 0)
    .sort((a, b) => b.goals - a.goals)
    .slice(0, 3);

  const extractQuirks = (team, tName) => {
    const quirks = [];
    team.forEach(p => {
      const s = (matchdaySettings && matchdaySettings[p.id]) || {};
      const gkRole = s.gkRole || (s.canRotateGk === false ? "outfield_only" : "willing");
      if (gkRole === "gk_only") quirks.push(`${p.name} (${tName}) is locked as full-match GK`);
      if (s.fitness !== undefined && s.fitness < 90) quirks.push(`${p.name} (${tName}) is playing at ${s.fitness}% fitness`);
      if (s.form === "hot") quirks.push(`${p.name} (${tName}) arrives in 🔥 HOT form`);
      if (s.form === "cold" || s.form === "terrible") quirks.push(`${p.name} (${tName}) arrives in ❄️ cold form`);
    });
    return quirks;
  };
  const matchdayQuirks = [...extractQuirks(teamA, teamAName), ...extractQuirks(teamB, teamBName)].slice(0, 6);

  const giantKillers = computeGiantKillersAndClosers(matches);
  const upsetSummary = giantKillers.leagueUpsetSummary || {};
  const lastMatch = (h2h.matchHistory || [])[0] || null;

  const lines = [
    `MATCHUP: ${teamAName} vs ${teamBName}`,
    `${teamAName} Lineup: ${teamA.map(p => `${p.name} (${p.matchdayPosition || p.position})`).join(", ")}`,
    `${teamBName} Lineup: ${teamB.map(p => `${p.name} (${p.matchdayPosition || p.position})`).join(", ")}`,
    `Sector Ratings: ${teamAName} [ATT:${statsA.attack}, MID:${statsA.midfield}, DEF:${statsA.defense}] vs ${teamBName} [ATT:${statsB.attack}, MID:${statsB.midfield}, DEF:${statsB.defense}]`,
    matchupAudit ? `Model Scoreline Projection: ${teamAName} ${matchupAudit.scoreA} - ${matchupAudit.scoreB} ${teamBName} (xG: ${matchupAudit.xGA} vs ${matchupAudit.xGB}, Parity: ${matchupAudit.parityIndex}%).` : "",
    `Season H2H (${h2h.totalMatches}M): Voyagers ${h2h.voyagersWins}W - ${h2h.draws}D - ${h2h.bootsWins}W Boots & Beers (avg ${trends.avgGoalsPerMatch} goals/match).`,
    lastMatch ? `Last Derby (${lastMatch.date}): Voyagers ${lastMatch.voyagersScore}-${lastMatch.bootsScore} Boots${lastMatch.balanceSummary?.hasBalance ? ` (Balance: ${lastMatch.balanceSummary.summaryText})` : ""}.` : "",
    upsetSummary.tiltedMatches > 0 ? `Balance Feedback Record: Favorites won ${upsetSummary.favoriteWins}/${upsetSummary.tiltedMatches} tilted games (${upsetSummary.favoriteWinRate}%).` : "",
    topScorersA.length ? `${teamAName} Goal Threats: ${topScorersA.map(s => `${s.name} (${s.goals}G)`).join(", ")}` : "",
    topScorersB.length ? `${teamBName} Goal Threats: ${topScorersB.map(s => `${s.name} (${s.goals}G)`).join(", ")}` : "",
    activeGrudges.length ? `Active 1v1 Grudge Matches (opposing sides today): ${activeGrudges.map(k => `${k.dominant} owns ${k.victim} (${k.domWins}W-${k.draws}D-${k.vicWins}L)`).join("; ")}` : "",
    teamAGoldenDuos.length ? `${teamAName} Golden Duos reunited: ${teamAGoldenDuos.map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.losses}L, ${d.winRate}%)`).join("; ")}` : "",
    teamBGoldenDuos.length ? `${teamBName} Golden Duos reunited: ${teamBGoldenDuos.map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.losses}L, ${d.winRate}%)`).join("; ")}` : "",
    teamACursedDuos.length ? `${teamAName} Cursed Pairings reunited (banter alert!): ${teamACursedDuos.map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.losses}L, GD ${d.goalDiff})`).join("; ")}` : "",
    teamBCursedDuos.length ? `${teamBName} Cursed Pairings reunited (banter alert!): ${teamBCursedDuos.map(d => `${d.p1} & ${d.p2} (${d.wins}W-${d.losses}L, GD ${d.goalDiff})`).join("; ")}` : "",
    matchdayQuirks.length ? `Matchday Quirks: ${matchdayQuirks.join("; ")}` : ""
  ].filter(Boolean);

  return {
    teamAName,
    teamBName,
    statsA,
    statsB,
    matchupAudit,
    h2h,
    trends,
    activeGrudges,
    teamAGoldenDuos,
    teamBGoldenDuos,
    teamACursedDuos,
    teamBCursedDuos,
    topScorersA,
    topScorersB,
    matchdayQuirks,
    lastMatch,
    formattedContextText: lines.join("\n")
  };
}



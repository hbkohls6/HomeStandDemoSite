const STORAGE_KEY_BASE = "evg_live_game_v5";
const ACTIVE_GAME_KEY = "evg_live_active_game_id";

function getQueryParam(name) {
  return new URLSearchParams(window.location.search).get(name) || "";
}
function slugifyGame(value) {
  return String(value || "manual").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "manual";
}
function currentGameId() {
  const fromUrl = slugifyGame(getQueryParam("game"));
  if (fromUrl && fromUrl !== "manual") {
    localStorage.setItem(ACTIVE_GAME_KEY, fromUrl);
    return fromUrl;
  }
  return localStorage.getItem(ACTIVE_GAME_KEY) || "manual";
}
function storageKey() { return `${STORAGE_KEY_BASE}:${currentGameId()}`; }
function applyGameMetaToParams(params, meta = {}) {
  Object.entries(meta || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value).trim() !== "") params.set(key, value);
  });
}
function publicGameUrl(gameId = currentGameId(), meta = {}) {
  const params = new URLSearchParams();
  params.set("game", gameId || "manual");
  if (typeof meta === "string") params.set("opponent", meta);
  else applyGameMetaToParams(params, meta);
  return `live.html?${params.toString()}`;
}
function inputGameUrl(gameId, meta = {}) {
  const params = new URLSearchParams();
  params.set("game", gameId || "manual");
  if (typeof meta === "string") params.set("opponent", meta);
  else applyGameMetaToParams(params, meta);
  return `live-input.html?${params.toString()}`;
}
function urlGameMeta() {
  const opponent = getQueryParam("opponent") || getQueryParam("opp") || "Opponent";
  return {
    opponentName: opponent,
    homeName: getQueryParam("homeName") || getQueryParam("home") || "Evergreen",
    awayName: getQueryParam("awayName") || getQueryParam("away") || opponent,
    homeLogo: getQueryParam("homeLogo") || "",
    awayLogo: getQueryParam("awayLogo") || "",
    evgSide: getQueryParam("evgSide") || "home"
  };
}
const OLD_KEYS = ["evg_live_game_v3", "evg_live_game_v2", "evg_live_game_v1"];
const API_BASE = "https://api.sheetbest.com/sheets/153b7278-e555-44c7-b279-60d05d2c69cf";
const ROSTER_CACHE_KEY = "evg_live_rosters_v1";

const playTypes = ["Run", "Pass Complete", "Incomplete", "Rush TD", "Pass TD", "Sack", "Interception", "Fumble Lost", "Punt", "Kickoff", "FG Good", "FG Miss", "PAT Good", "PAT Miss", "Penalty", "Timeout", "Turnover"];
const yardResults = [-15, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30];
const defenseStatTypes = [
  ["tackler", "Tackle"],
  ["assist", "Assist"],
  ["forcedFumble", "FF"],
  ["recovery", "FR"],
  ["interception", "INT"],
  ["pbu", "PBU"],
  ["tfl", "TFL"],
  ["sack", "Sack"]
];

const fallbackHomeRoster = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "15", "20", "21", "22", "24", "30", "33", "44", "55", "66", "77"];
const fallbackAwayRoster = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "15", "20", "21", "22", "24", "30", "33", "44", "55", "66", "77"];

let rosters = { home: [], away: [] };
let rosterReady = false;

let selected = {
  playType: "Run",
  playerRosterView: "home",
  defenseRosterView: "away",
  playerRole: "primary",
  player: "#1",
  secondaryPlayer: "",
  yards: 0,
  flags: [],
  possession: "home",
  defenseStatType: "tackler",
  defense: {}
};

function defaultGame() {
  const meta = urlGameMeta();
  const evgSide = meta.evgSide === "away" ? "away" : "home";
  return {
    homeName: meta.homeName || (evgSide === "home" ? "Evergreen" : meta.opponentName),
    awayName: meta.awayName || (evgSide === "away" ? "Evergreen" : meta.opponentName),
    opponentName: meta.opponentName,
    homeLogo: meta.homeLogo || "",
    awayLogo: meta.awayLogo || "",
    evgSide,
    started: false,
    final: false,
    homeScore: 0,
    awayScore: 0,
    quarter: "Q1",
    clock: "12:00",
    down: "1st",
    distance: 10,
    possession: evgSide,
    ballTeam: "EVG",
    yardLine: 35,
    drives: [],
    plays: []
  };
}

function migrateGame(game) {
  const base = defaultGame();
  const incoming = game || {};
  const urlMeta = urlGameMeta();
  const next = { ...base, ...incoming };
  // Keep schedule metadata fresh when a game is opened from the schedule.
  if (getQueryParam("game")) {
    next.homeName = urlMeta.homeName || next.homeName;
    next.awayName = urlMeta.awayName || next.awayName;
    next.opponentName = urlMeta.opponentName || next.opponentName;
    next.homeLogo = urlMeta.homeLogo || next.homeLogo || "";
    next.awayLogo = urlMeta.awayLogo || next.awayLogo || "";
    next.evgSide = urlMeta.evgSide === "away" ? "away" : "home";
  }
  if (next.ballSpot && !next.ballTeam) {
    const parts = String(next.ballSpot).trim().split(/\s+/);
    next.ballTeam = parts[0] || "EVG";
    next.yardLine = Number(parts[1] || 35);
  }
  next.possession = next.possession || "home";
  next.yardLine = Math.max(1, Math.min(50, Number(next.yardLine || 35)));
  return next;
}

function getGame() {
  const raw = localStorage.getItem(storageKey());
  return raw ? migrateGame(JSON.parse(raw)) : defaultGame();
}

function saveGame(game) {
  localStorage.setItem(storageKey(), JSON.stringify(migrateGame(game)));
}

function parseRosterText(text) {
  return String(text || "")
    .split(/[\n,]+/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const match = line.match(/#?\s*(\d{1,2})\s*(.*)/);
      if (!match) return null;
      return { number: match[1], name: (match[2] || "").trim(), label: `#${match[1]}` };
    })
    .filter(Boolean)
    .filter((p, idx, arr) => arr.findIndex(x => x.number === p.number) === idx)
    .sort((a, b) => Number(a.number) - Number(b.number));
}

function rosterToText(list) {
  return (list || []).map(p => `${p.number}${p.name ? " " + p.name : ""}`).join("\n");
}

function loadCachedRosters() {
  try {
    const raw = localStorage.getItem(ROSTER_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      return {
        home: cached.home?.length ? cached.home : parseRosterText(fallbackHomeRoster.join("\n")),
        away: cached.away?.length ? cached.away : parseRosterText(fallbackAwayRoster.join("\n"))
      };
    }
  } catch (e) {}
  return { home: parseRosterText(fallbackHomeRoster.join("\n")), away: parseRosterText(fallbackAwayRoster.join("\n")) };
}

function saveRosterCache(next) {
  rosters = {
    home: next.home?.length ? next.home : parseRosterText(fallbackHomeRoster.join("\n")),
    away: next.away?.length ? next.away : parseRosterText(fallbackAwayRoster.join("\n"))
  };
  localStorage.setItem(ROSTER_CACHE_KEY, JSON.stringify(rosters));
}

function v(row, keys) {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== "") return String(row[k]).trim();
  }
  return "";
}
function isAwayGame(row) {
  const ha = v(row, ["Home/Away", "Home Away", "HomeAway", "H/A", "HA", "Site", "Game Site", "Location Type"]).toLowerCase();
  const opponent = v(row, ["Opponent", "opponent"]);
  if (/^(away|a|@|road)$/i.test(ha) || ha.includes("away") || ha.includes("road")) return true;
  if (/^(home|h)$/i.test(ha) || ha.includes("home")) return false;
  if (/^\s*@/.test(opponent) || /^\s*at\s+/i.test(opponent)) return true;
  return false;
}
function cleanOpponentName(name) {
  return String(name || "Opponent").replace(/^\s*@\s*/, "").replace(/^\s*at\s+/i, "").trim() || "Opponent";
}
let siteSettingsCache = null;
async function fetchSiteSettingsFromWebsite() {
  if (siteSettingsCache) return siteSettingsCache;
  const urls = [`${API_BASE}/tabs/Site`, `${API_BASE}/Site`, `${API_BASE}?sheet=Site`, `${API_BASE}?tab=Site`];
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      const rows = Array.isArray(data) ? data : Array.isArray(data.data) ? data.data : [];
      const site = {};
      rows.forEach(r => {
        const key = v(r, ["Setting", "setting"]);
        const val = v(r, ["Value", "value"]);
        if (key) site[key] = val;
      });
      siteSettingsCache = site;
      return site;
    } catch (e) {}
  }
  siteSettingsCache = {};
  return siteSettingsCache;
}
async function fetchSiteLogoFromWebsite() {
  const site = await fetchSiteSettingsFromWebsite();
  return site["Site Logo"] || site["Footer Logo"] || "";
}
async function ensureSiteLogoForGame(game) {
  const logo = await fetchSiteLogoFromWebsite();
  if (!logo) return game;
  const evgSide = game.evgSide === "away" ? "away" : "home";
  if (evgSide === "home" && !game.homeLogo) game.homeLogo = logo;
  if (evgSide === "away" && !game.awayLogo) game.awayLogo = logo;
  saveGame(game);
  return game;
}
function scheduleGameMeta(row, evgLogo = "") {
  const opponentName = cleanOpponentName(v(row, ["Opponent", "opponent"]));
  const opponentLogo = v(row, ["Opponent Logo", "OpponentLogo", "OpponentLogoURL", "Opponent Logo URL", "Opponent Image", "OpponentImage", "Away Logo", "AwayLogo", "Away Logo URL", "Logo", "logo"]);
  const evgSide = isAwayGame(row) ? "away" : "home";
  return {
    opponent: opponentName,
    opponentName,
    evgSide,
    homeName: evgSide === "home" ? "Evergreen" : opponentName,
    awayName: evgSide === "away" ? "Evergreen" : opponentName,
    homeLogo: evgSide === "home" ? evgLogo : opponentLogo,
    awayLogo: evgSide === "away" ? evgLogo : opponentLogo
  };
}
function shortTeamName(name) {
  if (/evergreen/i.test(name || "")) return "EVG";
  return "OPP";
}
function possessionTeamName(game, side = game.possession) { return side === "home" ? game.homeName : game.awayName; }

async function fetchHomeRosterFromWebsite() {
  const urls = [
    `${API_BASE}/tabs/Players`,
    `${API_BASE}/Players`,
    `${API_BASE}?sheet=Players`,
    `${API_BASE}?tab=Players`
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      const rows = Array.isArray(data) ? data : Array.isArray(data.data) ? data.data : [];
      const parsed = rows.map(r => {
        const number = v(r, ["Number", "number", "Jersey", "Jersey Number", "No", "#"]);
        const name = v(r, ["Name", "name", "Player", "Player Name"]);
        if (!number) return null;
        return { number: String(number).replace(/[^0-9]/g, ""), name, label: `#${String(number).replace(/[^0-9]/g, "")}` };
      }).filter(p => p && p.number).filter((p, idx, arr) => arr.findIndex(x => x.number === p.number) === idx).sort((a,b)=>Number(a.number)-Number(b.number));
      if (parsed.length) return parsed;
    } catch (e) {}
  }
  return [];
}


async function fetchScheduleFromWebsite() {
  const urls = [
    `${API_BASE}/tabs/Schedule`,
    `${API_BASE}/Schedule`,
    `${API_BASE}?sheet=Schedule`,
    `${API_BASE}?tab=Schedule`
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      const rows = Array.isArray(data) ? data : Array.isArray(data.data) ? data.data : [];
      return rows;
    } catch (e) {}
  }
  return [];
}

function scheduleGameId(row, index = 0) {
  const date = v(row, ["Date", "date"]);
  const team = v(row, ["Team", "Level", "Squad"]);
  const opponent = cleanOpponentName(v(row, ["Opponent", "opponent"]));
  return slugifyGame(`${date}-${team}-${opponent}-${index}`);
}

async function hydrateGameFromSchedule(game) {
  try {
    const id = currentGameId();
    if (!id || id === "manual") return game;
    const [rows, evgLogo] = await Promise.all([fetchScheduleFromWebsite(), fetchSiteLogoFromWebsite()]);
    const row = rows.find((r, i) => scheduleGameId(r, i) === id);
    if (!row) return game;
    const meta = scheduleGameMeta(row, evgLogo);
    const next = { ...game };
    next.opponentName = meta.opponentName || next.opponentName;
    next.evgSide = meta.evgSide || next.evgSide || "home";
    next.homeName = meta.homeName || next.homeName;
    next.awayName = meta.awayName || next.awayName;
    next.homeLogo = meta.homeLogo || next.homeLogo || "";
    next.awayLogo = meta.awayLogo || next.awayLogo || "";
    saveGame(next);
    return next;
  } catch(e) {
    return game;
  }
}

async function populateInputGameSelect() {
  const select = document.getElementById("gameSelect");
  if (!select) return;
  const [rows, evgLogo] = await Promise.all([fetchScheduleFromWebsite(), fetchSiteLogoFromWebsite()]);
  const current = currentGameId();
  select.innerHTML = `<option value="manual">Current / Manual Game</option>`;
  rows.forEach((row, index) => {
    const meta = scheduleGameMeta(row, evgLogo);
    const date = v(row, ["Date", "date"]);
    const team = v(row, ["Team", "Level", "Squad"]) || "Varsity";
    const id = scheduleGameId(row, index);
    const opt = document.createElement("option");
    opt.value = id;
    Object.entries(meta).forEach(([k,val]) => opt.dataset[k] = val || "");
    const matchup = meta.evgSide === "away" ? `Evergreen @ ${meta.opponentName}` : `Evergreen vs ${meta.opponentName}`;
    opt.textContent = `${date || "Game"} — ${team} — ${matchup}`;
    select.appendChild(opt);
  });
  select.value = current;
  const game = getGame();
  const publicLink = document.getElementById("publicGameLink");
  if (publicLink) publicLink.href = publicGameUrl(current, gameMetaForUrl(game));
}

function gameMetaForUrl(game) {
  return {
    opponent: game.opponentName || (game.evgSide === "away" ? game.homeName : game.awayName),
    opponentName: game.opponentName || (game.evgSide === "away" ? game.homeName : game.awayName),
    homeName: game.homeName,
    awayName: game.awayName,
    homeLogo: game.homeLogo || "",
    awayLogo: game.awayLogo || "",
    evgSide: game.evgSide || "home"
  };
}

function changeInputGame() {
  const select = document.getElementById("gameSelect");
  const gameId = select?.value || "manual";
  const ds = select?.selectedOptions?.[0]?.dataset || {};
  const meta = { opponent: ds.opponentName || ds.opponent || "Opponent", opponentName: ds.opponentName || ds.opponent || "Opponent", homeName: ds.homeName, awayName: ds.awayName, homeLogo: ds.homeLogo, awayLogo: ds.awayLogo, evgSide: ds.evgSide };
  window.location.href = inputGameUrl(gameId, meta);
}
async function initRosters() {
  rosters = loadCachedRosters();
  const fetchedHome = await fetchHomeRosterFromWebsite();
  if (fetchedHome.length) {
    rosters.home = fetchedHome;
    saveRosterCache(rosters);
  }
  rosterReady = true;
}

async function buildInputPage() {
  if (!rosterReady) await initRosters();
  await populateInputGameSelect();
  const game = await ensureSiteLogoForGame(getGame());
  selected.possession = game.possession;
  selected.playerRosterView = game.possession === "home" ? "home" : "away";
  selected.defenseRosterView = game.possession === "home" ? "away" : "home";
  selected.player = rosters[selected.playerRosterView]?.[0]?.label || "#1";

  setValue("opponentInput", game.opponentName || (game.evgSide === "away" ? game.homeName : game.awayName));
  setText("homeScoreLabel", `${game.homeName} Score`);
  setText("awayScoreLabel", `${game.awayName} Score`);
  const publicLink = document.getElementById("publicGameLink");
  if (publicLink) publicLink.href = publicGameUrl(currentGameId(), gameMetaForUrl(game));
  const startBtn = document.getElementById("startGameBtn");
  if (startBtn) startBtn.textContent = game.started ? "Restart" : "Start Game";
  const help = document.getElementById("gameSelectHelp");
  if (help) help.textContent = game.started ? "Game is live. Enter plays below." : "Pregame loaded. Click Start Game when this is the active game.";
  setValue("quarterInput", game.quarter);
  setValue("clockInput", game.clock);
  setValue("homeScoreInput", game.homeScore);
  setValue("awayScoreInput", game.awayScore);
  setValue("ballTeamInput", game.ballTeam);
  setValue("yardLineInput", game.yardLine);
  setValue("downInput", game.down);
  setValue("distanceInput", game.distance);
  setValue("homeRosterInput", rosterToText(rosters.home));
  setValue("awayRosterInput", rosterToText(rosters.away));

  fillButtons("playTypeButtons", playTypes, value => { selected.playType = value; applyTemplateDefaults(value); refreshPreview(); });
  fillButtons("resultButtons", yardResults.map(y => y > 0 ? `+${y}` : `${y}`), value => {
    selected.yards = Number(value.replace("+", ""));
    const custom = document.getElementById("customYardsInput");
    if (custom) custom.value = "";
    refreshPreview();
  });

  fillDefenseStatTypeButtons();
  buildNumberGrid("playerButtons", rosters[selected.playerRosterView], value => assignSelectedPlayer(value));
  buildNumberGrid("defensePlayerButtons", rosters[selected.defenseRosterView], value => { selected.defense[selected.defenseStatType] = value; refreshDefenseSummary(); refreshPreview(); });

  updateRosterToggleButtons();
  updatePlayerRoleButtons();
  updateSelectedPlayerSummary();
  updatePossessionButtons();
  refreshDefenseSummary();
  refreshPreview();
  renderInputPlayLog();
}

function setValue(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value;
}

function fillButtons(id, items, onClick) {
  const wrap = document.getElementById(id);
  if (!wrap) return;
  wrap.innerHTML = "";
  items.forEach((item, index) => {
    const btn = document.createElement("button");
    btn.textContent = item;
    if (index === 0) btn.classList.add("active");
    btn.onclick = () => {
      [...wrap.querySelectorAll("button")].forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      onClick(String(item));
    };
    wrap.appendChild(btn);
  });
}

function buildNumberGrid(id, players, onClick) {
  const wrap = document.getElementById(id);
  if (!wrap) return;
  wrap.innerHTML = "";
  (players || []).forEach((p, index) => {
    const btn = document.createElement("button");
    btn.innerHTML = `#${p.number}${p.name ? `<small>${p.name}</small>` : ""}`;
    const value = `#${p.number}${p.name ? " " + p.name : ""}`;
    if (id === "playerButtons" && (value === selected.player || value === selected.secondaryPlayer)) btn.classList.add("active");
    if (id === "playerButtons" && index === 0 && !selected.player) btn.classList.add("active");
    if (id === "defensePlayerButtons" && Object.values(selected.defense).includes(value)) btn.classList.add("active");
    btn.onclick = () => {
      if (id === "playerButtons") [...wrap.querySelectorAll("button")].forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      onClick(value);
    };
    wrap.appendChild(btn);
  });
  if (!(players || []).length) wrap.innerHTML = `<div class="empty">No roster numbers loaded.</div>`;
}

function saveRostersFromInputs() {
  const home = parseRosterText(document.getElementById("homeRosterInput")?.value || "");
  const away = parseRosterText(document.getElementById("awayRosterInput")?.value || "");
  saveRosterCache({ home, away });
  selected.playerRosterView = getGame().possession === "home" ? "home" : "away";
  selected.defenseRosterView = getGame().possession === "home" ? "away" : "home";
  selected.player = rosters[selected.playerRosterView]?.[0]?.label || "#1";
  selected.defense = {};
  buildInputPage();
}

function setPlayerRosterView(team) {
  selected.playerRosterView = team;
  if (!selected.player) selected.player = rosters[team]?.[0]?.label || "";
  buildNumberGrid("playerButtons", rosters[team], value => assignSelectedPlayer(value));
  updateRosterToggleButtons();
  updateSelectedPlayerSummary();
  refreshPreview();
}

function setDefenseRosterView(team) {
  selected.defenseRosterView = team;
  buildNumberGrid("defensePlayerButtons", rosters[team], value => { selected.defense[selected.defenseStatType] = value; refreshDefenseSummary(); refreshPreview(); });
  updateRosterToggleButtons();
}

function updateRosterToggleButtons() {
  const game = getGame();
  setText("offenseRosterHome", shortTeamName(game.homeName));
  setText("offenseRosterAway", shortTeamName(game.awayName));
  setText("defenseRosterHome", `${shortTeamName(game.homeName)} DEF`);
  setText("defenseRosterAway", `${shortTeamName(game.awayName)} DEF`);
  document.getElementById("offenseRosterHome")?.classList.toggle("active", selected.playerRosterView === "home");
  document.getElementById("offenseRosterAway")?.classList.toggle("active", selected.playerRosterView === "away");
  document.getElementById("defenseRosterHome")?.classList.toggle("active", selected.defenseRosterView === "home");
  document.getElementById("defenseRosterAway")?.classList.toggle("active", selected.defenseRosterView === "away");
}

function setPlayerRole(role) {
  selected.playerRole = role === "secondary" ? "secondary" : "primary";
  updatePlayerRoleButtons();
}
function updatePlayerRoleButtons() {
  document.getElementById("rolePrimaryBtn")?.classList.toggle("active", selected.playerRole === "primary");
  document.getElementById("roleSecondaryBtn")?.classList.toggle("active", selected.playerRole === "secondary");
}
function assignSelectedPlayer(value) {
  if (selected.playerRole === "secondary") selected.secondaryPlayer = value;
  else selected.player = value;
  updateSelectedPlayerSummary();
  refreshPreview();
}
function updateSelectedPlayerSummary() {
  const el = document.getElementById("selectedPlayerSummary");
  if (el) el.textContent = `Primary: ${selected.player || "—"} • Secondary: ${selected.secondaryPlayer || "—"}`;
}
function clearSelectedPlayer() {
  selected.player = "";
  selected.secondaryPlayer = "";
  document.querySelectorAll("#playerButtons button").forEach(b => b.classList.remove("active"));
  updateSelectedPlayerSummary();
  refreshPreview();
}

function fillDefenseStatTypeButtons() {
  const wrap = document.getElementById("defenseStatTypeButtons");
  if (!wrap) return;
  wrap.innerHTML = "";
  defenseStatTypes.forEach(([key, label], index) => {
    const btn = document.createElement("button");
    btn.textContent = label;
    if (key === selected.defenseStatType || index === 0) btn.classList.toggle("active", key === selected.defenseStatType);
    btn.onclick = () => {
      selected.defenseStatType = key;
      [...wrap.querySelectorAll("button")].forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
    };
    wrap.appendChild(btn);
  });
  if (![...wrap.querySelectorAll("button")].some(b => b.classList.contains("active"))) wrap.querySelector("button")?.classList.add("active");
}

function clearDefenseSelections() {
  selected.defense = {};
  document.querySelectorAll("#defensePlayerButtons button").forEach(b => b.classList.remove("active"));
  refreshDefenseSummary();
  refreshPreview();
}

function refreshDefenseSummary() {
  const labels = { tackler: "Tackle", assist: "Assist", forcedFumble: "FF", recovery: "FR", interception: "INT", pbu: "PBU", tfl: "TFL", sack: "Sack" };
  const bits = Object.entries(selected.defense).filter(([,v]) => v).map(([k,v]) => `${labels[k] || k}: ${v}`);
  const el = document.getElementById("defenseSelectionSummary");
  if (el) el.textContent = bits.length ? bits.join(" • ") : "No defensive stats selected.";
}

function setPossession(team) {
  selected.possession = team;
  const game = getGame();
  game.possession = team;
  saveGame(game);
  selected.playerRosterView = team === "home" ? "home" : "away";
  selected.defenseRosterView = team === "home" ? "away" : "home";
  selected.player = rosters[selected.playerRosterView]?.[0]?.label || "";
  selected.defense = {};
  buildNumberGrid("playerButtons", rosters[selected.playerRosterView], value => assignSelectedPlayer(value));
  buildNumberGrid("defensePlayerButtons", rosters[selected.defenseRosterView], value => { selected.defense[selected.defenseStatType] = value; refreshDefenseSummary(); refreshPreview(); });
  updateRosterToggleButtons();
  updatePossessionButtons();
  refreshDefenseSummary();
  refreshPreview();
}

function updatePossessionButtons() {
  const game = getGame();
  setText("posHomeBtn", `${shortTeamName(game.homeName)} Ball`);
  setText("posAwayBtn", `${shortTeamName(game.awayName)} Ball`);
  ["posHomeBtn", "posAwayBtn"].forEach(id => document.getElementById(id)?.classList.remove("active"));
  document.getElementById(game.possession === "home" ? "posHomeBtn" : "posAwayBtn")?.classList.add("active");
  const status = document.getElementById("statusPreview");
  if (status) status.textContent = `${game.quarter} ${game.clock} • ${shortTeamName(possessionTeamName(game))} Ball • ${game.down} & ${game.distance} • ${ballSpotText(game)}`;
  moveBallMarker(game);
}

function setCustomYards() {
  const input = document.getElementById("customYardsInput");
  selected.yards = Number(input.value || 0);
  document.querySelectorAll("#resultButtons button").forEach(b => b.classList.remove("active"));
  refreshPreview();
}

function setFlag(flag) {
  if (selected.flags.includes(flag)) selected.flags = selected.flags.filter(f => f !== flag);
  else selected.flags.push(flag);
  document.getElementById(`flag-${flag}`)?.classList.toggle("active", selected.flags.includes(flag));
  refreshPreview();
}

function getDefenseInputs() { return { ...selected.defense }; }

function refreshPreview() {
  const defense = getDefenseInputs();
  const defenseBits = [];
  if (defense.tackler) defenseBits.push(`Tackle: ${defense.tackler}`);
  if (defense.assist) defenseBits.push(`Assist: ${defense.assist}`);
  if (defense.forcedFumble) defenseBits.push(`FF: ${defense.forcedFumble}`);
  if (defense.recovery) defenseBits.push(`FR: ${defense.recovery}`);
  if (defense.interception) defenseBits.push(`INT: ${defense.interception}`);
  if (defense.pbu) defenseBits.push(`PBU: ${defense.pbu}`);
  if (defense.tfl) defenseBits.push(`TFL: ${defense.tfl}`);
  if (defense.sack) defenseBits.push(`Sack: ${defense.sack}`);
  const playerText = selected.player || "No player";
  const secondaryText = selected.secondaryPlayer ? ` → ${selected.secondaryPlayer}` : "";
  const text = `${selected.playType} | ${playerText}${secondaryText} | ${selected.yards >= 0 ? "+" : ""}${selected.yards} yards${selected.flags.length ? " | " + selected.flags.join(", ") : ""}${defenseBits.length ? " | " + defenseBits.join(" • ") : ""}`;
  const el = document.getElementById("currentPlayPreview");
  if (el) el.textContent = text;
}


async function startSelectedGame() {
  let game = await hydrateGameFromSchedule(getGame());
  game = await ensureSiteLogoForGame(game);
  const alreadyStarted = !!game.started || (game.plays && game.plays.length);
  if (alreadyStarted && !confirm("Restart this selected game? This clears the plays and score for this game only.")) return;
  const fresh = {
    ...defaultGame(),
    homeName: game.homeName,
    awayName: game.awayName,
    opponentName: game.opponentName,
    homeLogo: game.homeLogo,
    awayLogo: game.awayLogo,
    evgSide: game.evgSide || "home",
    started: true,
    final: false,
    homeScore: 0,
    awayScore: 0,
    quarter: "Q1",
    clock: "12:00",
    down: "1st",
    distance: 10,
    possession: game.evgSide === "away" ? "away" : "home",
    ballTeam: "EVG",
    yardLine: 35,
    drives: [],
    plays: []
  };
  selected.possession = fresh.possession;
  saveGame(fresh);
  buildInputPage();
}

function deletePlay(playId) {
  let game = getGame();
  if (!confirm("Delete this play? This will recalculate the game from the remaining plays.")) return;
  game.plays = (game.plays || []).filter(p => String(p.id) !== String(playId));
  game = rebuildGameFromPlays(game);
  saveGame(game);
  buildInputPage();
}

function saveGameStatus(silent = false) {
  const game = getGame();
  const opponentName = document.getElementById("opponentInput")?.value || game.opponentName || "Opponent";
  game.opponentName = opponentName;
  if ((game.evgSide || "home") === "away") { game.homeName = opponentName; game.awayName = "Evergreen"; }
  else { game.homeName = "Evergreen"; game.awayName = opponentName; }
  game.quarter = document.getElementById("quarterInput")?.value || "Q1";
  game.clock = cleanClock(document.getElementById("clockInput")?.value || "12:00");
  game.homeScore = Number(document.getElementById("homeScoreInput")?.value || 0);
  game.awayScore = Number(document.getElementById("awayScoreInput")?.value || 0);
  game.ballTeam = document.getElementById("ballTeamInput")?.value || "EVG";
  game.yardLine = Math.max(1, Math.min(50, Number(document.getElementById("yardLineInput")?.value || 35)));
  game.down = document.getElementById("downInput")?.value || "1st";
  game.distance = Number(document.getElementById("distanceInput")?.value || 10);
  game.possession = selected.possession || game.possession || "home";
  saveGame(game);
  updatePossessionButtons();
  if (!silent) alert("Game status updated.");
}

function clockToSeconds(clock) {
  const parts = String(clock || "0:00").split(":").map(Number);
  const minutes = Number.isFinite(parts[0]) ? parts[0] : 0;
  const seconds = Number.isFinite(parts[1]) ? parts[1] : 0;
  return Math.max(0, minutes * 60 + seconds);
}
function secondsToClock(totalSeconds) {
  const safe = Math.max(0, Number(totalSeconds) || 0);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
function cleanClock(clock) { return secondsToClock(clockToSeconds(clock)); }
function adjustClock(changeSeconds) {
  const input = document.getElementById("clockInput");
  input.value = secondsToClock(clockToSeconds(input.value) + changeSeconds);
  saveGameStatus(true);
}
function endQuarter() {
  const quarterOrder = ["Q1", "Q2", "Q3", "Q4", "OT"];
  const quarterInput = document.getElementById("quarterInput");
  const currentIndex = quarterOrder.indexOf(quarterInput.value);
  quarterInput.value = quarterOrder[Math.min(currentIndex + 1, quarterOrder.length - 1)] || "Q2";
  document.getElementById("clockInput").value = "12:00";
  saveGameStatus(true);
}

function startDrive(reason) {
  saveGameStatus(true);
  const game = getGame();
  game.started = true;
  const beforeGame = JSON.parse(JSON.stringify(game));
  game.down = "1st";
  game.distance = 10;
  const note = {
    id: Date.now(), quarter: game.quarter, clock: game.clock, down: game.down, distance: game.distance,
    ballTeam: game.ballTeam, yardLine: game.yardLine, possession: game.possession,
    playType: "Drive Start", player: reason, yards: 0, flags: ["driveStart"], defense: {}, beforeGame
  };
  game.plays.unshift(note);
  game.drives = game.drives || [];
  game.drives.unshift({ id: note.id, reason, quarter: game.quarter, clock: game.clock, possession: game.possession, ballTeam: game.ballTeam, yardLine: game.yardLine });
  saveGame(game);
  buildInputPage();
}

function flipField() {
  const ballTeam = document.getElementById("ballTeamInput");
  if (ballTeam) ballTeam.value = ballTeam.value === "EVG" ? "OPP" : "EVG";
  saveGameStatus(true);
}

function applyTemplateDefaults(type) {
  const touchdownTypes = ["Rush TD", "Pass TD"];
  const turnoverTypes = ["Interception", "Fumble Lost", "Turnover"];
  selected.flags = selected.flags.filter(f => !["touchdown","turnover","incomplete"].includes(f));
  if (touchdownTypes.includes(type)) selected.flags.push("touchdown");
  if (turnoverTypes.includes(type)) selected.flags.push("turnover");
  if (type === "Incomplete") selected.flags.push("incomplete");
  if (["Pass Complete", "Pass TD"].includes(type) && selected.playerRole !== "secondary") {
    // keep primary as QB; coach can tap Receiver/Return then number for receiver
  }
  clearFlagButtons();
  selected.flags.forEach(f => document.getElementById(`flag-${f}`)?.classList.add("active"));
}

function playCategory(type) {
  if (["Run", "Rush TD"].includes(type)) return "rush";
  if (["Pass Complete", "Pass TD", "Incomplete"].includes(type)) return "pass";
  if (type === "Sack") return "sack";
  if (["Interception", "Fumble Lost", "Turnover"].includes(type)) return "turnover";
  if (["FG Good", "FG Miss", "PAT Good", "PAT Miss"].includes(type)) return "kick";
  return "other";
}
function yardsToGoal(game, possessionSide) {
  const abs = absoluteFieldPosition(game.ballTeam, game.yardLine);
  const target = possessionSide === "home" ? 100 : 0;
  return Math.max(0, Math.round(Math.abs(target - abs)));
}

function smartPlayYards(type, flags, game, possessionSide) {
  const raw = Number(selected.yards || 0);
  const isTd = (flags || []).includes("touchdown") || ["Rush TD", "Pass TD"].includes(type);
  // For offensive touchdowns, auto-use yards to goal when the stat guy has not entered a custom yardage.
  if (isTd && (raw === 0 || selected.autoYards === true)) return yardsToGoal(game, possessionSide);
  return raw;
}

function scoringInfo(type, flags, possessionSide) {
  let points = 0;
  if ((flags || []).includes("touchdown") || ["Rush TD", "Pass TD"].includes(type)) points = 6;
  if (type === "FG Good") points = 3;
  if (type === "PAT Good") points = 1;
  return { points, scoringTeam: points ? possessionSide : "" };
}

function derivedScoreFromPlays(game) {
  const score = { home: 0, away: 0 };
  (game.plays || []).slice().reverse().forEach(p => {
    const pts = Number(p.points || 0);
    if (!pts) return;
    const side = p.scoringTeam || p.possession;
    if (side === "home") score.home += pts;
    if (side === "away") score.away += pts;
  });
  return score;
}

function syncScoreFromPlays(game) {
  const score = derivedScoreFromPlays(game);
  game.homeScore = score.home;
  game.awayScore = score.away;
  return game;
}

function confirmPlay() {
  saveGameStatus(true);
  const game = getGame();
  game.started = true;
  const beforeGame = JSON.parse(JSON.stringify(game));
  const defense = getDefenseInputs();
  const possessionBefore = game.possession;
  const flags = [...new Set([...(selected.flags || [])])];
  const templateType = selected.playType;
  if (["Rush TD", "Pass TD"].includes(templateType) && !flags.includes("touchdown")) flags.push("touchdown");
  if (["Interception", "Fumble Lost", "Turnover"].includes(templateType) && !flags.includes("turnover")) flags.push("turnover");
  if (templateType === "Incomplete" && !flags.includes("incomplete")) flags.push("incomplete");
  const actualYards = smartPlayYards(templateType, flags, game, possessionBefore);
  const score = scoringInfo(templateType, flags, possessionBefore);
  const isTurnover = flags.includes("turnover") || templateType === "Turnover" || templateType === "Interception" || templateType === "Fumble Lost" || !!defense.interception || !!defense.recovery;
  const play = {
    id: Date.now(), quarter: game.quarter, clock: game.clock, down: game.down, distance: game.distance,
    ballTeam: game.ballTeam, yardLine: game.yardLine, possession: game.possession,
    playType: templateType, category: playCategory(templateType), player: selected.player || "", secondaryPlayer: selected.secondaryPlayer || "",
    yards: actualYards, autoYards: ((flags.includes("touchdown") || ["Rush TD", "Pass TD"].includes(templateType)) && Number(selected.yards || 0) === 0), flags, defense, points: score.points, scoringTeam: score.scoringTeam, beforeGame
  };
  game.plays.unshift(play);

  if (flags.includes("touchdown")) {
    game.down = "1st"; game.distance = 10;
  } else if (isTurnover) {
    game.possession = game.possession === "home" ? "away" : "home";
    game.down = "1st"; game.distance = 10;
  } else if (flags.includes("firstDown") || actualYards >= Number(game.distance || 10)) {
    game.down = "1st"; game.distance = 10;
  } else if (!["Punt", "Kickoff", "PAT Good", "PAT Miss", "FG Good", "FG Miss", "Timeout", "Penalty"].includes(templateType)) {
    game.down = nextDown(game.down);
    game.distance = Math.max(1, Number(game.distance || 10) - actualYards);
  }

  updateBallSpot(game, actualYards, possessionBefore);
  syncScoreFromPlays(game);

  selected.flags = [];
  selected.defense = {};
  selected.secondaryPlayer = "";
  clearFlagButtons();
  saveGame(game);
  buildInputPage();
}

function clearFlagButtons() {
  ["firstDown", "touchdown", "incomplete", "outOfBounds", "penalty", "turnover"].forEach(flag => document.getElementById(`flag-${flag}`)?.classList.remove("active"));
}

function nextDown(down) {
  if (down === "1st") return "2nd";
  if (down === "2nd") return "3rd";
  if (down === "3rd") return "4th";
  return "1st";
}

function ballSpotText(game) { return `${game.ballTeam} ${game.yardLine}`; }

function absoluteFieldPosition(ballTeam, yardLine) {
  const y = Math.max(1, Math.min(50, Number(yardLine || 35)));
  return ballTeam === "EVG" ? y : 100 - y;
}

function spotFromAbsolute(abs) {
  const safe = Math.max(1, Math.min(99, Number(abs) || 35));
  if (safe <= 50) return { ballTeam: "EVG", yardLine: Math.max(1, Math.round(safe)) };
  return { ballTeam: "OPP", yardLine: Math.max(1, Math.round(100 - safe)) };
}

function isTurnoverPlay(p) {
  const flags = p.flags || [];
  const d = p.defense || {};
  return flags.includes("turnover") || p.playType === "Turnover" || p.playType === "Interception" || p.playType === "Fumble Lost" || !!d.interception || !!d.recovery;
}

function updateBallSpotForPlay(game, yards, possessionSide, flags, playType) {
  if (["Timeout", "PAT Good", "PAT Miss"].includes(playType)) return;
  let abs = absoluteFieldPosition(game.ballTeam, game.yardLine);
  const direction = possessionSide === "home" ? 1 : -1;
  abs += direction * Number(yards || 0);
  if ((flags || []).includes("touchdown") || ["Rush TD", "Pass TD"].includes(playType)) abs = possessionSide === "home" ? 99 : 1;
  const spot = spotFromAbsolute(abs);
  game.ballTeam = spot.ballTeam;
  game.yardLine = spot.yardLine;
}

function applyPlayState(game, p) {
  if (!p || p.playType === "Drive Start") return game;
  const flags = p.flags || [];
  const type = p.playType;
  const yards = Number(p.yards || 0);
  const possessionBefore = game.possession;

  if (flags.includes("touchdown") || ["Rush TD", "Pass TD"].includes(type)) {
    game.down = "1st";
    game.distance = 10;
  } else if (isTurnoverPlay(p)) {
    game.possession = game.possession === "home" ? "away" : "home";
    game.down = "1st";
    game.distance = 10;
  } else if (flags.includes("firstDown") || yards >= Number(game.distance || 10)) {
    game.down = "1st";
    game.distance = 10;
  } else if (!["Punt", "Kickoff", "PAT Good", "PAT Miss", "FG Good", "FG Miss", "Timeout", "Penalty"].includes(type)) {
    game.down = nextDown(game.down);
    game.distance = Math.max(1, Number(game.distance || 10) - yards);
  }

  updateBallSpotForPlay(game, yards, possessionBefore, flags, type);
  return game;
}

function rebuildGameFromPlays(game) {
  const plays = (game.plays || []).filter(p => p.playType !== "Drive Start");
  const chronological = plays.slice().reverse();
  const meta = {
    homeName: game.homeName, awayName: game.awayName, opponentName: game.opponentName,
    homeLogo: game.homeLogo, awayLogo: game.awayLogo, evgLogo: game.evgLogo, evgSide: game.evgSide,
    started: game.started, final: game.final
  };
  const base = chronological.length && chronological[0].beforeGame ? JSON.parse(JSON.stringify(chronological[0].beforeGame)) : defaultGame();
  let rebuilt = { ...base, ...meta, plays: [], drives: [] };
  rebuilt.homeScore = 0;
  rebuilt.awayScore = 0;

  const newChronological = chronological.map(original => {
    const p = { ...original, defense: { ...(original.defense || {}) }, flags: [...(original.flags || [])] };
    rebuilt.quarter = p.quarter || rebuilt.quarter;
    rebuilt.clock = p.clock || rebuilt.clock;
    p.beforeGame = JSON.parse(JSON.stringify({ ...rebuilt, plays: [] }));
    p.down = rebuilt.down;
    p.distance = rebuilt.distance;
    p.ballTeam = rebuilt.ballTeam;
    p.yardLine = rebuilt.yardLine;
    p.possession = rebuilt.possession;
    if (p.autoYards && ((p.flags || []).includes("touchdown") || ["Rush TD", "Pass TD"].includes(p.playType))) {
      p.yards = yardsToGoal(rebuilt, rebuilt.possession);
    }
    applyPlayState(rebuilt, p);
    return p;
  });
  rebuilt.plays = newChronological.reverse();
  return syncScoreFromPlays(rebuilt);
}

function updateBallSpot(game, yards, possessionBeforeOrAfter) {
  updateBallSpotForPlay(game, yards, possessionBeforeOrAfter, selected.flags || [], selected.playType);
}

function undoLastPlay() {
  const game = getGame();
  const last = game.plays && game.plays[0];
  if (last && last.beforeGame) saveGame(last.beforeGame);
  else { game.plays.shift(); saveGame(game); }
  buildInputPage();
}
function resetGame() {
  if (confirm("Reset this game only?")) {
    localStorage.removeItem(storageKey());
    saveGame(defaultGame());
    selected.defense = {};
    buildInputPage();
  }
}
function clearOldPracticeData() {
  Object.keys(localStorage).forEach(key => {
    if (key === "evg_live_game_v1" || key === "evg_live_game_v2" || key === "evg_live_game_v3" || key.startsWith("evg_live_game_v3:")) {
      localStorage.removeItem(key);
    }
  });
}


function cleanPlayerLabel(x) { return String(x || "").trim(); }
function describePlay(p, game) {
  if (!p) return "";
  const team = shortTeamName(p.possession === "home" ? game.homeName : game.awayName);
  if (p.playType === "Drive Start") return `${p.quarter} ${p.clock} — Drive start: ${p.player}, ${team} ball at ${p.ballTeam} ${p.yardLine}`;
  const flags = (p.flags || []).filter(f => f !== "driveStart");
  const primary = cleanPlayerLabel(p.player) || "#?";
  const secondary = cleanPlayerLabel(p.secondaryPlayer);
  let action = `${p.playType} ${primary}`;
  if (["Pass Complete", "Pass TD"].includes(p.playType) && secondary) action = `${p.playType} ${primary} to ${secondary}`;
  if (p.playType === "Interception" && p.defense?.interception) action = `Interception by ${p.defense.interception}`;
  if (p.points) action += ` — ${p.points} pts`;
  return `${p.quarter} ${p.clock} — ${team}, ${p.down} & ${p.distance} at ${p.ballTeam} ${p.yardLine}: ${action} for ${formatYards(p.yards)} yards${flags.length ? " (" + flags.join(", ") + ")" : ""}${defenseSummary(p)}`;
}

function renderInputPlayLog() {
  const box = document.getElementById("inputPlayLog");
  if (!box) return;
  const game = getGame();
  const filter = document.getElementById("playLogQuarter")?.value || "all";
  const plays = (game.plays || []).filter(p => filter === "all" || p.quarter === filter);
  box.innerHTML = plays.length
    ? plays.map(p => `<div class="input-log-item"><span>${describePlay(p, game)}</span><button class="log-delete" onclick="deletePlay('${p.id}')">Delete</button></div>`).join("")
    : "No plays entered yet.";
}

function showLiveTab(tab, btn) {
  document.querySelectorAll('.live-tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById(`tab-${tab}`)?.classList.add('active');
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  btn?.classList.add('active');
}

function renderTeamStatsTable(game, stats) {
  const home = stats.teams.home;
  const away = stats.teams.away;
  const rows = [
    ['First Downs', home.firstDowns, away.firstDowns],
    ['Rush Yards', home.rushYards, away.rushYards],
    ['Pass Yards', home.passYards, away.passYards],
    ['Total Yards', home.totalYards, away.totalYards],
    ['Turnovers', home.turnovers, away.turnovers],
    ['Penalties', home.penalties, away.penalties],
    ['Offensive Plays', home.plays, away.plays],
    ['Rush Attempts', home.rushes, away.rushes],
    ['Passing', `${home.passComp}/${home.passAtt}`, `${away.passComp}/${away.passAtt}`],
    ['TDs', home.touchdowns, away.touchdowns]
  ];
  return `<table class="live-table"><thead><tr><th>Stat</th><th>${shortTeamName(game.homeName)}</th><th>${shortTeamName(game.awayName)}</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table>`;
}

function renderBoxScore(game) {
  const quarters = ['Q1','Q2','Q3','Q4','OT'];
  const homeByQ = {}; const awayByQ = {};
  quarters.forEach(q => { homeByQ[q]=0; awayByQ[q]=0; });
  (game.plays || []).slice().reverse().forEach(p => {
    const q = quarters.includes(p.quarter) ? p.quarter : 'OT';
    let pts = 0;
    if ((p.flags || []).includes('touchdown')) pts = 6;
    if (p.playType === 'PAT Good') pts = 1;
    if (p.playType === 'FG') pts = 3;
    if (!pts) return;
    const side = p.scoringTeam || p.possession; if (side === 'home') homeByQ[q] += pts; else awayByQ[q] += pts;
  });
  const homeCells = quarters.map(q=>`<td>${homeByQ[q] || 0}</td>`).join('');
  const awayCells = quarters.map(q=>`<td>${awayByQ[q] || 0}</td>`).join('');
  return `<table class="live-table box-table"><thead><tr><th>Team</th>${quarters.map(q=>`<th>${q}</th>`).join('')}<th>F</th></tr></thead><tbody><tr><td>${game.homeName}</td>${homeCells}<td><strong>${game.homeScore}</strong></td></tr><tr><td>${game.awayName}</td>${awayCells}<td><strong>${game.awayScore}</strong></td></tr></tbody></table><p class="table-note">Box score uses entered scoring plays. Manually adjusted scores may only appear in the final column.</p>`;
}


function renderScoringSummary(game) {
  const scoring = (game.plays || []).slice().reverse().filter(p => Number(p.points || 0) > 0);
  if (!scoring.length) return "No scoring plays yet.";
  let home = 0, away = 0;
  return scoring.map(p => {
    if ((p.scoringTeam || p.possession) === "home") home += Number(p.points || 0); else away += Number(p.points || 0);
    const teamName = (p.scoringTeam || p.possession) === "home" ? game.homeName : game.awayName;
    let text = p.playType;
    if (p.playType === "Rush TD") text = `${p.player || "#?"} rushing TD`;
    if (p.playType === "Pass TD") text = `${p.player || "#?"} TD pass to ${p.secondaryPlayer || "#?"}`;
    if (p.playType === "FG Good") text = `${p.player || "Kicker"} field goal`;
    if (p.playType === "PAT Good") text = `PAT good`;
    return `<div class="play-item"><strong>${p.quarter} ${p.clock}</strong> — ${teamName}: ${text} (${p.points} pts)<br><small>${game.homeName} ${home}, ${game.awayName} ${away}</small></div>`;
  }).join("");
}

async function renderLivePage() {
  let game = await hydrateGameFromSchedule(getGame());
  game = await ensureSiteLogoForGame(game);
  setText("homeName", game.homeName);
  setText("awayName", game.awayName);
  setLogo("homeLogo", game.homeLogo);
  setLogo("awayLogo", game.awayLogo);
  setText("leftEndzoneText", shortTeamName(game.homeName) === "EVG" ? "EVG" : "OPP");
  setText("rightEndzoneText", shortTeamName(game.awayName) === "EVG" ? "EVG" : "OPP");
  setText("leftFieldLabel", `${shortTeamName(game.homeName)} Goal`);
  setText("rightFieldLabel", `${shortTeamName(game.awayName)} Goal`);
  syncScoreFromPlays(game);
  setText("homeScore", game.homeScore);
  setText("awayScore", game.awayScore);
  const isFinal = !!game.final || /final/i.test(getQueryParam("status"));
  const status = isFinal ? "FINAL" : game.started ? "LIVE" : "PREGAME";
  setText("gameStatus", status);
  setText("quarter", game.quarter);
  setText("clock", game.clock);
  setText("downDistance", `${game.down} & ${game.distance}`);
  setText("ballSpot", `Ball on ${ballSpotText(game)}`);

  document.getElementById("homePossession")?.classList.toggle("show", game.possession === "home");
  document.getElementById("awayPossession")?.classList.toggle("show", game.possession === "away");
  document.getElementById("homeTeamBox")?.classList.toggle("has-ball", game.possession === "home");
  document.getElementById("awayTeamBox")?.classList.toggle("has-ball", game.possession === "away");
  moveBallMarker(game);
  renderBigPlayBanner(game);

  const stats = calculateStats(game.plays);
  setText("totalYards", stats.teams.home.totalYards);
  setText("rushYards", stats.teams.home.rushYards);
  setText("passYards", stats.teams.home.passYards);
  setText("firstDowns", stats.teams.home.firstDowns);
  setText("turnovers", stats.teams.home.turnovers);
  setText("penalties", stats.teams.home.penalties);
  const teamStatsBox = document.getElementById("teamStatsTable");
  if (teamStatsBox) teamStatsBox.innerHTML = renderTeamStatsTable(game, stats);
  const boxScoreBox = document.getElementById("boxScoreTable");
  if (boxScoreBox) boxScoreBox.innerHTML = renderBoxScore(game);
  const scoringBox = document.getElementById("scoringSummary");
  if (scoringBox) scoringBox.innerHTML = renderScoringSummary(game);

  const drive = currentDrivePlays(game.plays).reverse();
  document.getElementById("driveSummary").innerHTML = drive.length
    ? drive.map(p => p.playType === "Drive Start"
        ? `<div class="play-item"><strong>Drive Start</strong> — ${p.player} at ${p.ballTeam} ${p.yardLine}</div>`
        : `<div class="play-item"><strong>${p.playType}</strong> ${p.player || ""}, ${formatYards(p.yards)} yards ${defenseSummary(p)}</div>`).join("")
    : "No plays entered yet.";

  document.getElementById("playFeed").innerHTML = game.plays.length
    ? game.plays.map(p => `<div class="play-item">${describePlay(p, game)}</div>`).join("")
    : "No plays yet.";

  const playerTabs = document.getElementById("playerTeamTabs");
  if (playerTabs) playerTabs.innerHTML = renderPlayerTeamTabs(game);
  const activeTeam = window.livePlayerTeam || "home";
  const passingBox = document.getElementById("passingStats"); if (passingBox) passingBox.innerHTML = renderPassingStats(stats, activeTeam);
  const rushingBox = document.getElementById("rushingStats"); if (rushingBox) rushingBox.innerHTML = renderRushingStats(stats, activeTeam);
  const receivingBox = document.getElementById("receivingStats"); if (receivingBox) receivingBox.innerHTML = renderReceivingStats(stats, activeTeam);
  const defenseBox = document.getElementById("defenseLeaders"); if (defenseBox) defenseBox.innerHTML = renderDefenseLeaders(stats.defense, activeTeam);
}

function setPlayerStatsTeam(side) {
  window.livePlayerTeam = side;
  renderLivePage();
}

function renderPlayerTeamTabs(game) {
  const active = window.livePlayerTeam || "home";
  return `<div class="team-toggle"><button class="${active === "home" ? "active" : ""}" onclick="setPlayerStatsTeam('home')">${game.homeName}</button><button class="${active === "away" ? "active" : ""}" onclick="setPlayerStatsTeam('away')">${game.awayName}</button></div>`;
}


function renderBigPlayBanner(game) {
  const banner = document.getElementById("bigPlayBanner");
  if (!banner) return;
  const p = (game.plays || []).find(x => x.playType !== "Drive Start");
  if (!p) { banner.className = "big-play-banner"; banner.textContent = ""; return; }
  const flags = p.flags || [];
  let label = "";
  if (flags.includes("touchdown") || ["Rush TD", "Pass TD"].includes(p.playType)) label = "TOUCHDOWN";
  else if (p.playType === "Interception" || (p.defense || {}).interception) label = "INTERCEPTION";
  else if (p.playType === "Fumble Lost" || (p.defense || {}).recovery) label = "FUMBLE RECOVERY";
  else if (p.playType === "Sack" || (p.defense || {}).sack) label = "SACK";
  if (!label) { banner.className = "big-play-banner"; banner.textContent = ""; return; }
  const team = p.scoringTeam ? (p.scoringTeam === "home" ? game.homeName : game.awayName) : (p.possession === "home" ? game.homeName : game.awayName);
  banner.textContent = `${label} — ${team}`;
  banner.className = "big-play-banner show";
}

function moveBallMarker(game) {
  const abs = absoluteFieldPosition(game.ballTeam, game.yardLine);
  const left = Math.max(4, Math.min(96, abs));
  const marker = document.getElementById("ballMarker");
  if (marker) marker.style.left = `${left}%`;
  const los = document.getElementById("lineOfScrimmage");
  if (los) los.style.left = `${left}%`;
  const firstDown = document.getElementById("firstDownLine");
  if (firstDown) {
    const direction = game.possession === "home" ? 1 : -1;
    const target = Math.max(10, Math.min(90, abs + direction * Number(game.distance || 10)));
    firstDown.style.left = `${target}%`;
  }
}

function currentDrivePlays(plays) {
  const list = [];
  for (const p of plays || []) {
    list.push(p);
    if (p.playType === "Drive Start") break;
    if (list.length >= 10) break;
  }
  return list;
}

function defenseSummary(p) {
  const d = p.defense || {};
  const bits = [];
  if (d.tackler) bits.push(`Tackle: ${d.tackler}`);
  if (d.assist) bits.push(`Assist: ${d.assist}`);
  if (d.forcedFumble) bits.push(`FF: ${d.forcedFumble}`);
  if (d.recovery) bits.push(`FR: ${d.recovery}`);
  if (d.interception) bits.push(`INT: ${d.interception}`);
  if (d.pbu) bits.push(`PBU: ${d.pbu}`);
  if (d.tfl) bits.push(`TFL: ${d.tfl}`);
  if (d.sack) bits.push(`Sack: ${d.sack}`);
  return bits.length ? ` • ${bits.join(" • ")}` : "";
}

function calculateStats(plays) {
  const blankTeam = () => ({ firstDowns:0, rushes:0, rushYards:0, passAtt:0, passComp:0, passYards:0, totalYards:0, touchdowns:0, turnovers:0, penalties:0, plays:0, sacksAllowed:0 });
  const stats = { players: {}, passing:{}, rushing:{}, receiving:{}, defense:{}, teams:{ home: blankTeam(), away: blankTeam() } };
  (plays || []).forEach(p => {
    if (p.playType === "Drive Start") return;
    const side = p.possession === "away" ? "away" : "home";
    const team = stats.teams[side];
    const player = cleanPlayerLabel(p.player) || "#?";
    const secondary = cleanPlayerLabel(p.secondaryPlayer) || "";
    const yards = Number(p.yards || 0);
    const type = p.playType;
    const flags = p.flags || [];
    if (!["Timeout", "Penalty", "PAT Good", "PAT Miss"].includes(type)) team.plays++;

    if (["Run", "Rush TD"].includes(type)) {
      team.rushes++; team.rushYards += yards;
      const r = ensureStat(stats.rushing, player, { team: side, carries:0, yards:0, td:0 });
      r.carries++; r.yards += yards; if (type === "Rush TD" || flags.includes("touchdown")) r.td++;
    }
    if (["Pass Complete", "Pass TD", "Incomplete", "Interception"].includes(type)) {
      const qb = ensureStat(stats.passing, player, { team: side, att:0, comp:0, yards:0, td:0, int:0 });
      qb.att++;
      team.passAtt++;
      if (["Pass Complete", "Pass TD"].includes(type)) { qb.comp++; team.passComp++; qb.yards += yards; team.passYards += yards; }
      if (type === "Pass TD" || (flags.includes("touchdown") && ["Pass Complete"].includes(type))) qb.td++;
      if (type === "Interception" || p.defense?.interception) qb.int++;
      if (secondary && ["Pass Complete", "Pass TD"].includes(type)) {
        const rec = ensureStat(stats.receiving, secondary, { team: side, rec:0, yards:0, td:0 });
        rec.rec++; rec.yards += yards; if (type === "Pass TD" || flags.includes("touchdown")) rec.td++;
      }
    }
    if (type === "Sack") {
      team.rushYards += yards; team.sacksAllowed++;
      const qb = ensureStat(stats.rushing, player, { team: side, carries:0, yards:0, td:0 });
      qb.carries++; qb.yards += yards;
    }
    if (flags.includes("firstDown") || yards >= Number(p.distance || 99)) team.firstDowns++;
    if (p.points === 6) team.touchdowns++;
    if (flags.includes("turnover") || type === "Turnover" || type === "Interception" || type === "Fumble Lost" || p.defense?.interception || p.defense?.recovery) team.turnovers++;
    if (flags.includes("penalty") || type === "Penalty") team.penalties++;

    const d = p.defense || {};
    const defenseSide = side === "home" ? "away" : "home";
    addDef(stats.defense, d.tackler, "tackles", 1, defenseSide);
    addDef(stats.defense, d.assist, "assists", 1, defenseSide);
    addDef(stats.defense, d.forcedFumble, "forcedFumbles", 1, defenseSide);
    addDef(stats.defense, d.recovery, "recoveries", 1, defenseSide);
    addDef(stats.defense, d.interception, "interceptions", 1, defenseSide);
    addDef(stats.defense, d.pbu, "pbu", 1, defenseSide);
    addDef(stats.defense, d.tfl, "tfl", 1, defenseSide);
    addDef(stats.defense, d.sack, "sacks", 1, defenseSide);
  });
  ["home","away"].forEach(side => { stats.teams[side].totalYards = stats.teams[side].rushYards + stats.teams[side].passYards; });
  stats.totalYards = stats.teams.home.totalYards;
  stats.rushYards = stats.teams.home.rushYards;
  stats.passYards = stats.teams.home.passYards;
  stats.firstDowns = stats.teams.home.firstDowns;
  stats.turnovers = stats.teams.home.turnovers;
  stats.penalties = stats.teams.home.penalties;
  return stats;
}
function ensureStat(obj, name, base) {
  if (!obj[name]) obj[name] = { ...base };
  return obj[name];
}

function addDef(obj, name, key, amount, team) {
  if (!name) return;
  if (!obj[name]) obj[name] = { team, tackles: 0, assists: 0, forcedFumbles: 0, recoveries: 0, interceptions: 0, pbu: 0, tfl: 0, sacks: 0 };
  if (!obj[name].team) obj[name].team = team;
  obj[name][key] += amount;
}

function statsTable(headers, rows) {
  if (!rows.length) return "No stats yet.";
  return `<table class="live-table"><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}
function renderPassingStats(stats, side = "home") {
  const rows = Object.entries(stats.passing).filter(([,s]) => s.team === side).sort((a,b)=>b[1].yards-a[1].yards).map(([name,s])=>`<tr><td>${name}</td><td>${s.comp}/${s.att}</td><td>${s.yards}</td><td>${s.td}</td><td>${s.int}</td></tr>`);
  return statsTable(["Player","C/A","Yds","TD","INT"], rows);
}
function renderRushingStats(stats, side = "home") {
  const rows = Object.entries(stats.rushing).filter(([,s]) => s.team === side).sort((a,b)=>b[1].yards-a[1].yards).map(([name,s])=>`<tr><td>${name}</td><td>${s.carries}</td><td>${s.yards}</td><td>${s.td}</td></tr>`);
  return statsTable(["Player","Car","Yds","TD"], rows);
}
function renderReceivingStats(stats, side = "home") {
  const rows = Object.entries(stats.receiving).filter(([,s]) => s.team === side).sort((a,b)=>b[1].yards-a[1].yards).map(([name,s])=>`<tr><td>${name}</td><td>${s.rec}</td><td>${s.yards}</td><td>${s.td}</td></tr>`);
  return statsTable(["Player","Rec","Yds","TD"], rows);
}
function renderDefenseLeaders(defense, side = "home") {
  const rows = Object.entries(defense).filter(([,s]) => s.team === side).sort((a,b) => (b[1].tackles + b[1].assists + b[1].interceptions + b[1].recoveries + b[1].sacks) - (a[1].tackles + a[1].assists + a[1].interceptions + a[1].recoveries + a[1].sacks));
  if (!rows.length) return "No defensive stats yet.";
  return statsTable(["Player","TKL","AST","TFL","SACK","FF","FR","INT","PBU"], rows.map(([name,s]) => `<tr><td>${name}</td><td>${s.tackles}</td><td>${s.assists}</td><td>${s.tfl}</td><td>${s.sacks}</td><td>${s.forcedFumbles}</td><td>${s.recoveries}</td><td>${s.interceptions}</td><td>${s.pbu}</td></tr>`));
}
function renderPlayerLeaders(players) { return ""; }

function formatYards(yards) { return yards > 0 ? `+${yards}` : String(yards); }
function setText(id, value) { const el = document.getElementById(id); if (el) el.textContent = value; }
function setLogo(id, url) {
  const img = document.getElementById(id);
  if (!img) return;
  if (url) {
    img.onload = () => { img.style.display = "block"; img.parentElement?.classList.add("has-logo"); };
    img.onerror = () => { img.style.display = "none"; img.parentElement?.classList.remove("has-logo"); };
    img.src = url;
  } else {
    img.removeAttribute("src");
    img.style.display = "none";
    img.parentElement?.classList.remove("has-logo");
  }
}

try { clearOldPracticeData(); } catch(e) {}

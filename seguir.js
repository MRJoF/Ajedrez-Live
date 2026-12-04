// Seguir una partida de Lichess y mostrarla como Live Activity (ActivitySmith).
// Lo corre GitHub Actions; no necesita instalar nada (usa el fetch de Node 18+).
//
// Variables: ACTIVITYSMITH_API_KEY, ROUND, GAME.  DRYRUN=1 solo imprime, no envía.

const KEY = process.env.ACTIVITYSMITH_API_KEY;
let ROUND = process.env.ROUND;
let GAME = process.env.GAME;
const AVISOS = (process.env.AVISOS || "tablero").toLowerCase(); // tablero | importantes | todas | final | ninguna
const AUTO_MUNDIAL = process.env.AUTO_MUNDIAL === "1";
const WC_TOUR = "qfkdt8mn";
const DRY = process.env.DRYRUN === "1";
const APP_NAME = "Ajedrez App";
const MAX_MS = 345 * 60e3; // GitHub corta a las 6 h; cerramos antes con calma.
const AS = "https://activitysmith.com/api/";
const LI = "https://lichess.org/api/";

if ((!ROUND || !GAME) && !AUTO_MUNDIAL) { console.error("Faltan ROUND o GAME"); process.exit(1); }
if (!KEY && !DRY) { console.error("Falta el secreto ACTIVITYSMITH_API_KEY"); process.exit(1); }

// ---------- utilidades ----------
const ES = { K: "R", Q: "D", R: "T", B: "A", N: "C" };
const esSan = s => (s || "").replace(/[KQRBN]/g, c => ES[c]);
const shortName = n => !n ? "?" : n.split(",")[0].replace(/\s+[A-Z]\.?$/, "").trim();
const esRound = n => (n || "").replace(/^Game/i, "Partida").replace(/^Round/i, "Ronda");
const sleep = ms => new Promise(r => setTimeout(r, ms));
let appUrl = "";
function setAppUrl() { appUrl = "scriptable:///run/" + encodeURIComponent(APP_NAME) + "?round=" + ROUND + "&game=" + GAME; }

function headers(p) { const h = {}; p.replace(/^\[(\w+) "([^"]*)"\]/gm, (_, k, v) => { h[k] = v; }); return h; }
function parse(p) {
  const h = headers(p);
  const body = p.replace(/^\[\w+ "[^"]*"\]\s*$/gm, "");
  const clkRaw = [...body.matchAll(/%clk (\d+):(\d+):(\d+)/g)];
  const clocks = clkRaw.map(m => +m[1] ? `${+m[1]}:${m[2]}:${m[3]}` : `${+m[2]}:${m[3]}`);
  const secs = clkRaw.map(m => +m[1] * 3600 + +m[2] * 60 + +m[3]);
  const evals = [...body.matchAll(/%eval ([#\-\d.]+)/g)].map(m => m[1]);
  const moves = body.replace(/\{[^}]*\}/g, " ").replace(/\([^)]*\)/g, " ").replace(/\d+\.(\.\.)?/g, " ")
    .replace(/(1-0|0-1|1\/2-1\/2|\*)\s*$/, " ").trim().split(/\s+/).filter(Boolean);
  return { h, moves, clocks, secs, ev: evals.length ? evals[evals.length - 1] : null };
}
function evText(e) {
  if (!e) return "–";
  if (e[0] === "#") return "Mate " + e.replace(/[#-]/g, "");
  const v = +e; return (v > 0 ? "+" : "") + v.toFixed(1);
}
function resultText(r, w, b) {
  if (r === "1-0") return "Ganó " + w;
  if (r === "0-1") return "Ganó " + b;
  if (r === "1/2-1/2") return "Tablas";
  return null;
}

// ---------- ActivitySmith ----------
async function as(path, body, method = "POST") {
  if (DRY) { console.log("[DRY]", method, path, JSON.stringify(body)); return { activity_id: "dry", notification_id: "dry-notif" }; }
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(AS + path, {
        method,
        headers: { Authorization: "Bearer " + KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const t = await r.text();
      if (r.ok) { try { return JSON.parse(t); } catch { return {}; } }
      console.error("ActivitySmith", path, r.status, t.slice(0, 300));
      if (r.status < 500 && r.status !== 429) return null;
    } catch (e) { console.error("ActivitySmith error", e.message); }
    await sleep(2000 * (i + 1));
  }
  return null;
}

// ---------- estado de la partida ----------
let meta = null;           // nombres, torneo, ronda
let activityId = null;
let lastKey = "";
let finished = false;

function content(g) {
  const w = shortName(g.h.White), b = shortName(g.h.Black);
  const n = g.moves.length;
  const last = n ? `${Math.ceil(n / 2)}${n % 2 ? "." : "…"} ${esSan(g.moves[n - 1])}` : "—";
  const res = resultText(g.h.Result, w, b);
  const wc = g.clocks.filter((_, i) => i % 2 === 0).pop() || "–";
  const bc = g.clocks.filter((_, i) => i % 2 === 1).pop() || "–";
  const turn = n % 2 === 0 ? w : b;
  // Cronómetro: el tiempo del que tiene el turno es el que marcó su reloj en su última jugada.
  const wS = g.secs.filter((_, i) => i % 2 === 0).pop(), bS = g.secs.filter((_, i) => i % 2 === 1).pop();
  const remTurn = n % 2 === 0 ? wS : bS;
  const evT = evText(g.ev);
  if (remTurn != null) {
    const other = n % 2 === 0 ? `${b} ${bc}` : `${w} ${wc}`;
    return {
      title: `${w} – ${b}`,
      subtitle: res ? `${res} · ${last} · ${w} ${wc} · ${b} ${bc}` : n ? `${last} · Piensa ${turn} · ${other}${evT !== "–" ? " · " + evT : ""}` : `${meta.round} · Por empezar`,
      type: "timer",
      duration_seconds: Math.max(1, remTurn),
      counts_down: true,
      is_running: !res && n > 0,
      icon: { symbol: "crown.fill" },
      color: "yellow",
      _metrics: [{ value: last }, { value: wc }, { value: bc }, { value: evT }],
    };
  }
  return {
    title: `${w} – ${b}`,
    subtitle: res ? `${res} · ${meta.round}` : n ? `${meta.round} · Piensa ${turn}` : `${meta.round} · Por empezar`,
    type: "stats",
    icon: { symbol: "crown.fill" },
    metrics: [
      { label: "Jugada", value: last },
      { label: "♔ " + w, value: wc },
      { label: "♚ " + b, value: bc },
      { label: "Motor", value: evT },
    ],
  };
}
// Los textos de las notificaciones usan estos 4 datos, sea cual sea el tipo de Live Activity.
const M = cs => cs.metrics || cs._metrics;
const clean = cs => { const c = { ...cs }; delete c._metrics; return c; };
const action = () => ({ title: "Ver tablero", type: "open_url", url: appUrl });

// ---------- notificaciones con el tablero ----------
let prevEval = null;
function evNum(e) { if (!e) return null; if (e[0] === "#") return e.includes("-") ? -20 : 20; return +e; }
function isImportant(san, ev) {
  if (/[x+#=]/.test(san)) return true;
  const v = evNum(ev);
  if (v != null && prevEval != null && Math.abs(v - prevEval) >= 1) return true;
  return false;
}
async function boardImage() {
  try {
    const d = await (await fetch(LI + "broadcast/-/-/" + ROUND)).json();
    const g = (d.games || []).find(x => x.id === GAME);
    if (!g || !g.fen) return null;
    const q = new URLSearchParams({ fen: g.fen, color: "white", theme: "brown", piece: "cburnett" });
    if (g.lastMove) q.set("lastMove", g.lastMove);
    return "https://lichess1.org/export/fen.gif?" + q.toString();
  } catch (e) { return null; }
}
// Tablero en vivo: una sola notificación que se reemplaza en silencio con cada jugada.
let boardNotifId = null;
async function liveBoard(title, message) {
  const img = await boardImage();
  const body = { title, message, subtitle: meta.tour + (meta.round ? " · " + meta.round : ""), redirection: appUrl };
  if (img) { body.media = img; body.icon = img; }
  if (!boardNotifId) {
    const r = await as("push-notification", { ...body, tags: ["ajedrez", "tablero"], interruption_level: "passive" });
    boardNotifId = r && r.notification_id;
  } else {
    await as("push-notification/" + boardNotifId, body, "PUT");
  }
}
async function notify(title, message, withBoard) {
  const body = { title, message, subtitle: meta.tour + (meta.round ? " · " + meta.round : ""), redirection: appUrl, tags: ["ajedrez"] };
  if (withBoard) { const img = await boardImage(); if (img) body.media = img; }
  await as("push-notification", body);
}

async function onGame(g) {
  if (finished) return;
  const key = g.moves.length + "|" + g.h.Result + "|" + g.clocks.slice(-2).join(",");
  if (key === lastKey) return;
  const movesChanged = !lastKey || lastKey.split("|")[0] !== String(g.moves.length) || lastKey.split("|")[1] !== g.h.Result;
  lastKey = key;
  if (!movesChanged && activityId) return; // solo cambió un reloj: no gastamos actualización
  const cs = content(g);
  const w = shortName(g.h.White), b = shortName(g.h.Black);
  console.log(new Date().toISOString(), cs.subtitle, "|", M(cs)[0].value);

  if (!activityId) {
    const r = await as("live-activity/start", { content_state: clean(cs), action: action(), sound: "chime", tags: ["ajedrez"] });
    activityId = r && r.activity_id;
    if (!activityId) { console.error("No pude iniciar la Live Activity"); process.exit(1); }
    if (AVISOS === "tablero") await liveBoard(`♟ ${M(cs)[0].value}`, `${w} ${M(cs)[1].value} · ${b} ${M(cs)[2].value} · Motor ${M(cs)[3].value}`);
  } else if (g.h.Result === "*") {
    await as("live-activity/update", { activity_id: activityId, content_state: clean(cs), action: action() });
    const n = g.moves.length, san = g.moves[n - 1] || "";
    if (n && AVISOS === "tablero") {
      await liveBoard(`♟ ${M(cs)[0].value} · ${n % 2 ? w : b}`, `${w} ${M(cs)[1].value} · ${b} ${M(cs)[2].value} · Motor ${M(cs)[3].value}`);
    } else if (n && (AVISOS === "todas" || (AVISOS === "importantes" && isImportant(san, g.ev)))) {
      const who = n % 2 ? w : b;
      await notify(`♟ ${M(cs)[0].value} · ${who}`, `${w} ${M(cs)[1].value} · ${b} ${M(cs)[2].value} · Motor ${M(cs)[3].value}`, true);
    }
  }
  { const v = evNum(g.ev); if (v != null) prevEval = v; }
  if (g.h.Result && g.h.Result !== "*") {
    finished = true;
    await as("live-activity/end", { activity_id: activityId, content_state: { ...clean(cs), is_running: false, auto_dismiss_minutes: 60 }, action: action(), sound: "bell" });
    if (AVISOS === "tablero" && boardNotifId) await liveBoard("♟ " + resultText(g.h.Result, w, b), `${w} – ${b} · ${M(cs)[0].value}`);
    if (AVISOS !== "ninguna") await notify("♟ " + resultText(g.h.Result, w, b), `${w} – ${b} · ${M(cs)[0].value}`, true);
    console.log("Partida terminada:", g.h.Result);
    process.exit(0);
  }
}

// ---------- stream de Lichess ----------
async function follow() {
  const started = Date.now();
  let backoff = 2000;
  while (!finished && Date.now() - started < MAX_MS) {
    try {
      const res = await fetch(LI + "stream/broadcast/round/" + ROUND + ".pgn");
      if (res.status === 429) { console.log("Lichess pide pausa"); await sleep(65000); continue; }
      if (!res.ok) throw new Error("HTTP " + res.status);
      backoff = 2000;
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n\n")) >= 0) {
          const piece = buf.slice(0, i).trim(); buf = buf.slice(i + 3);
          if (!piece) continue;
          const g = parse(piece);
          const site = (g.h.GameURL || g.h.Site || "");
          if (site.endsWith("/" + GAME)) await onGame(g);
        }
        if (Date.now() - started > MAX_MS) break;
      }
      console.log("El stream se cerró; me reconecto…");
    } catch (e) {
      console.log("Stream:", e.message, "— reintento en", backoff / 1000, "s");
    }
    await sleep(backoff); backoff = Math.min(backoff * 2, 60000);
  }
  if (!finished && activityId) {
    await as("live-activity/end", { activity_id: activityId, content_state: { title: "Seguimiento terminado", subtitle: "Se cumplió el tiempo máximo", type: "stats", metrics: [{ label: "Info", value: "Vuelve a tocar 📲 en la app" }], auto_dismiss_minutes: 10 } });
  }
}

// Si GitHub cancela (cambiaste de partida o tocaste Detener), cerramos la Live Activity.
let stopping = false;
async function stop(sig) {
  if (stopping) return; stopping = true;
  console.log("Detenido por", sig);
  if (boardNotifId && !finished) await as("push-notification/" + boardNotifId + "/dismiss", {});
  if (activityId && !finished) {
    await as("live-activity/end", { activity_id: activityId, content_state: { title: "Seguimiento detenido", subtitle: meta ? meta.tour : "", type: "stats", metrics: [{ label: "Info", value: "Cambiaste de partida o lo detuviste" }], auto_dismiss_minutes: 1 } });
  }
  process.exit(0);
}
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

async function pickMundial() {
  const t = await (await fetch(LI + "broadcast/" + WC_TOUR)).json();
  const now = Date.now();
  const r = (t.rounds || []).find(x => !x.finished && x.startsAt > now - 3 * 3600e3 && x.startsAt < now + 3 * 3600e3);
  if (!r) return false;
  for (let i = 0; i < 40; i++) {   // espera hasta ~20 min a que publiquen la partida
    const d = await (await fetch(LI + "broadcast/-/-/" + r.id)).json();
    if (d.games && d.games.length) { ROUND = r.id; GAME = d.games[0].id; return true; }
    await sleep(30000);
  }
  return false;
}

(async () => {
  if (AUTO_MUNDIAL) {
    const ok = await pickMundial().catch(() => false);
    if (!ok) { console.log("Hoy no hay partida del Mundial; no hago nada."); process.exit(0); }
  }
  setAppUrl();
  try {
    const r = await fetch(LI + "broadcast/-/-/" + ROUND);
    const d = await r.json();
    meta = { tour: d.tour?.name || "Ajedrez", round: esRound(d.round?.name || "") };
  } catch (e) { meta = { tour: "Ajedrez", round: "" }; }
  console.log("Siguiendo", meta.tour, meta.round, "partida", GAME);
  await follow();
})();

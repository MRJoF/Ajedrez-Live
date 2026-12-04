// Seguir una partida de Lichess y mostrarla como Live Activity (ActivitySmith).
// Lo corre GitHub Actions; no necesita instalar nada (usa el fetch de Node 18+).
//
// Variables: ACTIVITYSMITH_API_KEY, ROUND, GAME.  DRYRUN=1 solo imprime, no envía.

const KEY = process.env.ACTIVITYSMITH_API_KEY;
const ROUND = process.env.ROUND;
const GAME = process.env.GAME;
const DRY = process.env.DRYRUN === "1";
const APP_NAME = "Ajedrez App";
const MAX_MS = 345 * 60e3; // GitHub corta a las 6 h; cerramos antes con calma.
const AS = "https://activitysmith.com/api/";
const LI = "https://lichess.org/api/";

if (!ROUND || !GAME) { console.error("Faltan ROUND o GAME"); process.exit(1); }
if (!KEY && !DRY) { console.error("Falta el secreto ACTIVITYSMITH_API_KEY"); process.exit(1); }

// ---------- utilidades ----------
const ES = { K: "R", Q: "D", R: "T", B: "A", N: "C" };
const esSan = s => (s || "").replace(/[KQRBN]/g, c => ES[c]);
const shortName = n => !n ? "?" : n.split(",")[0].replace(/\s+[A-Z]\.?$/, "").trim();
const esRound = n => (n || "").replace(/^Game/i, "Partida").replace(/^Round/i, "Ronda");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const appUrl = "scriptable:///run/" + encodeURIComponent(APP_NAME) + "?round=" + ROUND + "&game=" + GAME;

function headers(p) { const h = {}; p.replace(/^\[(\w+) "([^"]*)"\]/gm, (_, k, v) => { h[k] = v; }); return h; }
function parse(p) {
  const h = headers(p);
  const body = p.replace(/^\[\w+ "[^"]*"\]\s*$/gm, "");
  const clocks = [...body.matchAll(/%clk (\d+):(\d+):(\d+)/g)].map(m => +m[1] ? `${+m[1]}:${m[2]}:${m[3]}` : `${+m[2]}:${m[3]}`);
  const evals = [...body.matchAll(/%eval ([#\-\d.]+)/g)].map(m => m[1]);
  const moves = body.replace(/\{[^}]*\}/g, " ").replace(/\([^)]*\)/g, " ").replace(/\d+\.(\.\.)?/g, " ")
    .replace(/(1-0|0-1|1\/2-1\/2|\*)\s*$/, " ").trim().split(/\s+/).filter(Boolean);
  return { h, moves, clocks, ev: evals.length ? evals[evals.length - 1] : null };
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
async function as(path, body) {
  if (DRY) { console.log("[DRY]", path, JSON.stringify(body)); return { activity_id: "dry" }; }
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(AS + path, {
        method: "POST",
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
  return {
    title: `${w} – ${b}`,
    subtitle: res ? `${res} · ${meta.round}` : n ? `${meta.round} · Piensa ${turn}` : `${meta.round} · Por empezar`,
    type: "stats",
    icon: { symbol: "crown.fill" },
    metrics: [
      { label: "Jugada", value: last },
      { label: "♔ " + w, value: wc },
      { label: "♚ " + b, value: bc },
      { label: "Motor", value: evText(g.ev) },
    ],
  };
}
const action = { title: "Ver tablero", type: "open_url", url: appUrl };

async function onGame(g) {
  if (finished) return;
  const key = g.moves.length + "|" + g.h.Result + "|" + g.clocks.slice(-2).join(",");
  if (key === lastKey) return;
  const movesChanged = !lastKey || lastKey.split("|")[0] !== String(g.moves.length) || lastKey.split("|")[1] !== g.h.Result;
  lastKey = key;
  if (!movesChanged && activityId) return; // solo cambió un reloj: no gastamos actualización
  const cs = content(g);
  const w = shortName(g.h.White), b = shortName(g.h.Black);
  console.log(new Date().toISOString(), cs.subtitle, "|", cs.metrics[0].value);

  if (!activityId) {
    const r = await as("live-activity/start", { content_state: cs, action, sound: "chime", tags: ["ajedrez"] });
    activityId = r && r.activity_id;
    if (!activityId) { console.error("No pude iniciar la Live Activity"); process.exit(1); }
  } else if (g.h.Result === "*") {
    await as("live-activity/update", { activity_id: activityId, content_state: cs, action });
  }
  if (g.h.Result && g.h.Result !== "*") {
    finished = true;
    await as("live-activity/end", { activity_id: activityId, content_state: { ...cs, auto_dismiss_minutes: 60 }, action, sound: "bell" });
    await as("push-notification", { title: "♟ " + resultText(g.h.Result, w, b), message: `${w} – ${b} · ${meta.tour}` });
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
  if (activityId && !finished) {
    await as("live-activity/end", { activity_id: activityId, content_state: { title: "Seguimiento detenido", subtitle: meta ? meta.tour : "", type: "stats", metrics: [{ label: "Info", value: "Cambiaste de partida o lo detuviste" }], auto_dismiss_minutes: 1 } });
  }
  process.exit(0);
}
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));

(async () => {
  try {
    const r = await fetch(LI + "broadcast/-/-/" + ROUND);
    const d = await r.json();
    meta = { tour: d.tour?.name || "Ajedrez", round: esRound(d.round?.name || "") };
  } catch (e) { meta = { tour: "Ajedrez", round: "" }; }
  console.log("Siguiendo", meta.tour, meta.round, "partida", GAME);
  await follow();
})();

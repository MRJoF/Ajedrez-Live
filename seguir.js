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
const DISENO = (process.env.DISENO || "marcador").toLowerCase(); // marcador | cronometro
const DRY = process.env.DRYRUN === "1";
const APP_NAME = "Ajedrez App";
const MAX_MS = 345 * 60e3; // GitHub corta a las 6 h; cerramos antes con calma.
const AS = "https://activitysmith.com/api/";
const LI = "https://lichess.org/api/";

if ((!ROUND || !GAME) && !AUTO_MUNDIAL) { console.error("Faltan ROUND o GAME"); process.exit(1); }
if (!KEY && !DRY) { console.error("Falta el secreto ACTIVITYSMITH_API_KEY"); process.exit(1); }

// ---------- motor propio (Stockfish instalado en GitHub) ----------
const { spawn } = require("child_process");
const fs = require("fs");
let SF = null, sfBuf = "", sfWait = null;
for (const p of ["/usr/games/stockfish", "/usr/bin/stockfish"]) if (fs.existsSync(p)) {
  SF = spawn(p); SF.stdin.write("uci\nsetoption name Threads value 2\nsetoption name Hash value 64\n");
  SF.stdout.on("data", d => { sfBuf += d; let i; while ((i = sfBuf.indexOf("\n")) >= 0) { const l = sfBuf.slice(0, i); sfBuf = sfBuf.slice(i + 1); if (sfWait) sfWait(l); } });
  SF.on("error", () => { SF = null; });
  break;
}
// Evalúa una posición (FEN) y devuelve el formato de Lichess: "0.35" o "#-3" (desde las blancas).
function sfEval(fen, ms = 1500) {
  return new Promise(res => {
    if (!SF || !fen) return res(null);
    let score = null; const black = fen.split(" ")[1] === "b";
    const t = setTimeout(() => { sfWait = null; res(null); }, ms + 3000);
    sfWait = l => {
      const m = l.match(/score (cp|mate) (-?\d+)/);
      if (m) score = m;
      if (l.startsWith("bestmove")) {
        clearTimeout(t); sfWait = null;
        if (!score) return res(null);
        let v = +score[2]; if (black) v = -v;
        const best = l.split(" ")[1];
        res({ ev: score[1] === "mate" ? "#" + v : (v / 100).toFixed(2), best: best && best !== "(none)" ? best : null });
      }
    };
    SF.stdin.write(`position fen ${fen}\ngo movetime ${ms}\n`);
  });
}
async function currentPos() {
  try { const d = await (await fetch(LI + "broadcast/-/-/" + ROUND)).json(); const g = (d.games || []).find(x => x.id === GAME); return g ? { fen: g.fen, lastMove: g.lastMove } : null; } catch (e) { return null; }
}
// "e1g1" en la posición dada → "enroque corto", "alfil a e2", "caballo captura en d5"…
function uciWords(fen, uci) {
  if (!fen || !uci) return "";
  const rows = fen.split(" ")[0].split("/"), at = sq => {
    const r = rows[8 - +sq[1]] || "", col = "abcdefgh".indexOf(sq[0]); let c = 0;
    for (const ch of r) { if (/\d/.test(ch)) c += +ch; else { if (c === col) return ch; c++; } }
    return null;
  };
  const p = (at(uci.slice(0, 2)) || "").toUpperCase(), cap = at(uci.slice(2, 4));
  if (p === "K" && Math.abs("abcdefgh".indexOf(uci[0]) - "abcdefgh".indexOf(uci[2])) === 2) return uci[2] === "g" ? "enroque corto" : "enroque largo";
  const names = { K: "rey", Q: "dama", R: "torre", B: "alfil", N: "caballo", P: "peón" };
  return (names[p] || "pieza") + (cap ? " captura en " : " a ") + uci.slice(2, 4) + (uci[4] ? " y corona " + names[uci[4].toUpperCase()] : "");
}
// Barra "de vida" tipo juego de peleas: ♔▰▰▰▰▱▱▱▱♚ (lleno = ventaja de las blancas)
function fightBar(e, w, b) {
  const v = evN(e);
  if (v == null) return { bar: "♔▱▱▱▱▱▱▱▱♚", txt: "Ventaja · calculando" };
  const p = 1 / (1 + Math.pow(10, -v / 4));                // probabilidad aproximada de las blancas
  const k = Math.max(0, Math.min(8, Math.round(p * 8)));
  const a = Math.abs(v), lead = v > 0 ? w : b;
  const txt = a < 0.3 ? "Ventaja · pareja" : a < 1 ? "Ventaja · leve " + lead : a < 2.5 ? "Ventaja · " + lead : a < 5 ? "Ventaja · gana " + lead : "Ventaja · ganado " + lead;
  return { bar: "♔" + "▰".repeat(k) + "▱".repeat(8 - k) + "♚", txt };
}
// Calificación de la jugada (como en la app)
const CLS = [[0.2, "✅", "Buena"], [0.5, "👍", "Correcta"], [1.0, "⚠️", "Imprecisión"], [2.0, "❌", "Error"], [99, "💥", "Error grave"]];
const evN = e => !e ? null : e[0] === "#" ? (e.includes("-") ? -10 : 10) : Math.max(-10, Math.min(10, +e));
let prevPos = null; // { fen, ev, best } de la posición antes de la última jugada

// ---------- utilidades ----------
const ES = { K: "R", Q: "D", R: "T", B: "A", N: "C" };
const esSan = s => (s || "").replace(/[KQRBN]/g, c => ES[c]);
const shortName = n => !n ? "?" : n.split(",")[0].replace(/\s+[A-Z]\.?$/, "").trim();
const esRound = n => (n || "").replace(/^Game/i, "Partida").replace(/^Round/i, "Ronda");
const sleep = ms => new Promise(r => setTimeout(r, ms));
let appUrl = "";
// Enlace universal de Scriptable (https): iOS lo abre directo en Scriptable, sin pasar por otra app.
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
// Textos para novatos
const NAME = { K: "rey", Q: "dama", R: "torre", B: "alfil", N: "caballo" };
function moveWords(s) {
  if (!s) return "";
  const chk = /#/.test(s) ? ", ¡mate!" : /\+/.test(s) ? ", jaque" : "";
  if (/^O-O-O/.test(s)) return "enroque largo" + chk;
  if (/^O-O/.test(s)) return "enroque corto" + chk;
  const m = s.match(/^([KQRBN])?([a-h]?[1-8]?)(x)?([a-h][1-8])(=([QRBN]))?/);
  if (!m) return s;
  return (m[1] ? NAME[m[1]] : "peón") + (m[3] ? " captura en " : " a ") + m[4] + (m[6] ? " y corona " + NAME[m[6]] : "") + chk;
}
function evWords(e, short) {
  if (!e) return short ? "–" : "";
  if (e[0] === "#") { const neg = e.includes("-"); return (short ? "Mate " : "Mate para ") + (neg ? "negras" : "blancas"); }
  const v = +e, a = Math.abs(v), side = v > 0 ? "blancas" : "negras", S = v > 0 ? "Blancas" : "Negras";
  if (a < 0.3) return short ? "Parejo" : "Van parejos";
  if (a < 1) return short ? S + " (leve)" : "Un poco mejor " + side;
  if (a < 2.5) return short ? S : "Mejor " + side;
  if (a < 5) return short ? S + " (ganando)" : "Van ganando " + side;
  return short ? S + " (ganado)" : "Ganado para " + side;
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

// ---------- Live Activity única (stream de ActivitySmith) ----------
// Siempre es la MISMA tarjeta (clave "ajedrez"): cambiar de partida o diseño la reutiliza, no apila otra.
const STREAM = "live-activity/stream/ajedrez";
// iOS frena una Live Activity que se actualiza muy seguido; mandamos como máximo una actualización cada 90 s
// (siempre con lo más reciente). Las jugadas igual llegan al instante por la notificación del tablero.
const LA_MIN_MS = 90000;
let laLast = 0, laPending = null, laTimer = null;
async function laSend(cs, extra = {}) { laLast = Date.now(); return as(STREAM, { content_state: clean(cs), action: action(), ...extra }, "PUT"); }
function laPush(cs) {
  const wait = LA_MIN_MS - (Date.now() - laLast);
  if (wait <= 0 && !laTimer) return laSend(cs);
  laPending = cs;
  if (!laTimer) laTimer = setTimeout(() => { laTimer = null; const c = laPending; laPending = null; if (c && !finished) laSend(c); }, Math.max(0, wait));
}
async function laEnd(cs, minutes) {
  if (laTimer) { clearTimeout(laTimer); laTimer = null; laPending = null; }
  return as(STREAM, { content_state: { ...clean(cs), auto_dismiss_minutes: minutes } }, "DELETE");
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
  const mover = n % 2 ? w : b, mw = n ? moveWords(g.moves[n - 1]) : "";
  const evW = evWords(g.ev);
  if (remTurn != null && DISENO !== "marcador") {
    return {
      title: `${w} – ${b}`,
      subtitle: res ? `${res} · Última: ${mover} jugó ${mw}` : n ? `${mover} jugó ${mw} · Ahora piensa ${turn}${evW ? " · " + evW : ""}` : `${meta.round} · Por empezar`,
      type: "timer",
      duration_seconds: Math.max(1, remTurn),
      counts_down: true,
      is_running: !res && n > 0,
      icon: { symbol: "crown.fill" },
      color: "yellow",
      _metrics: [{ value: last }, { value: wc }, { value: bc }, { value: evT }],
    };
  }
  const st = g.stat, wTurn = !res && n % 2 === 0, bTurn = !res && n % 2 === 1;
  let note = "";
  if (st && st.best) note = "¡fue la mejor jugada!";
  else if (st && st.bestWas) note = "la mejor era " + st.bestWas;
  const wm = { label: "♔ " + w + (wTurn ? " · turno" : ""), value: wc }; if (wTurn) wm.color = "yellow";
  const bm = { label: "♚ " + b + (bTurn ? " · turno" : ""), value: bc }; if (bTurn) bm.color = "yellow";
  const sm = { label: "Esa jugada", value: st ? st.icon + " " + st.name : "–" };
  if (st) sm.color = st.best || st.name === "Buena" ? "green" : st.name === "Correcta" ? "lime" : st.name === "Imprecisión" ? "yellow" : st.name === "Error" ? "orange" : "red";
  return {
    title: res ? `${res === "Tablas" ? "🤝" : "🏆"} ${res}` : n ? `${mover} jugó ${mw}` : `${w} – ${b}`,
    subtitle: res ? `${w} – ${b} · ${meta.round}` : n ? `Turno de ${turn}${note ? " · " + note : ""}` : `${meta.round} · Por empezar`,
    type: "stats",
    icon: { symbol: "crown.fill" },
    metrics: [wm, bm, sm, (() => { const f = fightBar(g.ev, w, b); return { label: f.txt, value: f.bar }; })()],
  };
}
// Los textos de las notificaciones usan estos 4 datos, sea cual sea el tipo de Live Activity.
const M = cs => cs.metrics || cs._metrics;
// Textos de las notificaciones (independientes del diseño de la Live Activity)
function nText(g) {
  const w = shortName(g.h.White), b = shortName(g.h.Black), n = g.moves.length;
  const title = n ? `♟ ${n % 2 ? w : b} jugó ${moveWords(g.moves[n - 1])}` : `♟ ${w} – ${b}`;
  const st = g.stat ? ` · ${g.stat.icon} ${g.stat.name}` : "";
  const f = fightBar(g.ev, w, b);
  const message = `♔ ${w} ${wc0(g)} · ♚ ${b} ${bc0(g)}${st}\n${f.bar}  ${f.txt.replace("Ventaja · ", "")}`;
  return { title, message };
}
const wc0 = g => g.clocks.filter((_, i) => i % 2 === 0).pop() || "–";
const bc0 = g => g.clocks.filter((_, i) => i % 2 === 1).pop() || "–";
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
  g.stat = null;
  if (SF && g.h.Result === "*" && g.moves.length) {
    const pos = await currentPos();
    const r = pos && await sfEval(pos.fen);
    if (r) {
      if (!g.ev) g.ev = r.ev;
      if (prevPos && prevPos.ply === g.moves.length - 1 && pos.lastMove) {
        const whiteMoved = g.moves.length % 2 === 1, before = evN(prevPos.ev), after = evN(r.ev);
        if (prevPos.best && prevPos.best.slice(0, 4) === pos.lastMove.slice(0, 4)) g.stat = { icon: "⭐", name: "La mejor", best: true };
        else if (before != null && after != null) {
          const loss = Math.max(0, whiteMoved ? before - after : after - before), c = CLS.find(x => loss <= x[0]);
          g.stat = { icon: c[1], name: c[2], loss, bestWas: loss > 0.2 ? uciWords(prevPos.fen, prevPos.best) : "" };
        }
      }
      prevPos = { fen: pos.fen, ev: r.ev, best: r.best, ply: g.moves.length };
    }
  } else if (!g.ev && SF && g.h.Result === "*") { const pos = await currentPos(); const r = pos && await sfEval(pos.fen); if (r) g.ev = r.ev; }
  const cs = content(g);
  const w = shortName(g.h.White), b = shortName(g.h.Black);
  console.log(new Date().toISOString(), cs.subtitle, "|", M(cs)[0].value);

  if (!activityId) {
    const r = await laSend(cs, { tags: ["ajedrez"] });
    if (!r) { console.error("No pude iniciar la Live Activity"); process.exit(1); }
    activityId = "stream";
    if (AVISOS === "tablero") { const t = nText(g); await liveBoard(t.title, t.message); }
  } else if (g.h.Result === "*") {
    laPush(cs);
    const n = g.moves.length, san = g.moves[n - 1] || "";
    if (n && AVISOS === "tablero") {
      const t = nText(g); await liveBoard(t.title, t.message);
    } else if (n && (AVISOS === "todas" || (AVISOS === "importantes" && isImportant(san, g.ev)))) {
      const who = n % 2 ? w : b;
      const t = nText(g); await notify(t.title, t.message, true);
    }
  }
  { const v = evNum(g.ev); if (v != null) prevEval = v; }
  if (g.h.Result && g.h.Result !== "*") {
    finished = true;
    await laEnd({ ...cs, is_running: false }, 60);
    if (AVISOS === "tablero" && boardNotifId) await liveBoard("♟ " + resultText(g.h.Result, w, b), `${w} – ${b} · ${nText(g).title.replace("♟ ", "Última: ")}`);
    if (AVISOS !== "ninguna") await notify("♟ " + resultText(g.h.Result, w, b), `${w} – ${b} · ${nText(g).title.replace("♟ ", "Última: ")}`, true);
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
    await laEnd({ title: "Seguimiento terminado", subtitle: "Vuelve a tocar 📲 en la app", type: "stats", metrics: [{ label: "Info", value: "Tiempo máximo" }] }, 10);
  }
}

// Si GitHub cancela (cambiaste de partida o tocaste Detener), cerramos la Live Activity.
let stopping = false;
async function stop(sig) {
  if (stopping) return; stopping = true;
  console.log("Detenido por", sig);
  if (boardNotifId && !finished) await as("push-notification/" + boardNotifId + "/dismiss", {});
  if (activityId && !finished) {
    // Si se canceló porque elegiste otra partida, la nueva reutiliza la misma tarjeta; solo la cerramos si es un "Detener".
    if (process.env.KEEP_ON_STOP !== "1") await laEnd({ title: "Seguimiento detenido", subtitle: meta ? meta.tour : "", type: "stats", metrics: [{ label: "Info", value: "Detenido" }] }, 0);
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

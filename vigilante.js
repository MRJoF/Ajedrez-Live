// Vigilante de favoritos: cada minuto revisa si juega alguno de tus jugadores o torneos favoritos
// y crea una Live Activity (tarjeta) por partida, como Apple Sports con tus equipos.
// Lo corre GitHub Actions las 24 h; cada proceso dura ~5 h 50 min y el siguiente toma el relevo.
//
// Variables: ACTIVITYSMITH_API_KEY.  DRYRUN=1 solo imprime.  FAV_FILE=ruta local (para pruebas).

const fs = require("fs");
const { spawn } = require("child_process");

const KEY = process.env.ACTIVITYSMITH_API_KEY;
const DRY = process.env.DRYRUN === "1";
const REPO = process.env.GITHUB_REPOSITORY || "MRJoF/Ajedrez-Live";
const FAV_FILE = process.env.FAV_FILE || "";
const MAX_CARDS = 4;
const LIFE_MS = +(process.env.LIFE_MIN || 348) * 60e3;     // relevo antes del límite de 6 h de GitHub
const SCAN_MS = 60e3;
const LA_MIN_MS = 90e3;                                   // freno de iOS: máx. 1 actualización / 90 s por tarjeta
const APP_NAME = "Ajedrez App";
const AS = "https://activitysmith.com/api/";
const LI = "https://lichess.org/api/";
const started = Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!KEY && !DRY) { console.error("Falta el secreto ACTIVITYSMITH_API_KEY"); process.exit(1); }

// ---------- utilidades seguras ----------
async function getJSON(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "AjedrezLive" } });
    if (r.status === 429) { log("Lichess pide pausa"); await sleep(65000); return null; }
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { log("getJSON", url, e.message); return null; }
}
async function as(path, body, method = "POST") {
  if (DRY) { log("[DRY]", method, path, JSON.stringify(body).slice(0, 260)); return { ok: 1, notification_id: "dry" }; }
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(AS + path, { method, headers: { Authorization: "Bearer " + KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const t = await r.text();
      if (r.ok) { try { return JSON.parse(t); } catch { return {}; } }
      log("ActivitySmith", method, path, r.status, t.slice(0, 200));
      if (r.status < 500 && r.status !== 429) return null;
    } catch (e) { log("ActivitySmith error", e.message); }
    await sleep(2000 * (i + 1));
  }
  return null;
}

// ---------- textos ----------
const ES = { K: "R", Q: "D", R: "T", B: "A", N: "C" };
const NAME = { K: "rey", Q: "dama", R: "torre", B: "alfil", N: "caballo", P: "peón" };
const shortName = n => !n ? "?" : n.split(",")[0].replace(/\s+[A-Z]\.?$/, "").trim();
const esRound = n => (n || "").replace(/^Game/i, "Partida").replace(/^Round/i, "Ronda");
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
function uciWords(fen, uci) {
  if (!fen || !uci) return "";
  const rows = fen.split(" ")[0].split("/"), at = sq => {
    const r = rows[8 - +sq[1]] || "", col = "abcdefgh".indexOf(sq[0]); let c = 0;
    for (const ch of r) { if (/\d/.test(ch)) c += +ch; else { if (c === col) return ch; c++; } }
    return null;
  };
  const p = (at(uci.slice(0, 2)) || "").toUpperCase(), cap = at(uci.slice(2, 4));
  if (p === "K" && Math.abs("abcdefgh".indexOf(uci[0]) - "abcdefgh".indexOf(uci[2])) === 2) return uci[2] === "g" ? "enroque corto" : "enroque largo";
  return (NAME[p] || "pieza") + (cap ? " captura en " : " a ") + uci.slice(2, 4) + (uci[4] ? " y corona " + NAME[uci[4].toUpperCase()] : "");
}
const CLS = [[0.2, "✅", "Buena"], [0.5, "👍", "Correcta"], [1.0, "⚠️", "Imprecisión"], [2.0, "❌", "Error"], [99, "💥", "Error grave"]];
const evN = e => !e ? null : e[0] === "#" ? (e.includes("-") ? -10 : 10) : Math.max(-10, Math.min(10, +e));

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
function parsePgn(p) {
  const h = {}; p.replace(/^\[(\w+) "([^"]*)"\]/gm, (_, k, v) => { h[k] = v; });
  const body = p.replace(/^\[\w+ "[^"]*"\]\s*$/gm, "");
  const raw = [...body.matchAll(/%clk (\d+):(\d+):(\d+)/g)];
  const clocks = raw.map(m => +m[1] ? `${+m[1]}:${m[2]}:${m[3]}` : `${+m[2]}:${m[3]}`);
  const secs = raw.map(m => +m[1] * 3600 + +m[2] * 60 + +m[3]);
  const evals = [...body.matchAll(/%eval ([#\-\d.]+)/g)].map(m => m[1]);
  const moves = body.replace(/\{[^}]*\}/g, " ").replace(/\([^)]*\)/g, " ").replace(/\d+\.(\.\.)?/g, " ")
    .replace(/(1-0|0-1|1\/2-1\/2|\*)\s*$/, " ").trim().split(/\s+/).filter(Boolean);
  return { h, moves, clocks, secs, ev: evals.length ? evals[evals.length - 1] : null };
}

// ---------- Stockfish compartido (una sola fila para todas las partidas) ----------
let SF = null, sfBuf = "", sfWait = null, sfChain = Promise.resolve();
try {
  for (const p of ["/usr/games/stockfish", "/usr/bin/stockfish"]) if (fs.existsSync(p)) {
    SF = spawn(p); SF.stdin.write("uci\nsetoption name Threads value 2\nsetoption name Hash value 64\n");
    SF.stdout.on("data", d => { sfBuf += d; let i; while ((i = sfBuf.indexOf("\n")) >= 0) { const l = sfBuf.slice(0, i); sfBuf = sfBuf.slice(i + 1); if (sfWait) sfWait(l); } });
    SF.on("error", () => { SF = null; }); SF.on("exit", () => { SF = null; });
    break;
  }
} catch (e) { SF = null; }
function sfEval(fen, ms = 1500) {
  const job = () => new Promise(res => {
    if (!SF || !fen) return res(null);
    let score = null; const black = fen.split(" ")[1] === "b";
    const t = setTimeout(() => { sfWait = null; res(null); }, ms + 4000);
    sfWait = l => {
      const m = l.match(/score (cp|mate) (-?\d+)/); if (m) score = m;
      if (l.startsWith("bestmove")) {
        clearTimeout(t); sfWait = null;
        if (!score) return res(null);
        let v = +score[2]; if (black) v = -v;
        const best = l.split(" ")[1];
        res({ ev: score[1] === "mate" ? "#" + v : (v / 100).toFixed(2), best: best && best !== "(none)" ? best : null });
      }
    };
    try { SF.stdin.write(`position fen ${fen}\ngo movetime ${ms}\n`); } catch (e) { clearTimeout(t); sfWait = null; res(null); }
  });
  const p = sfChain.then(job, job); sfChain = p.catch(() => null); return p;
}

// ---------- favoritos ----------
let favs = { players: [], tours: [], avisos: "tablero", diseno: "marcador" };
async function loadFavs() {
  try {
    let j = null;
    if (FAV_FILE) j = JSON.parse(fs.readFileSync(FAV_FILE, "utf8"));
    else {
      const r = await fetch(`https://raw.githubusercontent.com/${REPO}/main/favoritos.json?t=${Date.now()}`, { cache: "no-store" });
      if (r.ok) j = await r.json();
    }
    if (j && typeof j === "object") {
      favs = {
        players: (j.players || []).map(x => String(x).toLowerCase().trim()).filter(Boolean),
        tours: (j.tours || []).filter(t => t && t.id).map(t => ({ id: String(t.id), name: String(t.name || "") })),
        avisos: j.avisos || "tablero", diseno: j.diseno || "marcador", activo: j.activo !== false,
      };
    }
  } catch (e) { log("favoritos:", e.message); }
  return favs;
}

// ---------- una tarjeta por partida ----------
const cards = new Map(); // gameId -> Card
class Card {
  constructor(round, game, tour, why, startsAt, slot) {
    this.round = round; this.game = game; this.tourName = tour.name; this.roundName = ""; this.why = why;
    this.startsAt = startsAt || 0; this.sawZero = false; this.announce = false;
    const tc = ((tour.info && tour.info.tc) || "").match(/(\d+)\s*min/); this.tcMin = tc ? +tc[1] : null;
    this.slot = slot || game;
    this.key = "live-activity/stream/ajedrez-" + this.slot;
    this.url = "scriptable:///run/" + encodeURIComponent(APP_NAME) + "?round=" + round + "&game=" + game;
    this.lastKey = ""; this.prev = null; this.laLast = 0; this.laTimer = null; this.laPending = null;
    this.notifId = null; this.done = false; this.started = false; this.abort = null;
  }
  action() { return { title: "Ver tablero", type: "open_url", url: this.url }; }
  async laSend(cs) { this.laLast = Date.now(); return as(this.key, { content_state: cs, action: this.action(), tags: ["ajedrez"] }, "PUT"); }
  laPush(cs) {
    const wait = LA_MIN_MS - (Date.now() - this.laLast);
    if (wait <= 0 && !this.laTimer) return this.laSend(cs);
    this.laPending = cs;
    if (!this.laTimer) this.laTimer = setTimeout(() => { this.laTimer = null; const c = this.laPending; this.laPending = null; if (c && !this.done) this.laSend(c).catch(() => { }); }, Math.max(0, wait));
  }
  async laEnd(cs, minutes) {
    if (this.laTimer) { clearTimeout(this.laTimer); this.laTimer = null; }
    return as(this.key, { content_state: { ...cs, auto_dismiss_minutes: minutes } }, "DELETE");
  }
  async boardImage() {
    const d = await getJSON(LI + "broadcast/-/-/" + this.round);
    const g = d && (d.games || []).find(x => x.id === this.game);
    if (!g || !g.fen) return { img: null, pos: null };
    const q = new URLSearchParams({ fen: g.fen, color: "white", theme: "brown", piece: "cburnett" });
    if (g.lastMove) q.set("lastMove", g.lastMove);
    return { img: "https://lichess1.org/export/fen.gif?" + q.toString(), pos: { fen: g.fen, lastMove: g.lastMove } };
  }
  texts(g) {
    const w = shortName(g.h.White), b = shortName(g.h.Black), n = g.moves.length;
    const title = n ? `♟ ${n % 2 ? w : b} jugó ${moveWords(g.moves[n - 1])}` : `♟ ${w} – ${b}`;
    const wc = g.clocks.filter((_, i) => i % 2 === 0).pop() || "–", bc = g.clocks.filter((_, i) => i % 2 === 1).pop() || "–";
    const st = g.stat ? ` · ${g.stat.icon} ${g.stat.name}` : "";
    const f = fightBar(g.ev, w, b);
    return { title, message: `♔ ${w} ${wc} · ♚ ${b} ${bc}${st}\n${f.bar}  ${f.txt.replace("Ventaja · ", "")}` };
  }
  async notifyBoard(g, img, final) {
    if (favs.avisos === "ninguna") return;
    const t = this.texts(g);
    if (final) t.title = "♟ " + resultText(g.h.Result, shortName(g.h.White), shortName(g.h.Black));
    else if (this.announce) { t.title = "♟ ¡Empezó! " + shortName(g.h.White) + " – " + shortName(g.h.Black); this.announce = false; }
    const body = { title: t.title, message: t.message, subtitle: this.tourName + (this.roundName ? " · " + this.roundName : ""), redirection: this.url };
    if (img) { body.media = img; body.icon = img; }
    if (favs.avisos === "tablero" && this.notifId && !final) { await as("push-notification/" + this.notifId, body, "PUT"); return; }
    if (favs.avisos === "final" && !final) return;
    const r = await as("push-notification", { ...body, tags: ["ajedrez"], interruption_level: final ? "active" : "passive" });
    if (!final && r && r.notification_id) this.notifId = r.notification_id;
  }
  content(g) {
    const w = shortName(g.h.White), b = shortName(g.h.Black), n = g.moves.length, res = resultText(g.h.Result, w, b);
    const full = this.tcMin ? this.tcMin + ":00" : "–";
    const wc = g.clocks.filter((_, i) => i % 2 === 0).pop() || full, bc = g.clocks.filter((_, i) => i % 2 === 1).pop() || full;
    const mover = n % 2 ? w : b, turn = n % 2 === 0 ? w : b, mw = n ? moveWords(g.moves[n - 1]) : "";
    const startTxt = this.startsAt > Date.now() ? "Empieza " + new Date(this.startsAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "numeric", minute: "2-digit" }) : "Por empezar";
    const wS = g.secs.filter((_, i) => i % 2 === 0).pop(), bS = g.secs.filter((_, i) => i % 2 === 1).pop();
    const st = g.stat;
    let note = st && st.best ? "¡fue la mejor jugada!" : st && st.bestWas ? "la mejor era " + st.bestWas : "";
    const head = res ? `${res === "Tablas" ? "🤝" : "🏆"} ${res}` : n ? `${mover} jugó ${mw}` : `${w} – ${b}`;
    if (favs.diseno === "cronometro" && (n % 2 === 0 ? wS : bS) != null) {
      return {
        title: res ? head : `⏱ Turno de ${turn}`,
        subtitle: res ? `${w} – ${b}` : n ? `${mover} jugó ${mw}${g.ev ? " · " + evWords(g.ev) : ""}` : `${w} – ${b} · ${startTxt}`,
        type: "timer", duration_seconds: Math.max(1, n % 2 === 0 ? wS : bS), counts_down: true, is_running: !res && n > 0,
        icon: { symbol: "crown.fill" }, color: "yellow",
      };
    }
    const wTurn = !res && n % 2 === 0, bTurn = !res && n % 2 === 1;
    const wm = { label: "♔ " + w + (wTurn ? " · turno" : ""), value: wc }; if (wTurn) wm.color = "yellow";
    const bm = { label: "♚ " + b + (bTurn ? " · turno" : ""), value: bc }; if (bTurn) bm.color = "yellow";
    const sm = { label: "Esa jugada", value: st ? st.icon + " " + st.name : "–" };
    if (st) sm.color = st.best || st.name === "Buena" ? "green" : st.name === "Correcta" ? "lime" : st.name === "Imprecisión" ? "yellow" : st.name === "Error" ? "orange" : "red";
    return {
      title: head,
      subtitle: res ? `${w} – ${b} · ${this.roundName}` : n ? `Turno de ${turn}${note ? " · " + note : ""}` : `${startTxt} · ${this.roundName || this.tourName}`,
      type: "stats", icon: { symbol: "crown.fill" },
      metrics: [wm, bm, sm, (() => { const f = fightBar(g.ev, w, b); return { label: f.txt, value: f.bar }; })()],
    };
  }
  async onGame(g) {
    if (this.done) return;
    const key = g.moves.length + "|" + g.h.Result;
    if (key === this.lastKey) return;
    this.lastKey = key;
    g.stat = null;
    const n = g.moves.length;
    if (n === 0) this.sawZero = true;
    else if (this.sawZero && !this.startedPlay) { this.startedPlay = true; this.announce = true; }
    // imagen del tablero + posición actual (de la misma consulta)
    let img = null, pos = null;
    try { ({ img, pos } = await this.boardImage()); } catch (e) { }
    // motor: evaluación y calificación de la jugada
    try {
      if (SF && g.h.Result === "*" && n && pos && pos.fen) {
        const r = await sfEval(pos.fen);
        if (r) {
          if (!g.ev) g.ev = r.ev;
          if (this.prev && this.prev.ply === n - 1 && pos.lastMove) {
            const whiteMoved = n % 2 === 1, before = evN(this.prev.ev), after = evN(r.ev);
            if (this.prev.best && this.prev.best.slice(0, 4) === pos.lastMove.slice(0, 4)) g.stat = { icon: "⭐", name: "La mejor", best: true };
            else if (before != null && after != null) {
              const loss = Math.max(0, whiteMoved ? before - after : after - before), c = CLS.find(x => loss <= x[0]);
              g.stat = { icon: c[1], name: c[2], bestWas: loss > 0.2 ? uciWords(this.prev.fen, this.prev.best) : "" };
            }
          }
          this.prev = { fen: pos.fen, ev: r.ev, best: r.best, ply: n };
        }
      }
    } catch (e) { log("motor:", e.message); }
    const cs = this.content(g);
    log(`[${this.game}]`, cs.title, "|", cs.subtitle);
    if (!this.started || !this.laLast) { const r = await this.laSend(cs); this.started = this.started || !!r; }
    else if (g.h.Result === "*") this.laPush(cs);
    if (g.h.Result && g.h.Result !== "*") {
      this.done = true;
      await this.laEnd(cs, 60);
      await this.notifyBoard(g, img, true);
      return;
    }
    if (n === 0) return; // antes de empezar: solo la tarjeta
    if (favs.avisos === "tablero" || favs.avisos === "todas" || this.announce || (favs.avisos === "importantes" && /[x+#=]/.test(g.moves[n - 1]))) {
      if (favs.avisos === "todas" || favs.avisos === "importantes") this.notifId = null; // notificación nueva cada vez
      await this.notifyBoard(g, img, false);
    }
  }
  async run() {
    const meta = await getJSON(LI + "broadcast/-/-/" + this.round);
    if (meta) { this.tourName = meta.tour?.name || this.tourName; this.roundName = esRound(meta.round?.name || ""); }
    // Estado inicial (sirve antes de que empiece la partida: el stream solo avisa cuando hay cambios)
    try {
      const r = await fetch(LI + "broadcast/round/" + this.round + ".pgn");
      if (r.ok) {
        const all = (await r.text()).split(/\n\s*\n(?=\[Event )/);
        const piece = all.find(p => { const m = p.match(/\[(?:GameURL|Site) "([^"]*)"\]/g) || []; return m.some(x => x.includes("/" + this.game + '"')); });
        if (piece) await this.onGame(parsePgn(piece.trim()));
      }
    } catch (e) { log(`[${this.game}] inicial:`, e.message); }
    let backoff = 2000;
    while (!this.done && Date.now() - started < LIFE_MS) {
      try {
        this.abort = new AbortController();
        const res = await fetch(LI + "stream/broadcast/round/" + this.round + ".pgn", { signal: this.abort.signal });
        if (res.status === 429) { await sleep(65000); continue; }
        if (!res.ok) throw new Error("HTTP " + res.status);
        backoff = 2000;
        const dec = new TextDecoder(); let buf = "";
        for await (const chunk of res.body) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n\n")) >= 0) {
            const piece = buf.slice(0, i).trim(); buf = buf.slice(i + 3);
            if (!piece) continue;
            try {
              const g = parsePgn(piece);
              const site = g.h.GameURL || g.h.Site || "";
              if (site.endsWith("/" + this.game)) await this.onGame(g);
            } catch (e) { log(`[${this.game}] jugada con error:`, e.message); }
            if (this.done) break;
          }
          if (this.done || Date.now() - started > LIFE_MS) break;
        }
      } catch (e) { if (!this.done) log(`[${this.game}] stream:`, e.message); }
      if (this.done) break;
      await sleep(backoff); backoff = Math.min(backoff * 2, 60000);
    }
    try { this.abort && this.abort.abort(); } catch (e) { }
  }
}

// ---------- tarjeta "por jugar" (antes de saber el rival) ----------
const doneGames = new Set();
function slotKey(slot) { return "live-activity/stream/ajedrez-" + slot; }
async function placeholder(slot, who, tour, rd) {
  const hora = new Date(rd.startsAt).toLocaleTimeString("es-MX", { timeZone: "America/Mexico_City", hour: "numeric", minute: "2-digit" });
  const tc = ((tour.info && tour.info.tc) || "").match(/(\d+)\s*min\D+(\d+)\s*sec/);
  const cs = {
    title: `${who} juega a las ${hora}`,
    subtitle: `${esRound(rd.name)} · ${tour.name}`,
    type: "stats", icon: { symbol: "crown.fill" },
    metrics: [
      { label: "Empieza", value: hora, color: "yellow" },
      { label: "Rival", value: "Por definir" },
      { label: "Ritmo", value: tc ? `${tc[1]} min + ${tc[2]} s` : ((tour.info && tour.info.tc) || "–").slice(0, 14) },
      { label: "Ronda", value: (rd.name || "").replace(/\D+/g, "") || "–" },
    ],
  };
  log("🕒 Tarjeta previa:", cs.title, "·", cs.subtitle);
  return as(slotKey(slot), { content_state: cs, tags: ["ajedrez"] }, "PUT");
}

// ---------- búsqueda de partidas de tus favoritos ----------
let lastFullScan = 0, soon = false;
const tourCache = new Map(); // id -> { t, rounds }
async function tourRounds(id) {
  const c = tourCache.get(id);
  if (c && Date.now() - c.t < 5 * 60e3) return c.rounds;
  const d = await getJSON(LI + "broadcast/" + id);
  const rounds = (d && d.rounds) || (c && c.rounds) || [];
  tourCache.set(id, { t: Date.now(), rounds });
  return rounds;
}
async function scan() {
  await loadFavs();
  if (favs.activo === false) { log("Favoritos en pausa (desactivado desde la app)"); return; }
  const top = await getJSON(LI + "broadcast/top?page=1");
  if (!top) return;
  const now = Date.now();
  soon = false;
  const live = (top.active || []).filter(a => a.round && (a.round.ongoing || (a.round.startsAt && a.round.startsAt - now < 30 * 60e3 && a.round.startsAt - now > -15 * 60e3))).slice(0, 40);
  const players = favs.players.map(p => ({ p, re: new RegExp(p.replace(/[^\p{L}\s-]/gu, ""), "i") }));
  const tourIds = new Set(favs.tours.map(t => t.id));
  const tourNames = favs.tours.map(t => t.name.toLowerCase()).filter(Boolean);
  // Cada minuto: torneos favoritos y los que mencionan a tus jugadores. Cada 3 min: TODOS los torneos en vivo.
  const full = Date.now() - lastFullScan > 3 * 60e3;
  if (full) lastFullScan = Date.now();
  const wanted = [], previews = [];
  for (const a of live) {
    const meta = JSON.stringify([a.tour.name, a.tour.info || {}]).toLowerCase();
    const favTour = tourIds.has(a.tour.id) || tourNames.some(n => n && a.tour.name.toLowerCase() === n);
    const mention = players.some(x => x.re.test(meta));
    if (!favTour && !mention && !(full && players.length)) continue;
    // Rondas a revisar: la que está en curso y las que empiezan en los próximos 30 min (tarjeta antes del inicio).
    let rounds = [a.round];
    if (favTour || mention) {
      const rs = await tourRounds(a.tour.id);
      for (const r of rs) if (!r.finished && r.id !== a.round.id && r.startsAt && r.startsAt - now < 30 * 60e3 && r.startsAt - now > -15 * 60e3) rounds.push(r);
    }
    for (const rd of rounds) {
      const d = await getJSON(LI + "broadcast/-/-/" + rd.id);
      if (!d) continue;
      const upcoming = rd.startsAt && rd.startsAt > now && !rd.ongoing;
      if (upcoming && (favTour || mention) && rd.startsAt - now < 15 * 60e3) soon = true;   // más atento cerca del inicio
      const gs = (d.games || []).filter(g => (g.status || "*") === "*");
      const found = new Set();
      for (const g of gs) {
        const names = (g.players || []).map(p => p.name || "").join(" | ");
        const who = players.find(x => x.re.test(names));
        if (who) { found.add(who.p); wanted.push({ round: rd.id, game: g.id, tour: a.tour, why: "jugador " + who.p, prio: 0, startsAt: rd.startsAt, slot: "j-" + who.p }); }
      }
      if (favTour && gs.length) {
        const already = wanted.some(w => w.round === rd.id);
        if (!already) wanted.push({ round: rd.id, game: gs[0].id, tour: a.tour, why: "torneo", prio: 1, startsAt: rd.startsAt, slot: "t-" + a.tour.id });
      }
      // Ronda por empezar y aún sin emparejamiento de tu favorito: tarjeta "juega a las X"
      if (upcoming) {
        for (const x of players) if (!found.has(x.p) && x.re.test(meta)) previews.push({ slot: "j-" + x.p, who: x.p[0].toUpperCase() + x.p.slice(1), tour: a.tour, rd });
        if (favTour && !gs.length) previews.push({ slot: "t-" + a.tour.id, who: a.tour.name.split(":")[0].slice(0, 28), tour: a.tour, rd });
      }
      if ((favTour || mention) && upcoming && !gs.length) soon = true;              // aún sin emparejamientos: revisar seguido
      await sleep(400);
    }
  }
  wanted.sort((x, y) => x.prio - y.prio);
  for (const w of wanted) {
    if (doneGames.has(w.game)) continue;
    const cur = cards.get(w.slot);
    if (cur && !cur.placeholder && !cur.done) continue;            // ese favorito ya tiene su partida en curso
    if (cur && !cur.placeholder && cur.game === w.game) continue;
    const active = [...cards.values()].filter(c => !c.done).length - (cur && cur.placeholder ? 1 : 0);
    if (active >= MAX_CARDS) { log("Máximo de tarjetas alcanzado; no agrego", w.game); break; }
    const c = new Card(w.round, w.game, w.tour, w.why, w.startsAt, w.slot);
    if (cur && cur.placeholder) c.started = true;                  // la tarjeta previa ya existe: se actualiza la misma
    cards.set(w.slot, c);
    log("➕ Tarjeta:", w.tour.name, "·", w.why, "·", w.game, cur && cur.placeholder ? "(sustituye a la previa)" : "");
    c.run().catch(e => log("tarjeta", w.game, e.message)).finally(() => { if (c.done) doneGames.add(c.game); if (cards.get(w.slot) === c) cards.delete(w.slot); });
  }
  for (const pv of previews) {
    if (cards.has(pv.slot)) continue;
    const active = [...cards.values()].filter(c => !c.done).length;
    if (active >= MAX_CARDS) break;
    const r = await placeholder(pv.slot, pv.who, pv.tour, pv.rd);
    if (r) cards.set(pv.slot, { placeholder: true, slot: pv.slot, done: false, started: true, key: slotKey(pv.slot), tourName: pv.tour.name, laEnd: (cs, m) => as(slotKey(pv.slot), { content_state: { ...cs, auto_dismiss_minutes: m } }, "DELETE") });
  }
}

// ---------- ciclo principal ----------
let stopping = false;
async function stopAll(sig) {
  if (stopping) return; stopping = true;
  log("Detenido por", sig, "— cierro las tarjetas");
  for (const c of cards.values()) {
    if (c.done || !c.started) continue;
    try { await c.laEnd({ title: "Seguimiento detenido", subtitle: c.tourName, type: "stats", metrics: [{ label: "Info", value: "Detenido" }] }, 0); } catch (e) { }
    try { if (c.notifId) await as("push-notification/" + c.notifId + "/dismiss", {}); } catch (e) { }
  }
  process.exit(0);
}
process.on("SIGINT", () => stopAll("SIGINT"));
process.on("SIGTERM", () => stopAll("SIGTERM"));
process.on("unhandledRejection", e => log("error no atrapado:", e && e.message));
process.on("uncaughtException", e => log("excepción no atrapada:", e && e.message));

(async () => {
  log("Vigilante de favoritos iniciado. Motor:", SF ? "sí" : "no");
  while (Date.now() - started < LIFE_MS) {
    try { await scan(); } catch (e) { log("scan:", e.message); }
    await sleep(soon ? 20e3 : SCAN_MS);
  }
  // Relevo: NO cerramos las tarjetas; el siguiente vigilante las sigue actualizando con la misma clave.
  log("Fin de turno; el siguiente vigilante toma el relevo.");
  process.exit(0);
})();

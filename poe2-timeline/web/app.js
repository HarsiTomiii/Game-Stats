"use strict";
// PoE2 live dashboard: character preview, charts (each can go fullscreen), and two compact timelines.

const POLL_MS = 2000;
// Categorical palette, validated for a dark surface (#15120e): lightness band, chroma, CVD + normal-vision separation.
const PALETTE = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"];
const OTHER = "#6f6558";
const GOLD = "#c9a96e", RED = "#d24a3a", TXT = "#ded3bf", MUTED = "#8f826d", LINE = "#3a2f22", GRID = "#2a231a", SURF = "#15120e";
const SANS = "Inter, 'Segoe UI', system-ui, sans-serif";
const AWAY_MIN_S = 30;
const IDLE_GAP = 12 * 60000, IDLE_GRACE = 3 * 60000; // >12 min without game activity = idle (first 3 min still count)
const DPI = 1600;

const TYPES = {
  // game timeline
  level:   { panel: "game", label: "Level ups",  color: "#d6a85a", on: true },
  death:   { panel: "game", label: "Deaths",     color: RED, on: true },
  passive: { panel: "game", label: "Passives",   color: "#9887ef", on: true },
  refund:  { panel: "game", label: "Refunds",    color: "#7f72b0", on: true },
  reward:  { panel: "game", label: "Rewards",    color: "#7fae5a", on: true },
  trade:   { panel: "game", label: "Trades",     color: "#4fb3a5", on: true },
  craft:   { panel: "game", label: "Crafting",   color: "#b98a5e", on: true },
  kills:   { panel: "game", label: "Kill counts", color: "#e76624", on: true },
  // chat & system timeline
  whisper: { panel: "chat", label: "Whispers",   color: "#5f9ed6", on: true },
  party:   { panel: "chat", label: "Party",      color: "#4f86c6", on: true },
  guild:   { panel: "chat", label: "Guild",      color: "#3f74a8", on: true },
  npc:     { panel: "chat", label: "NPC lines",  color: "#857a68", on: true },
  system:  { panel: "chat", label: "System",     color: "#6e6658", on: true },
  login:   { panel: "chat", label: "Logins",     color: "#7a7160", on: true },
  away:    { panel: "chat", label: "Alt-tabbed", color: "#5a5246", on: true },
};
const MERGE = new Set(["passive", "craft", "system"]);

const S = {
  events: [], epoch: 0, since: 0, state: null, input: null, build: null, slotNames: {}, seenSkills: [], skillIndex: {},
  tlScope: localStorage.getItem("poe2.tlScope") || "session",
  chartScope: localStorage.getItem("poe2.chartScope") || "session",
  search: "", newIds: new Set(), loaded: false, dirty: true,
  enabled: Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.on])),
  colorMap: {}, charts: {}, modal: null, modalOpts: {}, lastCharts: 0, lastTl: 0, hist: { list: null, data: {} },
  charSel: localStorage.getItem("poe2.char") || "all",
  ovMode: localStorage.getItem("poe2.ovMode") || "session", ovView: null, ovZoom: null,
};
try { Object.assign(S.enabled, JSON.parse(localStorage.getItem("poe2.types") || "{}")); } catch {}
try { S.colorMap = JSON.parse(localStorage.getItem("poe2.colors") || "{}"); } catch {}

// ------------------------------------------------------------- helpers ---
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const hms = (t) => `${hhmm(t)}:${pad(new Date(t).getSeconds())}`;
const ddmm = (t) => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const num = (n) => Number(n || 0).toLocaleString("en-US");
function dur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60), s = sec % 60;
  if (m < 60) return `${m}m ${pad(s)}s`;
  return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
const SCOPE_TEXT = { session: "this session", today: "today", week: "last 7 days", all: "all time" };
function scopeFrom(scope, cur) {
  const now = new Date();
  if (scope === "session") return cur ? cur.start : Date.now();
  if (scope === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (scope === "week") return now.getTime() - 7 * 864e5;
  return 0;
}
function colorFor(key) {
  if (S.colorMap[key] != null) return PALETTE[S.colorMap[key]];
  const used = new Set(Object.values(S.colorMap));
  const free = PALETTE.findIndex((_, i) => !used.has(i));
  if (free < 0) return null; // all seven taken: folds into "Other"
  S.colorMap[key] = free;
  localStorage.setItem("poe2.colors", JSON.stringify(S.colorMap));
  return PALETTE[free];
}

// ---------------------------------------------------------------- data ---
async function poll() {
  try {
    const r = await fetch(`/api/events?since=${S.since}&epoch=${S.epoch}`, { cache: "no-store" });
    const d = await r.json();
    if (d.reset) { S.events = []; S.newIds.clear(); }
    for (const e of d.events) {
      e.t = Date.parse(e.ts);
      S.events.push(e);
      if (S.loaded) S.newIds.add(e.id);
    }
    for (const u of d.updated || []) { u.t = Date.parse(u.ts); S.events[u.id - 1] = u; }
    if (d.events.length || (d.updated || []).length) S.dirty = true;
    S.epoch = d.epoch;
    S.since = S.events.length ? S.events[S.events.length - 1].id : 0;
    S.state = d.state;
    S.input = d.input;
    S.loaded = true;
    S.offline = false;
  } catch {
    S.offline = true;
  }
  renderAll();
  setTimeout(poll, POLL_MS);
}
async function loadBuild() {
  try {
    const d = await (await fetch("/api/build", { cache: "no-store" })).json();
    S.build = d.build; S.slotNames = d.slotNames || {}; S.seenSkills = d.seenSkills || [];
    if (!Object.keys(S.skillIndex).length) {
      const k = await (await fetch("/api/skills")).json();
      for (const g of k.skills || []) S.skillIndex[g.name.toLowerCase()] = g;
    }
  } catch {}
}

// Sessions -> zone blocks, alt-tab periods, character attribution and played time.
function derive() {
  const now = Date.now();
  const map = new Map();
  for (const e of S.events) {
    let s = map.get(e.session);
    if (!s) { s = { id: e.session, start: e.t, end: e.t, events: [] }; map.set(e.session, s); }
    s.events.push(e);
    s.end = e.t;
  }
  const list = [...map.values()];
  const cur = list[list.length - 1];
  if (cur && S.state?.running) { cur.end = now; cur.live = true; }
  let lastChar = null;
  for (const s of list) {
    s.blocks = [{ zone: null, items: [] }];
    let lostAt = null;
    s.awaySecs = 0;
    for (const e of s.events) {
      if (e.type === "zone") { s.blocks.push({ zone: e, items: [] }); continue; }
      if (e.type === "focus") {
        if (!e.on) lostAt = e;
        else if (lostAt) {
          const secs = (e.t - lostAt.t) / 1000;
          s.awaySecs += secs;
          if (secs >= AWAY_MIN_S) blockOf(s, lostAt).items.push({ id: lostAt.id, type: "away", session: s.id, t: lostAt.t, ts: lostAt.ts, secs });
          lostAt = null;
        }
        continue;
      }
      if (e.type === "launch" || e.other) continue; // other players' level-ups and deaths: not shown at all
      s.blocks[s.blocks.length - 1].items.push(e);
    }
    if (lostAt && s.live && S.state?.focus === false) {
      const secs = (now - lostAt.t) / 1000;
      s.awaySecs += secs;
      if (secs >= AWAY_MIN_S) blockOf(s, lostAt).items.push({ id: lostAt.id, type: "away", session: s.id, t: lostAt.t, ts: lostAt.ts, secs, ongoing: true });
    }
    for (let i = 1; i < s.blocks.length; i++) {
      const b = s.blocks[i], next = s.blocks[i + 1];
      b.endT = next ? next.zone.t : s.end;
      b.secs = (b.endT - b.zone.t) / 1000;
      b.live = !next && s.live;
    }
    // own character only: the log also announces party members' level-ups and deaths ("other")
    s.levels = s.events.filter((e) => e.type === "level" && !e.other);
    s.deaths = s.events.filter((e) => e.type === "death" && !e.other);
    s.kills = s.events.filter((e) => e.type === "kills");
    s.active = activeIntervals(s, now);
    s.activeSecs = s.active.reduce((a, [x, y]) => a + (y - x), 0) / 1000;
    s.char = s.levels[0]?.char || lastChar;
    if (s.levels.length) lastChar = s.levels[s.levels.length - 1].char;
    s.secs = (s.end - s.start) / 1000;
  }
  return { list, cur };
}
// Page-wide character filter: only that character's sessions; "this session" becomes its latest one.
// real = the session the game is in now (live input counts belong to it), all = every session.
function selChar() { return S.charSel !== "all" && S.state?.chars?.[S.charSel] ? S.charSel : null; }
function charView(D) {
  const ch = selChar();
  if (!ch) return { list: D.list, cur: D.cur, real: D.cur, all: D.list, char: null };
  const list = D.list.filter((s) => s.char === ch);
  const played = list.filter((s) => s.blocks.length > 1); // skip launches that never reached an area
  return { list, cur: D.cur?.char === ch ? D.cur : played[played.length - 1] || list[list.length - 1] || null, real: D.cur, all: D.list, char: ch };
}
const view = () => charView(derive());
function renderCharSel() {
  const chars = Object.entries(S.state?.chars || {});
  const html = `<option value="all">All characters</option>` + chars.map(([n, c]) => `<option value="${esc(n)}">${esc(n)} · ${esc(c.cls)} ${c.level}</option>`).join("");
  const sel = $("charSel");
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  sel.value = selChar() || "all";
}
// Time the game was actually played: session span minus alt-tabbed periods minus idle stretches.
function subtract(list, a, b) {
  const out = [];
  for (const [x, y] of list) {
    if (b <= x || a >= y) { out.push([x, y]); continue; }
    if (a > x) out.push([x, a]);
    if (b < y) out.push([b, y]);
  }
  return out;
}
function activeIntervals(s, now) {
  let iv = [[s.start, s.end]];
  let lost = null;
  for (const e of s.events) {
    if (e.type !== "focus") continue;
    if (!e.on) lost = e.t;
    else if (lost != null) { iv = subtract(iv, lost, e.t); lost = null; }
  }
  if (lost != null) iv = subtract(iv, lost, s.end);
  const pts = s.events.filter((e) => e.type !== "focus").map((e) => e.t);
  if (s.live && S.input?.session?.minutes) for (const [m, n] of S.input.session.minutes) { const t = Date.parse(m); if (n && t >= s.start) pts.push(t + 30000); }
  pts.push(s.end);
  pts.sort((a, b) => a - b);
  for (let i = 1; i < pts.length; i++) if (pts[i] - pts[i - 1] > IDLE_GAP) iv = subtract(iv, pts[i - 1] + IDLE_GRACE, pts[i]);
  if (s.live) { const last = pts.filter((t) => t < now - 1).pop() ?? s.start; if (now - last > IDLE_GAP) iv = subtract(iv, last + IDLE_GRACE, now); }
  return iv.filter(([x, y]) => y > x);
}
function activeBetween(s, a, b) {
  return s.active.reduce((acc, [x, y]) => acc + Math.max(0, Math.min(y, b) - Math.max(x, a)), 0);
}
function blockOf(s, ev) {
  for (let i = s.blocks.length - 1; i > 0; i--) if (s.blocks[i].zone.t <= ev.t) return s.blocks[i];
  return s.blocks[0];
}
// Split [a, b) into per-hour pieces: cb(hourStartMs, seconds).
function eachHour(a, b, cb) {
  let t = a;
  while (t < b) {
    const d = new Date(t); d.setMinutes(0, 0, 0);
    const next = Math.min(b, d.getTime() + 3600e3);
    cb(d.getTime(), (next - t) / 1000);
    t = next;
  }
}

// --------------------------------------------------------------- render ---
function renderAll() {
  const D = derive();
  renderCharSel();
  renderHero(D);
  renderFoot();
  const F = charView(D);
  const now = Date.now();
  if ((S.dirty && $("follow").checked) || now - S.lastTl > 15000 || S.forceTl) {
    renderTimelines(F);
    S.lastTl = now; S.forceTl = false;
    setTimeout(() => S.newIds.clear(), 3000);
  }
  if (S.dirty || now - S.lastCharts > 5000 || S.forceCharts) {
    renderCharts(F);
    S.lastCharts = now; S.forceCharts = false;
  }
  S.dirty = false;
}

// ---------- hero ----------
function renderHero(D) {
  const { cur } = D;
  const st = S.state || {};
  $("dot").className = "dot" + (st.running ? (st.focus === false ? " away" : " on") : "");
  $("statusText").textContent = S.offline ? "server offline" : !st.running ? "game closed" : st.focus === false ? "alt-tabbed" : "in game";
  const ch = st.char && st.chars?.[st.char];
  $("charName").textContent = st.char || "—";
  $("charSub").textContent = ch ? `Level ${ch.level} ${ch.cls}` : "";
  const portraitName = ch?.cls;
  if (portraitName && $("portrait").dataset.name !== portraitName) {
    const img = $("portrait");
    img.dataset.name = portraitName; img.hidden = false;
    img.onerror = () => { img.hidden = true; };
    img.src = `/portrait?name=${encodeURIComponent(portraitName)}`;
  }

  const lastZone = cur?.blocks?.length > 1 ? cur.blocks[cur.blocks.length - 1] : null;
  document.querySelector(".area .label").textContent = st.running ? "Current area" : "Last area";
  if (st.loading && st.running) {
    $("zoneName").textContent = "Loading…";
    $("zoneSub").textContent = `Area level ${st.loading.areaLevel}`;
  } else if (lastZone) {
    const z = lastZone.zone;
    $("zoneName").textContent = z.name;
    const bits = [z.act, `Area level ${z.areaLevel}`, lastZone.secs >= 1 ? `${dur(lastZone.secs)} ${lastZone.live ? "here" : "spent"}` : ""];
    if (z.bosses?.length && !z.town) bits.push(`Boss: ${z.bosses.join(", ")}`);
    $("zoneSub").textContent = bits.filter(Boolean).join(" · ");
  }
  renderLifetime(D);
  if (!cur) return;
  const lv = cur.levels;
  const inp = S.input?.session;
  const skillUses = inp ? Object.entries(inp.actions).filter(([a]) => S.input.binds[a]?.kind === "skill").reduce((a, [, n]) => a + n, 0) : 0;
  const tiles = [
    ["Played", `${dur(cur.activeSecs)} <small>of ${dur(cur.secs)}</small>`, "", `Game open ${dur(cur.secs)}, alt-tabbed ${dur(cur.awaySecs)}`],
    ["Levels", lv.length ? `+${lv.length} <small>${lv[0].level - 1}→${lv[lv.length - 1].level}</small>` : "0"],
    ["Deaths", cur.deaths.length, cur.deaths.length ? "bad" : ""],
    ["Areas entered", cur.blocks.filter((b) => b.zone && !b.zone.town).length],
    killTile(cur),
    ["Skill uses", inputOk() ? num(skillUses) : "—"],
    ["APM (5 min)", inputOk() ? apm(5) : "—"],
    ["Mouse travel", inputOk() ? `${((inp.travel / DPI) * 0.0254).toFixed(1)} <small>m</small>` : "—"],
  ];
  renderSkillBar(); renderRecent(cur);
  $("tiles").innerHTML = tiles.map(([k, v, c, tt]) => `<div class="tile ${c || ""}"${tt ? ` title="${esc(tt)}"` : ""}><div class="k">${k}</div><div class="v">${v}</div></div>`).join("");
  const I = S.input;
  let note = "";
  if (I?.status === "no-permission") note = `Click and key counting needs input access: <code>sudo usermod -aG input $USER</code>, then log out and in.`;
  else if (I?.denied?.length) note = `Counting ${esc(I.devices.join(", "))}. Not readable: ${esc(I.denied.join(", "))}, so keyboard skills (Q, E, R, T…) are not counted yet. Fix: <code>sudo usermod -aG input $USER</code>, log out and in.`;
  else if (I && !I.counting && st.running) note = "Counting paused while the game is not focused.";
  $("inputNote").innerHTML = note;
}
function killTile(s) {
  const g = sessionKills(s);
  if (!g) return ["Monster kills", `— <small>type /kills</small>`, "", "The game only reports kills when you type /kills in chat. Type it at the start and end of a session to see the kills in between."];
  const tip = `${num(g.total)} in total at ${hhmm(g.last.t)}. Updates each time you type /kills.`;
  if (g.gained == null) return ["Monster kills", `${num(g.total)} <small>total</small>`, "", tip + " Type /kills again later to see kills gained."];
  return ["Monster kills", `+${num(g.gained)} <small>${sinceText(g.since, g.last.t)}</small>`, "", tip];
}
const BAR_ORDER = (a) => a.startsWith("use_bound_skill") ? slotNo(a) : a === "use_dodge_roll" ? 50 : a.startsWith("use_flask") ? 60 + slotNo(a) : a.startsWith("use_temporary") ? 70 + slotNo(a) : 80;
function renderSkillBar() {
  const I = S.input;
  if (!I?.binds) { $("skillBar").innerHTML = ""; return; }
  const binds = Object.entries(I.binds).filter(([, b]) => b.kind === "skill").sort((a, b) => BAR_ORDER(a[0]) - BAR_ORDER(b[0]));
  const counts = I.session.actions || {};
  const max = Math.max(1, ...binds.map(([a]) => counts[a] || 0));
  const html = binds.map(([a, b]) => {
    const name = actionName(a), icon = gemIcon(S.slotNames[a]), n = counts[a] || 0;
    return `<div class="sk${n ? "" : " idle"}" title="${esc(name)} · ${num(n)} this session">
      <div class="sk-face"${icon ? ` style="background-image:url('${esc(icon)}')"` : ""}>${icon ? "" : `<span>${esc(name.replace(/^Skill slot /, "#"))}</span>`}<i style="height:${(100 * n / max).toFixed(0)}%"></i></div>
      <div class="sk-bind">${esc(b.key)}</div><div class="sk-n">${n ? num(n) : "·"}</div></div>`;
  }).join("");
  if ($("skillBar").dataset.html !== html) { $("skillBar").innerHTML = html; $("skillBar").dataset.html = html; }
}
// Highlights: peak actions-per-minute of the session, then the latest level ups and deaths.
function renderRecent(cur) {
  let peak = null;
  for (const [m, n] of S.input?.session?.minutes || []) {
    const t = Date.parse(m);
    if (t >= cur.start - 60000 && (!peak || n > peak.n)) peak = { t, n };
  }
  let html = "";
  if (peak) {
    const b = blockOf(cur, { t: peak.t + 59999 });
    const where = b.zone ? `${esc(b.zone.name)} <em>lvl ${b.zone.areaLevel}</em>` : "<em>area unknown</em>";
    html += `<li class="ev big peak"><time>${hhmm(peak.t)}</time><span class="mk" style="background:var(--gold)"></span><span class="tx">Peak ${num(peak.n)} actions/min<span class="killer">${where}</span></span></li>`;
  }
  const items = [];
  for (let i = cur.blocks.length - 1; i >= 0 && items.length < 6; i--) {
    const b = cur.blocks[i];
    for (let j = b.items.length - 1; j >= 0 && items.length < 6; j--) {
      const it = b.items[j];
      if ((it.type === "level" || it.type === "death") && !it.other) items.push({ ...it, zoneName: b.zone?.name });
    }
  }
  html += items.map((it) => evRow(it).replace("</span></li>", it.type === "level" && it.zoneName ? `<span class="killer">${esc(it.zoneName)}</span></span></li>` : "</span></li>")).join("");
  if ($("recent").dataset.html !== html) { $("recent").innerHTML = html || `<li class="empty">No level ups or deaths yet this session.</li>`; $("recent").dataset.html = html; }
}
function inputOk() { return S.input && S.input.status === "ok"; }
function apm(mins) {
  const m = S.input?.session?.minutes || [];
  const cutoff = Date.now() - mins * 60000;
  return Math.round(m.filter(([k]) => Date.parse(k) >= cutoff).reduce((a, [, n]) => a + n, 0) / mins);
}

// ---------- lifetime stats (every session in the log) ----------
function renderLifetime(D) {
  const F = charView(D), ch = F.char;
  const list = F.list.filter((s) => s.blocks.length > 1 || s.live);
  $("lifeSince").textContent = ch ? `· ${ch}` : "· all characters";
  if (!list.length) { $("lifeTiles").innerHTML = ""; $("lifeTiles").dataset.html = ""; }
  if (!list.length) return renderLifeChars(D, ch);
  const sum = (f) => list.reduce((a, s) => a + f(s), 0);
  const played = sum((s) => s.activeSecs), open = sum((s) => s.secs);
  const days = new Set(list.map((s) => dayKey(s.start))).size;
  const levels = sum((s) => s.levels.length), deaths = sum((s) => s.deaths.length);
  const areas = sum((s) => s.blocks.filter((b) => b.zone && !b.zone.town).length);
  const chars = ch ? [ch] : Object.keys(S.state?.chars || {});
  let kills = null;
  for (let i = S.events.length - 1; i >= 0; i--) if (S.events[i].type === "kills" && (!ch || S.events[i].char === ch)) { kills = S.events[i]; break; }
  const I = S.input, ok = inputOk();
  const inDay = Object.keys(I?.allTime?.days || {}).sort()[0];
  const inFrom = inDay ? Date.parse(inDay + "T00:00:00") : null;
  const since = inFrom ? `since ${ddmm(inFrom)}` : "";
  const skillUses = ok ? Object.entries(I.allTime.actions || {}).filter(([a]) => I.binds[a]?.kind === "skill").reduce((a, [, n]) => a + n, 0) : null;
  const inputs = ok ? Object.values(I.allTime.days || {}).reduce((a, n) => a + n, 0) : 0;
  const activeMin = inFrom ? D.list.reduce((a, s) => a + activeBetween(s, inFrom, Infinity), 0) / 60000 : 0;
  const travel = ok ? ((I.allTime.travel || 0) / DPI) * 0.0254 : null;
  const first = list[0].start;
  const inputTip = `Counted by this dashboard ${since} (input counting started then).`;
  const tiles = [
    ["Played", `${dur(played)}`, "", `Game open ${dur(open)} in total; the rest was alt-tabbed or idle.`],
    ["Sessions", `${num(list.length)} <small>${days} day${days === 1 ? "" : "s"}</small>`, "", `Game launches with at least one area, since ${ddmm(first)}/${new Date(first).getFullYear()}.`],
    ["Levels gained", ch ? num(levels) : `${num(levels)} <small>${chars.length} char${chars.length === 1 ? "" : "s"}</small>`, "", "Level-ups of your own characters (party members' level-ups are left out)."],
    ["Deaths", num(deaths), deaths ? "bad" : "", "Deaths of your own characters."],
    ["Areas entered", num(areas), "", "Not counting towns and hideouts."],
    kills ? ["Monster kills", `${num(kills.total)}`, "", `The game's own counter from your last /kills at ${ddmm(kills.t)} ${hhmm(kills.t)}${kills.char ? ` (${kills.char})` : ""}. Type /kills to update it.`]
      : ["Monster kills", `— <small>type /kills</small>`, "", "The game only reports kills when you type /kills in chat."],
    ["Skill uses", ok ? num(skillUses) : "—", "", inputTip],
    ["Avg APM", ok && activeMin > 1 ? `${Math.round(inputs / activeMin)}` : "—", "", `${num(inputs)} inputs over ${dur(activeMin * 60)} played. ${inputTip}`],
    ["Mouse travel", ok ? (travel >= 1000 ? `${(travel / 1000).toFixed(2)} <small>km</small>` : `${travel.toFixed(0)} <small>m</small>`) : "—", "", inputTip],
  ];
  const html = tiles.map(([k, v, c, tt]) => `<div class="tile ${c || ""}"${tt ? ` title="${esc(tt)}"` : ""}><div class="k">${k}</div><div class="v">${v}</div></div>`).join("");
  if ($("lifeTiles").dataset.html !== html) { $("lifeTiles").innerHTML = html; $("lifeTiles").dataset.html = html; }
  $("lifeSince").textContent = `· ${ch || "all characters"} · since ${ddmm(first)}/${new Date(first).getFullYear()}`;
  $("lifeNote").textContent = ok && since ? `Skill uses, APM and mouse travel: counted by this dashboard ${since}, all characters.` : "";
  renderLifeChars(D, ch);
}
function renderLifeChars(D, sel) {
  const list = D.list.filter((s) => s.blocks.length > 1 || s.live);
  // per character: played time of the sessions attributed to it, deaths, last seen
  const per = {};
  for (const s of list) {
    if (!s.char) continue;
    const c = (per[s.char] ||= { secs: 0, deaths: 0, last: 0 });
    c.secs += s.activeSecs; c.deaths += s.deaths.length; c.last = Math.max(c.last, s.end);
  }
  const rows = Object.keys(S.state?.chars || {}).map((n) => [n, S.state.chars[n], per[n] || { secs: 0, deaths: 0, last: 0 }]).sort((a, b) => b[2].last - a[2].last);
  const ch = rows.map(([n, c, p]) => `<span class="nm${n === sel ? " sel" : ""}${n === S.state.char ? " cur" : ""}" data-charsel="${esc(n)}" title="Show only ${esc(n)} · last played ${p.last ? ddmm(p.last) + "/" + new Date(p.last).getFullYear() : "?"}">${esc(n)}<small>${esc(c.cls)} ${c.level}</small></span>
    <span class="n" title="played">${dur(p.secs)}</span><span class="n" title="deaths">${p.deaths} ✕</span><span class="n" title="last played">${p.last ? ddmm(p.last) : ""}</span>`).join("");
  if ($("lifeChars").dataset.html !== ch) { $("lifeChars").innerHTML = ch || `<span class="muted">No level-ups logged yet.</span>`; $("lifeChars").dataset.html = ch; }
}

// ---------- timelines ----------
function itemText(it) {
  switch (it.type) {
    case "level": return it.other ? `${esc(it.char)} reached level ${it.level} <em>${esc(it.cls)} · other player</em>` : `Reached level ${it.level} <em>${esc(it.cls)} · ${esc(it.char)}</em>`;
    case "death": return it.other ? `${esc(it.char)} was slain <em>other player</em>` : `${esc(it.char)} was slain<span class="killer">${esc(killerText(it.killer))}</span>`;
    case "passive":
      if (it.group) return `Allocated ${it.group.length} passives: ${it.group.map((g) => esc(g.name) + (g.asc ? " <em>(ascendancy)</em>" : "")).join(", ")}`;
      return it.asc ? `Ascendancy: <b>${esc(it.name)}</b>` : `Allocated passive: ${esc(it.name)}`;
    case "refund": return `Refunded passive: ${esc(it.name)}`;
    case "reward": return esc(it.text);
    case "trade": return "Trade accepted";
    case "kills": return `Monster kills: <b>${num(it.total)}</b>${it.gained != null ? ` <em>+${num(it.gained)} ${sinceText(it.prev, it.t)}</em>` : " <em>(first /kills reading)</em>"}`;
    case "craft":
      if (it.group) { const c = {}; it.group.forEach((g) => (c[g.text] = (c[g.text] || 0) + 1)); return `Crafting failed ×${it.group.length}: ${Object.entries(c).map(([t, n]) => esc(t) + (n > 1 ? ` <em>×${n}</em>` : "")).join(", ")}`; }
      return `Crafting failed: ${esc(it.text)}`;
    case "whisper": return `${it.dir === "to" ? "→" : "←"} <b>${esc(it.who)}</b>: ${esc(it.text)}`;
    case "party": return `<em>[Party]</em> <b>${esc(it.who)}</b>: ${esc(it.text)}`;
    case "guild": return `<em>[Guild]</em> <b>${esc(it.who)}</b>: ${esc(it.text)}`;
    case "npc": return `<b>${esc(it.who)}</b>: <em>“${esc(it.text)}”</em>`;
    case "system": return it.group ? it.group.map((g) => esc(g.text)).join(" · ") : esc(it.text);
    case "login": return `Logged in <em>${esc(it.server)}</em>`;
    case "away": return `Alt-tabbed for ${dur(it.secs)}${it.ongoing ? " <em>(still away)</em>" : ""}`;
  }
  return esc(it.type);
}
function killerText(k) {
  if (!k) return "Killer not recorded in the log";
  if (k.monsters?.length) return `Likely: ${k.monsters.join(", ")} (named in the log at the time)`;
  if (k.bosses?.length) return `Possibly the area boss: ${k.bosses.join(", ")}`;
  return "Killer not recorded in the log";
}
// Monster kills only come from the /kills chat command: each reply is a reading of the total.
const KILL_COLOR = "#e76624";
function sinceText(prev, t) {
  const pt = Date.parse(prev.ts);
  return `since ${dayKey(pt) === dayKey(t) ? "" : ddmm(pt) + " "}${hhmm(pt)}`;
}
// Kills gained this session: last reading minus the reading before the first one (or the first one itself).
function sessionKills(s) {
  const k = s.kills || [];
  if (!k.length) return null;
  const first = k[0], last = k[k.length - 1];
  const base = first.prev || (k.length > 1 ? first : null);
  return { total: last.total, gained: base ? last.total - base.total : null, since: base ? (base === first ? { ts: first.ts } : first.prev) : null, last };
}
function killsShort(s) { const g = sessionKills(s); return g?.gained != null ? `+${num(g.gained)} kills` : ""; }
function matches(it, q) {
  if (!q) return true;
  return [it.name, it.text, it.who, it.char, it.cls, it.level, it.type, TYPES[it.type]?.label, it.killer && killerText(it.killer)]
    .some((v) => v != null && String(v).toLowerCase().includes(q));
}
function mergeRuns(items) {
  const out = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    if (prev && MERGE.has(it.type) && prev.type === it.type && it.t - (prev.lastT || prev.t) < 120000) {
      if (!prev.group) prev.group = [{ ...prev }];
      prev.group.push(it);
      prev.lastT = it.t;
      if (S.newIds.has(it.id)) prev.isNew = true;
      continue;
    }
    out.push({ ...it, isNew: S.newIds.has(it.id) });
  }
  return out;
}
function evRow(it) {
  const big = ((it.type === "level" || it.type === "death") && !it.other) || (it.type === "passive" && it.asc);
  return `<li class="ev${big ? " big" : ""}${it.isNew ? " new" : ""}"><time title="${esc(it.ts)}">${hms(it.t)}</time><span class="mk" style="background:${TYPES[it.type]?.color || "#777"}"></span><span class="tx">${itemText(it)}</span></li>`;
}
function sessionHead(s) {
  const lv = s.levels.length ? ` · +${s.levels.length} lvl` : "", dt = s.deaths.length ? ` · ${s.deaths.length} death${s.deaths.length > 1 ? "s" : ""}` : "";
  const kl = killsShort(s) ? ` · ${killsShort(s)}` : "";
  return `<li class="session-head"><b>${DOW[new Date(s.start).getDay()]} ${ddmm(s.start)} · ${hhmm(s.start)}–${s.live ? "now" : hhmm(s.end)}</b><span title="game open ${dur(s.secs)}">${dur(s.activeSecs)} played${lv}${dt}${kl}</span></li>`;
}
const MAX_ROWS = 500;
function renderTimelines({ list, cur }) {
  const from = scopeFrom(S.tlScope, cur);
  const inScope = (x) => (S.tlScope === "session" ? x.session === cur?.id : x.t >= from);
  const q = S.search.trim().toLowerCase();
  const zoneInputs = S.input?.session?.zones || {};
  const counts = {};
  let game = "", chat = "", gRows = 0, cRows = 0;
  for (let si = list.length - 1; si >= 0; si--) {
    const s = list[si];
    if (S.tlScope === "session" ? s.id !== cur?.id : s.end < from) continue;
    let g = "", c = "";
    const chatItems = [];
    for (let bi = s.blocks.length - 1; bi >= 0; bi--) {
      const b = s.blocks[bi];
      for (const it of b.items) if (inScope(it)) counts[it.type] = (counts[it.type] || 0) + 1;
      const shown = b.items.filter((it) => inScope(it) && S.enabled[it.type] && matches(it, q));
      chatItems.push(...shown.filter((it) => TYPES[it.type]?.panel === "chat").reverse());
      const gi = mergeRuns(shown.filter((it) => TYPES[it.type]?.panel === "game"));
      const zoneHit = b.zone && inScope(b.zone) && (!q || b.zone.name.toLowerCase().includes(q));
      if (gRows < MAX_ROWS && (gi.length || zoneHit)) {
        for (let i = gi.length - 1; i >= 0; i--) { g += evRow(gi[i]); gRows++; }
        if (b.zone) {
          const z = b.zone, meta = [z.act, `lvl ${z.areaLevel}`, dur(b.secs) + (b.live ? " so far" : "")];
          if (zoneInputs[z.id]) meta.push(`${num(zoneInputs[z.id])} inputs`);
          g += `<li class="zone-head${z.town ? " town" : ""}${b.live ? " live" : ""}${S.newIds.has(z.id) ? " new" : ""}"><span class="zn">${esc(z.name)} <span class="muted" style="font:11px ${SANS}">${hhmm(z.t)}</span></span><span class="zm">${meta.filter(Boolean).map((m) => `<span>${esc(m)}</span>`).join("")}</span></li>`;
          gRows++;
        }
      }
    }
    if (cRows < MAX_ROWS) for (const it of mergeRuns(chatItems.reverse()).reverse()) { c += evRow(it); cRows++; }
    if (g) game += sessionHead(s) + g;
    if (c) chat += sessionHead(s) + c;
  }
  const more = (n) => n >= MAX_ROWS ? `<li class="empty">Older entries hidden. Pick a shorter range or search.</li>` : "";
  $("tlGame").innerHTML = (game || `<li class="empty">Nothing here yet.</li>`) + more(gRows);
  $("tlChat").innerHTML = (chat || `<li class="empty">Nothing here yet.</li>`) + more(cRows);
  for (const panel of ["game", "chat"]) {
    $(panel === "game" ? "chipsGame" : "chipsChat").innerHTML = Object.entries(TYPES).filter(([, t]) => t.panel === panel).map(([k, t]) =>
      `<button class="chip${S.enabled[k] ? " on" : ""}" data-type="${k}"><i style="background:${t.color}"></i>${t.label}<b>${counts[k] || 0}</b></button>`).join("");
  }
  document.querySelectorAll("#tlScope button").forEach((b) => b.classList.toggle("on", b.dataset.scope === S.tlScope));
}

// ================================================================ charts ===
echarts.registerTheme("poe", {
  color: PALETTE, backgroundColor: "transparent",
  textStyle: { fontFamily: SANS, color: MUTED },
  legend: { textStyle: { color: TXT }, inactiveColor: "#4a4033", icon: "roundRect", itemWidth: 12, itemHeight: 8 },
  categoryAxis: { axisLine: { lineStyle: { color: LINE } }, axisTick: { show: false }, axisLabel: { color: MUTED }, splitLine: { show: false } },
  valueAxis: { axisLine: { show: false }, axisLabel: { color: MUTED }, splitLine: { lineStyle: { color: GRID } } },
  timeAxis: { axisLine: { lineStyle: { color: LINE } }, axisLabel: { color: MUTED }, splitLine: { show: false } },
  tooltip: { backgroundColor: "rgba(8,6,4,.96)", borderColor: "#5a4630", textStyle: { color: TXT, fontFamily: SANS, fontSize: 12 }, extraCssText: "box-shadow:0 6px 20px rgba(0,0,0,.6);border-radius:3px" },
});
const barEnd = (horizontal) => ({ borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] });
function fullExtras(opt, { zoomX, zoomY } = {}) {
  opt.toolbox = { right: 4, top: 0, iconStyle: { borderColor: MUTED }, emphasis: { iconStyle: { borderColor: GOLD } },
    feature: { dataView: { readOnly: true, title: "Table", lang: ["Data table", "Close", "Refresh"], backgroundColor: "#0b0908", textareaColor: "#0b0908", textareaBorderColor: LINE, textColor: TXT, buttonColor: "#3b2e1d", buttonTextColor: TXT },
      saveAsImage: { title: "Save image", backgroundColor: "#0b0908" } } };
  const dz = [];
  const xi = Array.isArray(zoomX) ? zoomX : 0;
  if (zoomX) dz.push({ type: "inside", xAxisIndex: xi }, { type: "slider", xAxisIndex: xi, height: 18, bottom: 4, borderColor: LINE, fillerColor: "rgba(201,169,110,.15)", handleStyle: { color: GOLD }, textStyle: { color: MUTED }, dataBackground: { lineStyle: { color: MUTED }, areaStyle: { color: "#2a231a" } } });
  if (zoomY) dz.push({ type: "inside", yAxisIndex: 0, zoomOnMouseWheel: false, moveOnMouseWheel: true }, { type: "slider", yAxisIndex: 0, width: 14, right: 4, borderColor: LINE, fillerColor: "rgba(201,169,110,.15)", handleStyle: { color: GOLD }, textStyle: { color: MUTED } });
  if (dz.length) opt.dataZoom = dz;
  if (Array.isArray(opt.grid)) return opt; // multi-grid charts place their own grids
  opt.grid =Object.assign({}, opt.grid, { top: 40, bottom: zoomX ? 40 : opt.grid?.bottom ?? 10, right: zoomY ? 40 : opt.grid?.right ?? 16 });
  return opt;
}
const baseGrid = (o = {}) => Object.assign({ left: 6, right: 16, top: 16, bottom: 6, containLabel: true }, o);

// --- action data helpers ---
// Input counts of one session: live for the session the game is in, saved history for older ones.
function sessInput(ctx, s) {
  if (!S.input || !s) return null;
  if (s === ctx.D.real) return S.input.session;
  const h = histFor(s);
  if (!h) return { minutes: [], actionMinutes: [], actions: {}, zones: {}, saved: false };
  if (!h.actions) { h.actions = {}; for (const [, a] of h.actionMinutes || []) for (const [k, n] of Object.entries(a)) h.actions[k] = (h.actions[k] || 0) + n; }
  return h;
}
function actionCounts(scope, ctx) {
  const I = S.input;
  if (!I) return {};
  if (scope === "session") return sessInput(ctx, ctx.D.cur)?.actions || {};
  if (scope === "all") return I.allTime.actions || {};
  const from = dayKey(scopeFrom(scope));
  const out = {};
  for (const [day, acts] of Object.entries(I.allTime.dayActions || {})) if (day >= from) for (const [a, n] of Object.entries(acts)) out[a] = (out[a] || 0) + n;
  return out;
}
const slotNo = (a) => +(a.match(/(\d+)$/)?.[1] || 99);
function actionName(a) {
  const b = S.input?.binds?.[a];
  return S.slotNames[a] || b?.label || a.replace(/_/g, " ");
}
function gemIcon(name) {
  if (!name) return null;
  const n = String(name).toLowerCase();
  for (const g of S.build?.skills || []) for (const gem of g.gems) if (gem.name.toLowerCase() === n && gem.icon) return gem.icon;
  return S.skillIndex[n]?.icon || null;
}
function inputEmpty() {
  const I = S.input;
  if (!I || I.status === "disabled") return "Input counting is off.";
  if (I.status === "no-permission") return "Counting needs input access. See the note at the top.";
  return null;
}

const CHARTS = [
  { id: "overview", title: "Session overview", cls: "full", option: optOverview, controls: ctlOverview, extra: extraOverview },
  { id: "skills", title: "Skill usage", cls: "wide", scoped: true, input: true, option: optSkills, foot: footSkills, extra: extraSkills },
  { id: "skillTime", title: "Skill usage over time", scoped: true, input: true, option: optSkillTime },
  { id: "apm", title: "Actions per minute", cls: "half", scoped: true, input: true, option: optApm },
  { id: "level", title: "Level progress", cls: "half", option: optLevel, controls: ctlLevel },
  { id: "areas", title: "Time per area", scoped: true, option: optAreas, extra: extraAreas },
  { id: "deaths", title: "Deaths", scoped: true, option: optDeaths, foot: footDeaths, extra: extraDeaths },
  { id: "perLevel", title: "Time per level", option: optPerLevel },
  { id: "daily", title: "Playtime per day", cls: "half", option: optDaily },
  { id: "heatmap", title: "When you play PoE2", cls: "half", scoped: true, option: optHeatmap },
];

function optSkills(ctx, full) {
  if (inputEmpty()) return { empty: inputEmpty() };
  const binds = S.input.binds || {};
  const counts = actionCounts(ctx.scope, ctx);
  let rows = Object.entries(counts).filter(([a]) => full || binds[a]?.kind === "skill");
  if (!rows.length) return { empty: `No skill presses counted ${SCOPE_TEXT[ctx.scope]} yet.` };
  rows.sort((a, b) => b[1] - a[1]);
  if (!full) rows = rows.slice(0, 14);
  const total = rows.reduce((a, [, n]) => a + n, 0);
  const cats = rows.map(([a]) => `${binds[a]?.key || "?"}  ·  ${actionName(a)}`);
  const rich = {};
  const icons = rows.map(([a], i) => { const ic = gemIcon(S.slotNames[a]); if (ic) rich["i" + i] = { height: 18, width: 18, backgroundColor: { image: ic } }; return ic; });
  const kinds = full ? ["skill", "move", "ui"] : ["skill"];
  const kindName = { skill: "Skills", move: "Movement", ui: "Panels & UI" };
  const series = kinds.map((k, ki) => ({
    name: kindName[k], type: "bar", stack: "k", barMaxWidth: 16,
    itemStyle: Object.assign({ color: full ? PALETTE[ki] : GOLD }, barEnd(true)),
    data: rows.map(([a, n]) => ((binds[a]?.kind || "ui") === k ? n : null)),
    label: { show: true, position: "right", color: TXT, fontSize: 11, formatter: (p) => (p.value ? num(p.value) : "") },
  }));
  const opt = {
    grid: baseGrid({ right: 40 }),
    tooltip: { trigger: "item", formatter: (p) => `<b>${esc(p.name)}</b><br>${num(p.value)} presses · ${((100 * p.value) / total).toFixed(1)}%` },
    xAxis: { type: "value", splitNumber: 3 },
    yAxis: { type: "category", inverse: true, data: cats, axisLabel: { color: TXT, rich, formatter: (v) => { const i = cats.indexOf(v); return icons[i] ? `{i${i}|}  ${v}` : v; } } },
    series,
  };
  if (full) { opt.legend = { top: 4, left: 0 }; fullExtras(opt, { zoomY: rows.length > 25 }); }
  return { option: opt };
}
function footSkills() {
  const unnamed = Object.entries(S.input?.binds || {}).filter(([a, b]) => b.kind === "skill" && a.startsWith("use_bound_skill") && !S.slotNames[a]).length;
  return `<button class="btn ghost" data-slots>Name skills</button><span>${unnamed ? `${unnamed} slots unnamed · ` : ""}keys from your game settings</span>`;
}
function extraSkills(ctx) {
  const binds = S.input?.binds || {};
  const rows = Object.entries(binds).filter(([, b]) => b.kind === "skill").sort((a, b) => slotNo(a[0]) - slotNo(b[0]));
  const c = actionCounts(ctx.scope, ctx);
  return `<table class="data"><tr><th>Key</th><th>Skill</th><th>Presses (${SCOPE_TEXT[ctx.scope]})</th><th>All time</th></tr>${rows.map(([a, b]) =>
    `<tr><td>${esc(b.key)}</td><td>${esc(actionName(a))}</td><td>${num(c[a])}</td><td>${num(S.input.allTime.actions[a])}</td></tr>`).join("")}</table>`;
}

function optSkillTime(ctx, full) {
  if (inputEmpty()) return { empty: inputEmpty() };
  const binds = S.input.binds || {};
  const isSkill = (a) => binds[a]?.kind === "skill";
  const perMinute = ctx.scope === "session" || ctx.scope === "today";
  let points; // [[x, {action: n}]]
  if (perMinute) {
    const from = scopeFrom(ctx.scope, ctx.D.cur);
    const src = ctx.scope === "session" ? sessInput(ctx, ctx.D.cur) : S.input.session;
    points = (src?.actionMinutes || []).map(([m, acts]) => [Date.parse(m), acts]).filter(([t]) => t >= from - 60000);
  } else {
    const from = dayKey(scopeFrom(ctx.scope));
    points = Object.entries(S.input.allTime.dayActions || {}).filter(([d]) => d >= from).sort().map(([d, acts]) => [d, acts]);
  }
  const totals = {};
  for (const [, acts] of points) for (const [a, n] of Object.entries(acts)) if (isSkill(a)) totals[a] = (totals[a] || 0) + n;
  const actions = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
  if (!actions.length) return { empty: `No skill presses counted ${SCOPE_TEXT[ctx.scope]} yet.` };
  const colored = [], rest = [];
  for (const a of actions) (colorFor(a) ? colored : rest).push(a);
  colored.sort((a, b) => S.colorMap[a] - S.colorMap[b]);
  const mk = (name, color, fn) => ({
    name, type: "bar", stack: "s", barMaxWidth: perMinute ? 8 : 26, itemStyle: { color, borderColor: SURF, borderWidth: 1 },
    data: points.map(([x, acts]) => (perMinute ? [x, fn(acts) || 0] : fn(acts) || 0)), emphasis: { focus: "series" },
  });
  const series = colored.map((a) => mk(`${binds[a]?.key} · ${actionName(a)}`, PALETTE[S.colorMap[a]], (acts) => acts[a]));
  if (rest.length) series.push(mk("Other", OTHER, (acts) => rest.reduce((s, a) => s + (acts[a] || 0), 0)));
  const opt = {
    grid: baseGrid({ bottom: 6 }),
    legend: { type: "scroll", bottom: full ? 26 : 0, left: 0, textStyle: { color: TXT, fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: perMinute ? { type: "time", min: ctx.D.cur === ctx.D.real || ctx.scope !== "session" ? Math.min(points[0][0], Date.now() - 10 * 60000) : points[0][0], max: ctx.D.cur === ctx.D.real || ctx.scope !== "session" ? Date.now() + 60000 : points[points.length - 1][0] + 60000 } : { type: "category", data: points.map(([d]) => ddmm(Date.parse(d))) },
    yAxis: { type: "value", name: perMinute ? "per minute" : "per day", nameTextStyle: { color: MUTED, align: "left" }, splitNumber: 3 },
    series,
  };
  opt.grid.bottom = full ? 60 : 30;
  if (full) { fullExtras(opt, { zoomX: true }); opt.grid.bottom = 70; opt.legend.bottom = 32; }
  return { option: opt };
}

function optApm(ctx, full) {
  if (inputEmpty()) return { empty: inputEmpty() };
  const cur = ctx.D.cur;
  if (ctx.scope === "session" || ctx.scope === "today") {
    const live = ctx.scope !== "session" || cur === ctx.D.real;
    const m = new Map(((live ? S.input.session : sessInput(ctx, cur))?.minutes || []).map(([k, n]) => [Date.parse(k), n]));
    if (!m.size) return { empty: live ? "No inputs counted this session yet." : cur ? histNote(cur) : "No session for this character." };
    const start = Math.min(...m.keys()), end = live ? Math.floor(Date.now() / 60000) * 60000 : Math.max(...m.keys());
    const data = [];
    for (let t = start; t <= end; t += 60000) data.push([t, m.get(t) || 0]);
    const deaths = (cur?.deaths || []).filter((d) => d.t >= start);
    const opt = {
      grid: baseGrid(), tooltip: { trigger: "axis", formatter: (p) => `${hhmm(p[0].value[0])}<br><b>${p[0].value[1]}</b> actions` },
      xAxis: { type: "time", min: start, max: end + 60000 }, yAxis: { type: "value", splitNumber: 3 },
      series: [{ type: "line", data, showSymbol: false, lineStyle: { width: 2, color: GOLD }, itemStyle: { color: GOLD },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: "rgba(201,169,110,.35)" }, { offset: 1, color: "rgba(201,169,110,0)" }]) },
        markLine: deaths.length ? { symbol: "none", silent: false, lineStyle: { color: RED, type: "dashed", width: 1.5 }, label: { formatter: "death", color: "#e47a6a", fontSize: 10 }, data: deaths.map((d) => ({ xAxis: d.t, name: killerText(d.killer) })) } : undefined,
        markArea: full && cur ? { silent: false, itemStyle: { color: "rgba(255,255,255,.025)" }, label: { color: MUTED, fontSize: 10, position: "insideTop" },
          data: cur.blocks.filter((b, i) => b.zone && i % 2 === 1 && b.endT > start).map((b) => [{ xAxis: Math.max(b.zone.t, start), name: b.secs > 180 ? b.zone.name : "" }, { xAxis: b.endT }]) } : undefined,
      }],
    };
    if (full) fullExtras(opt, { zoomX: true });
    return { option: opt };
  }
  const from = dayKey(scopeFrom(ctx.scope));
  const days = Object.entries(S.input.allTime.days || {}).filter(([d]) => d >= from).sort();
  if (!days.length) return { empty: "No inputs counted in this range yet." };
  const opt = { grid: baseGrid(), tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: { type: "category", data: days.map(([d]) => ddmm(Date.parse(d))) }, yAxis: { type: "value", name: "inputs per day", nameTextStyle: { color: MUTED, align: "left" }, splitNumber: 3 },
    series: [{ type: "bar", data: days.map(([, n]) => n), barMaxWidth: 26, itemStyle: Object.assign({ color: GOLD }, barEnd()) }] };
  if (full) fullExtras(opt, { zoomX: days.length > 20 });
  return { option: opt };
}

// --- session overview: actions per minute + level ups, ascendancy, deaths + the areas in order ---
const ASC_COLOR = "#9887ef";
const X_PATH = "path://M2 0 L8 6 L14 0 L16 2 L10 8 L16 14 L14 16 L8 10 L2 16 L0 14 L6 8 L0 2 Z";
// Older sessions: per-minute counts saved by the server in data/history.sqlite3, keyed by launch time.
function launchKey(s) { return s.events.find((e) => e.type === "launch")?.ts || null; }
async function loadHistory() {
  try { S.hist.list = (await (await fetch("/api/history", { cache: "no-store" })).json()).sessions || {}; } catch { S.hist.list = S.hist.list || {}; }
  S.forceCharts = true;
  if (S.modal) renderModal(view(), true);
}
function histFor(s) {
  const key = launchKey(s);
  if (!key || !S.hist.list?.[key]) return null;
  const have = S.hist.data[key];
  if (have) return have === "loading" ? null : have;
  S.hist.data[key] = "loading";
  fetch(`/api/history?session=${encodeURIComponent(key)}`, { cache: "no-store" }).then((r) => r.json()).then((d) => {
    S.hist.data[key] = d;
    S.forceCharts = true;
    if (S.modal) renderModal(view());
  }).catch(() => { delete S.hist.data[key]; });
  return null;
}
function histNote(s) {
  if (S.hist.list && S.hist.list[launchKey(s)]) return "Loading saved actions per minute…";
  const first = Object.keys(S.hist.list || {}).sort()[0];
  return `No actions per minute saved for this session${first ? ` (saved from ${ddmm(Date.parse(first))} on)` : ""}.`;
}
function ascGroups(s) {
  const out = [];
  for (const e of s.events) {
    if (e.type !== "passive" || !e.asc) continue;
    const prev = out[out.length - 1];
    if (prev && e.t - prev.lastT < 120000) { prev.names.push(e.name); prev.lastT = e.t; }
    else out.push({ t: e.t, lastT: e.t, names: [e.name] });
  }
  return out;
}
function levelAt(s, t) {
  let lv = null; // only levels this session logged: older logs can miss level ups
  for (const e of s.levels) { if (e.t <= t) lv = e.level; else { if (lv == null) lv = e.level - 1; break; } }
  return lv;
}
function overviewData(ctx, s) {
  const zones = s.blocks.filter((b) => b.zone);
  const marks = [
    ...s.levels.map((e) => ({ t: e.t, kind: "level", e, text: `Reached level ${e.level}` })),
    ...ascGroups(s).map((g) => {
      const c = {}; g.names.forEach((n) => (c[n] = (c[n] || 0) + 1));
      return { t: g.t, kind: "asc", text: `Ascendancy: ${Object.entries(c).map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(", ")}` };
    }),
    ...s.deaths.map((e) => ({ t: e.t, kind: "death", e, text: `${e.char} was slain · ${killerText(e.killer)}` })),
    ...s.kills.map((e) => ({ t: e.t, kind: "kills", e, text: `Monster kills: ${num(e.total)}${e.gained != null ? ` (+${num(e.gained)} ${sinceText(e.prev, e.t)})` : ""}` })),
  ].sort((a, b) => a.t - b.t);
  for (const m of marks) m.zone = blockOf(s, m).zone;
  let apm = [], apmMap = null, zoneInputs = () => null;
  const live = s === (ctx.D.real || ctx.D.cur) && inputOk() && S.input.session.minutes?.length, saved = !live && histFor(s);
  if (live) {
    apmMap = new Map(S.input.session.minutes.map(([k, n]) => [Date.parse(k), n]).filter(([t]) => t >= s.start - 60000 && t <= s.end));
    const zi = S.input.session.zones || {};
    zoneInputs = (z) => zi[z.id];
  } else if (saved) {
    apmMap = new Map(saved.minutes.map(([k, n]) => [Date.parse(k), n]).filter(([t]) => t >= s.start - 60000 && t <= s.end + 120000));
    zoneInputs = (z) => saved.zones[z.ts];
  }
  if (apmMap?.size) {
    const keys = [...apmMap.keys()], first = Math.min(...keys);
    const last = live ? Math.min(Math.floor(s.end / 60000) * 60000, Math.max(...keys, Math.floor(Date.now() / 60000) * 60000)) : Math.max(...keys);
    for (let t = first; t <= last; t += 60000) apm.push([t, apmMap.get(t) || 0]);
  } else apmMap = null;
  // alt-tabbed or idle stretches longer than a minute
  const away = [];
  let at = s.start;
  for (const [a, b] of s.active) { if (a - at > 60000) away.push([at, a]); at = b; }
  if (s.end - at > 60000) away.push([at, s.end]);
  return { zones, marks, apm, apmMap, away, zoneInputs };
}
// The card shows the current session. Fullscreen can also show every session on one chart: sessions are
// placed end to end (the days between them cut out), so the zoom slider scrubs through all of them.
const OV_GAP = 3 * 60000;
function ovSessions(ctx, full) {
  if (full && S.ovMode === "all") return ctx.D.list.filter((s) => s.blocks.length > 1 || s === ctx.D.cur);
  // the card and "this session": the selected character's latest session
  return ctx.D.cur ? [ctx.D.cur] : [];
}
function ovBuild(ctx, full) {
  const list = ovSessions(ctx, full);
  if (!list.length) return null;
  let x = list[0].start;
  const segs = list.map((s, i) => {
    const d = overviewData(ctx, s);
    const b = Math.max(s.end, s.start + 60000, d.apm.length ? d.apm[d.apm.length - 1][0] + 60000 : 0);
    const g = { i, s, d, a: s.start, b, x0: x };
    x += b - s.start + OV_GAP;
    return g;
  });
  const X = (g, t) => g.x0 + (Math.min(Math.max(t, g.a), g.b) - g.a);
  const at = (v) => {
    let g = segs[0];
    for (const c of segs) { if (c.x0 <= v) g = c; else break; }
    return { g, t: g.a + (v - g.x0), gap: v - g.x0 > g.b - g.a };
  };
  return { segs, multi: list.length > 1, start: segs[0].x0, end: x - OV_GAP, X, at };
}
function optOverview(ctx, full) {
  const V = ovBuild(ctx, full);
  if (!V) return { empty: "No session logged yet." };
  if (full) S.ovView = V;
  const { segs, multi, start, X, at } = V;
  const zones = [], marks = [], away = [], apm = [];
  let field = 0;
  for (const g of segs) {
    const d = g.d;
    for (const b of d.zones) zones.push({ b, g, x0: X(g, b.zone.t), x1: X(g, Math.min(b.endT, g.b)), field: b.zone.town ? 0 : field++ });
    for (const m of d.marks) marks.push({ ...m, g, x: X(g, m.t) });
    for (const [a, b] of d.away) away.push([X(g, a), X(g, b)]);
    if (d.apm.length) {
      if (apm.length) apm.push([g.x0 - OV_GAP / 2, null]); // break the line between sessions
      for (const [t, n] of d.apm) apm.push([X(g, t), n]);
    }
  }
  const one = segs[0].s;
  if (!zones.length && !apm.length) return { empty: "Nothing logged in this session yet." };
  const end = Math.max(V.end, start + 60000);
  // all sessions: scale to the zoomed-in part, so one session does not look flat next to the busiest one
  const vis = full && multi && S.ovZoom ? [start + ((end - start) * S.ovZoom[0]) / 100, start + ((end - start) * S.ovZoom[1]) / 100] : null;
  const peak = apm.reduce((m, [x, n]) => (vis && (x < vis[0] || x > vis[1]) ? m : Math.max(m, n || 0)), 0);
  const step = peak > 150 ? 50 : 10, top = apm.length ? Math.max(10, Math.ceil((peak * 1.35) / step) * step) : 10;
  const STRIP = full ? 42 : 30, right = full ? (multi ? 56 : 30) : 14;
  const kinds = { level: { y: top * 0.93 }, asc: { y: top * 0.8 }, death: { y: top * 0.8 }, kills: { y: top * 0.66 } };
  const pts = (k) => marks.filter((m) => m.kind === k).map((m, i) => ({ value: [m.x, kinds[k].y * (k === "asc" && i % 2 ? 0.85 : 1)], m }));
  // vertical lines through every mark only for one session: across all sessions they turn into a wall
  const vline = (k, style) => (multi && k !== "asc" ? undefined : { symbol: "none", silent: true, label: { show: false }, lineStyle: style, data: marks.filter((m) => m.kind === k).map((m) => ({ xAxis: m.x })) });
  const when = (t) => (multi ? `${DOW[new Date(t).getDay()]} ${ddmm(t)} ${hhmm(t)}` : hhmm(t));
  const tip = (p) => {
    const v = Array.isArray(p) ? p[0]?.axisValue : p?.value?.[0];
    if (v == null) return "";
    const { g, t, gap } = at(v);
    if (gap) return "";
    const s = g.s, b = blockOf(s, { t }), mins = g.d.apmMap;
    const out = [`<b>${when(t)}</b>${b.zone ? ` · ${esc(b.zone.name)} <span style="color:${MUTED}">${esc([b.zone.act, `area lvl ${b.zone.areaLevel}`].filter(Boolean).join(" · "))}</span>` : ""}`];
    const lv = levelAt(s, t);
    const bits = [];
    if (multi && s.char) bits.push(esc(s.char));
    if (lv != null) bits.push(`Level ${lv}`);
    if (mins) bits.push(`${num(mins.get(Math.floor(t / 60000) * 60000) || 0)} actions/min`);
    if (bits.length) out.push(bits.join(" · "));
    // without per-minute counts, show marks near the pointer: 1/120 of the visible width
    const tol = ((end - start) * (full && S.ovZoom ? (S.ovZoom[1] - S.ovZoom[0]) / 100 : 1)) / 120;
    const m0 = Math.floor(t / 60000) * 60000;
    const col = { level: GOLD, asc: ASC_COLOR, death: RED, kills: KILL_COLOR };
    for (const m of marks) if (m.g === g && (mins ? m.t >= m0 && m.t < m0 + 60000 : Math.abs(m.x - v) <= tol)) out.push(`<span style="color:${col[m.kind]}">●</span> ${hms(m.t)} ${esc(m.text)}`);
    return out.join("<br>");
  };
  const series = [];
  // alt-tabbed / idle shading on its own data-less series, so it shows with or without action counts
  if (away.length) series.push({ name: "away", type: "line", data: [], silent: true, tooltip: { show: false },
    markArea: { silent: true, itemStyle: { color: "rgba(143,130,109,.07)" }, label: { show: full && !multi, color: "#5f5546", fontSize: 10, position: "insideTop", formatter: "away" },
      data: away.map(([a, b]) => [{ xAxis: a }, { xAxis: b }]) } });
  if (multi) series.push({ name: "sessions", type: "line", data: [], silent: true, tooltip: { show: false },
    markLine: { symbol: "none", silent: true, label: { show: false }, lineStyle: { color: "#6b5636", type: "solid", width: 1, opacity: 0.45 }, data: segs.slice(1).map((g) => ({ xAxis: g.x0 - OV_GAP / 2 })) } });
  if (apm.length) series.push({
    name: "Actions/min", type: "line", data: apm, showSymbol: false, connectNulls: false, lineStyle: { width: multi ? 1.5 : 2, color: GOLD }, itemStyle: { color: GOLD },
    areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: "rgba(201,169,110,.35)" }, { offset: 1, color: "rgba(201,169,110,0)" }]) },
  });
  series.push(
    { name: "Level up", type: "scatter", data: pts("level"), symbol: "diamond", symbolSize: full ? 12 : 10, z: 5,
      itemStyle: { color: GOLD, borderColor: SURF, borderWidth: 1.5 }, labelLayout: { hideOverlap: true },
      label: { show: true, position: "top", color: "#e8cf98", fontSize: 11, fontWeight: 600, formatter: (p) => p.data.m.e.level },
      markLine: vline("level", { color: GOLD, type: "dotted", width: 1, opacity: 0.55 }) },
    { name: "Ascendancy", type: "scatter", data: pts("asc"), symbol: "pin", symbolSize: full ? 26 : 22, z: 6,
      itemStyle: { color: ASC_COLOR }, labelLayout: { hideOverlap: true },
      label: { show: true, position: "right", color: "#c4baf5", fontSize: 11, formatter: (p) => full ? p.data.m.text.replace("Ascendancy: ", "") : "Ascendancy" },
      markLine: vline("asc", { color: ASC_COLOR, type: "solid", width: 1.5, opacity: 0.8 }) },
    { name: "Death", type: "scatter", data: pts("death"), symbol: X_PATH, symbolSize: full ? 12 : 10, z: 6,
      itemStyle: { color: RED }, markLine: vline("death", { color: RED, type: "dashed", width: 1.5 }) },
    { name: "Kill count", type: "scatter", data: pts("kills"), symbol: "triangle", symbolSize: full ? 12 : 10, z: 5,
      itemStyle: { color: KILL_COLOR, borderColor: SURF, borderWidth: 1.5 }, labelLayout: { hideOverlap: true },
      label: { show: true, position: "top", color: "#f0a070", fontSize: 11, formatter: (p) => p.data.m.e.gained != null ? `+${num(p.data.m.e.gained)}` : num(p.data.m.e.total) },
      markLine: vline("kills", { color: KILL_COLOR, type: "dotted", width: 1, opacity: 0.5 }) },
    { name: "Areas", type: "custom", xAxisIndex: 1, yAxisIndex: 1, data: zones.map((z, i) => [z.x0, z.x1, i]), encode: { x: [0, 1] },
      renderItem: (params, api) => {
        const z = zones[api.value(2)], b = z.b, cs = params.coordSys;
        const x0 = api.coord([api.value(0), 0])[0], x1 = api.coord([api.value(1), 0])[0];
        const r = echarts.graphic.clipRectByRect({ x: x0, y: cs.y, width: Math.max(1, x1 - x0), height: cs.height }, cs);
        if (!r) return;
        const died = b.items.some((i) => i.type === "death" && !i.other);
        const kids = [{ type: "rect", shape: { x: r.x, y: r.y, width: r.width, height: r.height, r: 2 },
          style: { fill: b.zone.town ? "#1c322e" : z.field % 2 ? "#3a2c1a" : "#2b2116", stroke: b.live ? GOLD : SURF, lineWidth: 1 } }];
        if (died) kids.push({ type: "rect", shape: { x: r.x + 1, y: r.y + r.height - 3, width: Math.max(1, r.width - 2), height: 3 }, style: { fill: RED } });
        if (r.width > 30) kids.push({ type: "text", silent: true, style: { text: b.zone.name, x: r.x + 5, y: r.y + r.height / 2, verticalAlign: "middle",
          fill: b.zone.town ? "#9cc7bf" : TXT, font: `${full ? 12 : 11}px ${SANS}`, width: r.width - 10, overflow: "truncate", ellipsis: "…" } });
        return { type: "group", children: kids };
      } },
  );
  const axisType = multi ? "value" : "time";
  const opt = {
    legend: { top: 0, right: full ? 90 : 0, data: ["Actions/min", "Level up", "Ascendancy", "Death", "Kill count"].filter((n) => series.some((x) => x.name === n && x.data.length)), textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "line", lineStyle: { color: MUTED, type: "dashed" } }, formatter: tip },
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { formatter: (p) => when(at(p.value).t) } },
    grid: [{ left: 46, right, top: full ? 44 : 30, bottom: STRIP + (full ? 64 : 24) }, { left: 46, right, height: STRIP, bottom: full ? 46 : 20 }],
    xAxis: [
      { type: axisType, min: start, max: end, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false } },
      { type: axisType, gridIndex: 1, min: start, max: end, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
        axisLabel: { color: MUTED, hideOverlap: true, formatter: (v) => when(at(v).t) } },
    ],
    yAxis: [
      { type: "value", max: top, splitNumber: 3, name: apm.length ? "actions/min" : "", nameTextStyle: { color: MUTED, align: "left" }, axisLabel: { show: !!apm.length } },
      { type: "value", gridIndex: 1, min: 0, max: 1, show: false },
    ],
    series,
  };
  if (!apm.length) opt.graphic = [{ type: "text", left: "center", top: "38%", silent: true, style: { fill: "#5f5546", font: `13px ${SANS}`,
    text: multi ? "No actions per minute saved for these sessions." : one === ctx.D.real ? (inputEmpty() || "No actions counted this session yet.") : histNote(one) } }];
  if (full) fullExtras(opt, { zoomX: [0, 1] });
  return { option: opt, hint: multi ? ovAllHint(segs) : ovHint(ctx, segs[0]) };
}
function ovHint(ctx, g) {
  const s = g.s, lv = s.levels, char = lv[lv.length - 1]?.char || s.char;
  return [`${DOW[new Date(s.start).getDay()]} ${ddmm(s.start)} ${hhmm(s.start)}–${s.live ? "now" : hhmm(s.end)}`, `${dur(s.activeSecs)} played`,
    char, lv.length ? `lvl ${lv[0].level - 1}→${lv[lv.length - 1].level}` : "", `${g.d.zones.filter((b) => !b.zone.town).length} areas`,
    s.deaths.length ? `${s.deaths.length} death${s.deaths.length > 1 ? "s" : ""}` : "", killsShort(s), !g.d.apm.length && s !== ctx.D.real ? histNote(s) : ""].filter(Boolean).join(" · ");
}
function ovAllHint(segs) {
  const first = segs[0].s, last = segs[segs.length - 1].s;
  const played = segs.reduce((a, g) => a + g.s.activeSecs, 0), lv = segs.reduce((a, g) => a + g.s.levels.length, 0), dt = segs.reduce((a, g) => a + g.s.deaths.length, 0);
  return [`${segs.length} sessions`, ...(first.char && segs.every((g) => g.s.char === first.char) && selChar() ? [first.char] : []), `${ddmm(first.start)}/${new Date(first.start).getFullYear()} – ${ddmm(last.start)}/${new Date(last.start).getFullYear()}`,
    `${dur(played)} played`, `+${lv} levels`, dt ? `${dt} deaths` : "", "breaks between sessions cut out"].filter(Boolean).join(" · ");
}
function ctlOverview() {
  return `<div class="seg">${[["session", "This session"], ["all", "All sessions"]].map(([k, v]) => `<button data-ovmode="${k}" class="${S.ovMode === k ? "on" : ""}">${v}</button>`).join("")}</div>`;
}
function extraOverview(ctx) {
  const V = S.ovView;
  if (!V) return "";
  const col = { level: GOLD, asc: ASC_COLOR, death: RED, kills: KILL_COLOR };
  if (V.multi) {
    return `<p class="muted">Click a session to zoom to it.</p><table class="data"><tr><th>Session</th><th>Played</th><th>Character</th><th>Levels</th><th>Deaths</th><th>Areas</th><th>Kills</th><th>APM</th></tr>${V.segs.slice().reverse().map((g) => {
      const s = g.s, lv = s.levels;
      return `<tr class="jump" data-ovjump="${g.i}"><td>${DOW[new Date(s.start).getDay()]} ${ddmm(s.start)}/${String(new Date(s.start).getFullYear()).slice(2)} ${hhmm(s.start)}–${s.live ? "now" : hhmm(s.end)}</td>
        <td>${dur(s.activeSecs)}</td><td>${esc(s.char || "")}</td><td>${lv.length ? `${lv[0].level - 1} → ${lv[lv.length - 1].level}` : ""}</td>
        <td>${s.deaths.length || ""}</td><td>${g.d.zones.filter((b) => !b.zone.town).length}</td><td>${killsShort(s).replace(" kills", "")}</td><td>${g.d.apm.length ? "✓" : ""}</td></tr>`;
    }).join("")}</table>`;
  }
  const g = V.segs[0], s = g.s, { zones, marks, zoneInputs } = g.d;
  const short = (m) => m.kind === "level" ? `Level ${m.e.level}` : m.kind === "death" ? "Died" : m.kind === "kills" ? (m.e.gained != null ? `+${num(m.e.gained)} kills` : `${num(m.e.total)} kills`) : m.text;
  return `<table class="data"><tr><th>Entered</th><th>Area</th><th>Act</th><th>Area lvl</th><th>Time</th><th>Char level</th><th>Inputs</th><th>Events</th></tr>${zones.slice().reverse().map((b) => {
    const z = b.zone, here = marks.filter((m) => m.zone === z);
    const a = levelAt(s, z.t), e = levelAt(s, b.endT);
    return `<tr${z.town ? ' class="muted"' : ""}><td>${hms(z.t)}</td><td>${esc(z.name)}</td><td>${esc(z.act || "")}</td><td>${z.areaLevel}</td><td>${dur(b.secs)}${b.live ? " so far" : ""}</td>
      <td>${a == null ? "" : a === e ? a : `${a} → ${e}`}</td><td>${zoneInputs(z) ? num(zoneInputs(z)) : ""}</td>
      <td>${here.map((m) => `<span style="color:${col[m.kind]}" title="${esc(hms(m.t) + " " + m.text)}">${esc(short(m))}</span>`).join(", ")}</td></tr>`;
  }).join("")}</table>`;
}

function levelPoints(list, char) {
  let clock = 0;
  const pts = [];
  for (const s of list) {
    if (s.char !== char && !s.levels.some((e) => e.char === char)) continue;
    for (const e of s.levels) if (e.char === char) pts.push({ x: (clock + activeBetween(s, s.start, e.t)) / 3.6e6, y: e.level, t: e.t });
    clock += s.activeSecs * 1000;
  }
  if (pts.length) pts.push({ x: clock / 3.6e6, y: pts[pts.length - 1].y, t: null });
  return pts;
}
function ctlLevel(ctx) {
  const chars = Object.entries(S.state?.chars || {}).sort((a, b) => b[1].level - a[1].level);
  const sel = S.modalOpts.levelChars || [selChar() || S.state?.char];
  return chars.map(([n, c]) => `<label><input type="checkbox" data-levelchar="${esc(n)}" ${sel.includes(n) ? "checked" : ""}> ${esc(n)} <span class="muted">${esc(c.cls)} ${c.level}</span></label>`).join("");
}
function optLevel(ctx, full) {
  const chars = full ? (S.modalOpts.levelChars || [selChar() || S.state?.char]) : [selChar() || S.state?.char];
  const series = chars.filter(Boolean).slice(0, 7).map((ch) => {
    const pts = levelPoints(ctx.D.all || ctx.D.list, ch);
    return { name: ch, type: "line", step: "end", data: pts.map((p) => [+p.x.toFixed(3), p.y, p.t]), showSymbol: full, symbolSize: 8,
      lineStyle: { width: 2, color: full ? colorFor("char:" + ch) || OTHER : GOLD }, itemStyle: { color: full ? colorFor("char:" + ch) || OTHER : GOLD, borderColor: SURF, borderWidth: 2 } };
  }).filter((s) => s.data.length > 1);
  if (!series.length) return { empty: "Not enough level ups logged yet." };
  const opt = {
    grid: baseGrid({ bottom: 20 }),
    tooltip: { trigger: "item", formatter: (p) => `<b>${esc(p.seriesName)}</b><br>Level ${p.value[1]}<br>${p.value[0].toFixed(1)} h played${p.value[2] ? `<br>${ddmm(p.value[2])} ${hhmm(p.value[2])}` : " (now)"}` },
    xAxis: { type: "value", name: "hours played", nameLocation: "end", nameTextStyle: { color: MUTED }, splitLine: { show: false } },
    yAxis: { type: "value", min: (v) => Math.max(1, v.min - 1), splitNumber: 4 },
    series,
  };
  if (series.length > 1) opt.legend = { top: 4, left: 0 };
  if (full) fullExtras(opt, { zoomX: true });
  return { option: opt, hint: series.length === 1 ? `${series[0].name} · played time estimated from sessions` : "" };
}

function areaAgg(ctx) {
  const from = scopeFrom(ctx.scope, ctx.D.cur);
  const agg = new Map();
  for (const s of ctx.D.list) for (const b of s.blocks) {
    if (!b.zone || b.zone.t < from || (ctx.scope === "session" && s.id !== ctx.D.cur?.id)) continue;
    const a = agg.get(b.zone.name) || { secs: 0, town: b.zone.town, visits: 0, act: b.zone.act, deaths: 0 };
    a.secs += b.secs; a.visits++;
    a.deaths += b.items.filter((i) => i.type === "death" && !i.other).length;
    agg.set(b.zone.name, a);
  }
  return [...agg.entries()].sort((a, b) => b[1].secs - a[1].secs);
}
function optAreas(ctx, full) {
  const all = areaAgg(ctx);
  if (!all.length) return { empty: "No areas in this range." };
  const rows = full ? all : all.slice(0, 10);
  const cats = rows.map(([n]) => n);
  const mk = (name, town, color) => ({ name, type: "bar", stack: "a", barMaxWidth: 14, itemStyle: Object.assign({ color }, barEnd(true)),
    data: rows.map(([, a]) => (a.town === town ? +(a.secs / 60).toFixed(1) : null)) });
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "item", formatter: (p) => { const a = all.find(([n]) => n === p.name)[1]; return `<b>${esc(p.name)}</b><br>${dur(a.secs)} · ${a.visits} visit${a.visits > 1 ? "s" : ""}${a.deaths ? ` · ${a.deaths} death${a.deaths > 1 ? "s" : ""}` : ""}${a.act ? `<br>${esc(a.act)}` : ""}`; } },
    xAxis: { type: "value", name: "min", nameTextStyle: { color: MUTED }, splitNumber: 3 },
    yAxis: { type: "category", inverse: true, data: cats, axisLabel: { color: TXT, width: 130, overflow: "truncate" } },
    series: [mk("Field", false, PALETTE[3]), mk("Town / hideout", true, PALETTE[2])],
  };
  if (full) { opt.yAxis.axisLabel.width = 220; fullExtras(opt, { zoomY: rows.length > 25 }); opt.legend.top = 6; opt.legend.right = 90; }
  return { option: opt };
}
function extraAreas(ctx) {
  return `<table class="data"><tr><th>Area</th><th>Act</th><th>Time</th><th>Visits</th><th>Deaths</th></tr>${areaAgg(ctx).map(([n, a]) =>
    `<tr><td>${esc(n)}</td><td>${esc(a.act || "")}</td><td>${dur(a.secs)}</td><td>${a.visits}</td><td>${a.deaths || ""}</td></tr>`).join("")}</table>`;
}

function deathsIn(ctx) {
  const from = scopeFrom(ctx.scope, ctx.D.cur);
  const out = [];
  for (const s of ctx.D.list) {
    if (ctx.scope === "session" && s.id !== ctx.D.cur?.id) continue;
    for (const b of s.blocks) for (const it of b.items) if (it.type === "death" && !it.other && it.t >= from) out.push({ ...it, zone: b.zone });
  }
  return out;
}
function optDeaths(ctx, full) {
  const ds = deathsIn(ctx);
  if (!ds.length) return { empty: `No deaths ${SCOPE_TEXT[ctx.scope]}.` };
  const by = new Map();
  for (const d of ds) { const k = d.zone?.name || "Unknown area"; (by.get(k) || by.set(k, []).get(k)).push(d); }
  const rows = [...by.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, full ? 50 : 8);
  const opt = {
    grid: baseGrid({ right: 30 }),
    tooltip: { trigger: "item", formatter: (p) => { const list = by.get(p.name); return `<b>${esc(p.name)}</b> · ${list.length} death${list.length > 1 ? "s" : ""}<br>${list.slice(-6).map((d) => `${ddmm(d.t)} ${hhmm(d.t)} ${esc(d.char)} – ${esc(killerText(d.killer))}`).join("<br>")}`; } },
    xAxis: { type: "value", minInterval: 1, splitNumber: 3 },
    yAxis: { type: "category", inverse: true, data: rows.map(([n]) => n), axisLabel: { color: TXT, width: 130, overflow: "truncate" } },
    series: [{ type: "bar", barMaxWidth: 14, data: rows.map(([, l]) => l.length), itemStyle: Object.assign({ color: RED }, barEnd(true)),
      label: { show: true, position: "right", color: TXT, fontSize: 11 } }],
  };
  if (full) { opt.yAxis.axisLabel.width = 220; fullExtras(opt, { zoomY: rows.length > 25 }); }
  return { option: opt };
}
function footDeaths(ctx) {
  const ds = deathsIn(ctx);
  const d = ds[ds.length - 1];
  return d ? `<span>Last: ${esc(d.zone?.name || "?")} at ${hhmm(d.t)} · ${esc(killerText(d.killer))}</span>` : "<span>The log does not name the killer. These are hints.</span>";
}
function extraDeaths(ctx) {
  const ds = deathsIn(ctx).reverse();
  return `<table class="data"><tr><th>When</th><th>Character</th><th>Area</th><th>Likely cause</th><th>Also nearby</th></tr>${ds.map((d) =>
    `<tr><td>${ddmm(d.t)} ${hms(d.t)}</td><td>${esc(d.char)}</td><td>${esc(d.zone?.name || "?")}${d.zone ? ` <span class="muted">lvl ${d.zone.areaLevel}</span>` : ""}</td><td>${esc(killerText(d.killer))}</td><td class="muted">${esc([...(d.killer?.voices || []).map((v) => "heard " + v)].join(", "))}</td></tr>`).join("")}</table>
    <p class="muted">The game log only says that you died. Likely causes come from monsters the log mentions in the 30 seconds before, or from the area's boss.</p>`;
}

function optPerLevel(ctx, full) {
  const pc = selChar() || S.state?.char;
  const pts = levelPoints(ctx.D.all || ctx.D.list, pc).filter((p) => p.t);
  if (pts.length < 2) return { empty: "Not enough level ups logged yet." };
  const rows = [];
  for (let i = 1; i < pts.length; i++) rows.push([`${pts[i].y}`, +((pts[i].x - pts[i - 1].x) * 60).toFixed(1)]);
  const shown = full ? rows : rows.slice(-15);
  const avg = shown.reduce((a, [, m]) => a + m, 0) / shown.length;
  const opt = {
    grid: baseGrid(), tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (p) => `Level ${p[0].name}<br><b>${p[0].value}</b> min of play` },
    xAxis: { type: "category", data: shown.map(([l]) => l), name: "level", nameTextStyle: { color: MUTED } },
    yAxis: { type: "value", name: "min", nameTextStyle: { color: MUTED }, splitNumber: 3 },
    series: [{ type: "bar", data: shown.map(([, m]) => m), barMaxWidth: 22, itemStyle: Object.assign({ color: GOLD }, barEnd()),
      markLine: { symbol: "none", lineStyle: { color: MUTED, type: "dashed" }, label: { color: MUTED, formatter: `avg ${avg.toFixed(0)} min`, position: "insideEndTop" }, data: [{ yAxis: +avg.toFixed(1) }] } }],
  };
  if (full) fullExtras(opt, { zoomX: rows.length > 30 });
  return { option: opt, hint: pc || "" };
}

function dailyHours(list, activeOnly = true) {
  const m = new Map();
  for (const s of list) for (const [a, b] of activeOnly ? s.active : [[s.start, s.end]]) eachHour(a, b, (h, secs) => { const k = dayKey(h); m.set(k, (m.get(k) || 0) + secs / 3600); });
  return m;
}
function optDaily(ctx, full) {
  const m = dailyHours(ctx.D.list), open = dailyHours(ctx.D.list, false);
  if (!open.size) return { empty: "No sessions yet." };
  const keys = [...open.keys()].sort();
  const start = full ? Date.parse(keys[0] + "T00:00:00") : Date.now() - 29 * 864e5;
  const days = [];
  for (let t = new Date(new Date(start).toDateString()).getTime(); t <= Date.now(); t += 864e5) days.push(dayKey(t));
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (p) => `${p[0].name}<br><b>${dur(p[0].value * 3600)}</b> played${p[1]?.value ? `<br>${dur(p[1].value * 3600)} open, alt-tabbed or idle` : ""}` },
    xAxis: { type: "category", data: days.map((d) => ddmm(Date.parse(d + "T12:00:00"))) },
    yAxis: { type: "value", name: "hours", nameTextStyle: { color: MUTED }, splitNumber: 3 },
    series: [
      { name: "Playing", type: "bar", stack: "d", data: days.map((d) => +(m.get(d) || 0).toFixed(2)), barMaxWidth: 18, itemStyle: { color: GOLD, borderColor: SURF, borderWidth: 1 } },
      { name: "Open, not playing", type: "bar", stack: "d", data: days.map((d) => +Math.max(0, (open.get(d) || 0) - (m.get(d) || 0)).toFixed(2)), barMaxWidth: 18, itemStyle: Object.assign({ color: "#4a4033", borderColor: SURF, borderWidth: 1 }, barEnd()) },
    ],
  };
  if (full) fullExtras(opt, { zoomX: days.length > 40 });
  return { option: opt, hint: full ? "" : "last 30 days" };
}

function optHeatmap(ctx, full) {
  const scope = ctx.scope === "session" ? "all" : ctx.scope;
  const from = scopeFrom(scope, ctx.D.cur);
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const s of ctx.D.list) for (const [a, b] of s.active) if (b >= from) eachHour(Math.max(a, from), b, (h, secs) => {
    const d = new Date(h); grid[(d.getDay() + 6) % 7][d.getHours()] += secs / 60;
  });
  const data = [];
  let max = 0;
  grid.forEach((row, y) => row.forEach((v, x) => { data.push([x, y, Math.round(v)]); max = Math.max(max, v); }));
  if (!max) return { empty: "No sessions in this range." };
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const opt = {
    grid: baseGrid({ bottom: 44 }),
    tooltip: { formatter: (p) => `${days[p.value[1]]} ${pad(p.value[0])}:00–${pad((p.value[0] + 1) % 24)}:00<br><b>${p.value[2]} min</b> played in PoE2${scope === "all" ? " (all weeks added up)" : ""}` },
    xAxis: { type: "category", data: [...Array(24).keys()].map((h) => pad(h)), splitArea: { show: false } },
    yAxis: { type: "category", data: days, inverse: true },
    visualMap: { min: 0, max: Math.ceil(max), calculable: false, orient: "horizontal", left: "center", bottom: 0, itemHeight: 120, itemWidth: 10,
      text: ["more", "less"], textStyle: { color: MUTED }, inRange: { color: ["#1d1913", "#4a3a22", "#8a6a3a", "#c9a96e", "#f0dcae"] } },
    series: [{ type: "heatmap", data, itemStyle: { borderColor: SURF, borderWidth: 2, borderRadius: 2 }, emphasis: { itemStyle: { borderColor: GOLD } } }],
  };
  if (full) fullExtras(opt, {});
  return { option: opt, hint: (scope !== ctx.scope ? "all time · " : "") + "active PoE2 time" };
}

// --- card plumbing ---
function buildCards() {
  $("chartGrid").innerHTML = CHARTS.map((c) => `<section class="frame card ${c.cls || ""}" data-chart="${c.id}">
    <div class="card-head"><h3>${c.title}</h3><span class="hint" id="hint-${c.id}"></span><button class="icon-btn" data-full="${c.id}" title="Fullscreen">⤢</button></div>
    <div class="chart-wrap"><div class="chart" id="chart-${c.id}"></div><div class="placeholder" id="ph-${c.id}" hidden></div></div>
    ${c.foot ? `<div class="card-foot" id="foot-${c.id}"></div>` : ""}</section>`).join("");
  for (const c of CHARTS) S.charts[c.id] = echarts.init($("chart-" + c.id), "poe");
  const ro = new ResizeObserver((entries) => entries.forEach((en) => echarts.getInstanceByDom(en.target)?.resize()));
  for (const c of CHARTS) ro.observe($("chart-" + c.id));
}
function applyChart(chart, res, phEl) {
  if (res.empty) { chart.clear(); chart.__drawn = false; phEl.hidden = false; phEl.textContent = res.empty; return; }
  phEl.hidden = true;
  const prev = chart.__drawn && chart.getOption();
  if (prev?.legend?.[0]?.selected && res.option.legend) res.option.legend.selected = prev.legend[0].selected;
  res.option.animation = !chart.__drawn;
  chart.setOption(res.option, { notMerge: true });
  chart.__drawn = true;
}
function renderCharts(D) {
  const ctx = { D, scope: S.chartScope };
  for (const c of CHARTS) {
    if (!S.forceCharts && $("chart-" + c.id).matches(":hover")) continue; // keep tooltips steady while pointing
    const res = c.option(ctx, false);
    applyChart(S.charts[c.id], res, $("ph-" + c.id));
    let hint = res.hint ?? (c.scoped ? SCOPE_TEXT[S.chartScope] : "");
    if (D.char && c.input && S.chartScope !== "session") hint += " · all characters (inputs are counted per day, not per character)";
    else if (D.char && !c.input && c.id !== "overview" && c.id !== "level" && c.id !== "perLevel") hint += (hint ? " · " : "") + D.char;
    $("hint-" + c.id).textContent = hint;
    if (c.foot) $("foot-" + c.id).innerHTML = c.foot(ctx);
  }
  if (S.modal) renderModal(D);
  document.querySelectorAll("#chartScope button").forEach((b) => b.classList.toggle("on", b.dataset.scope === S.chartScope));
}
function openModal(id) {
  S.modal = { id, chart: null };
  if (id === "overview") loadHistory();
  S.ovZoom = null;
  $("modal").hidden = false;
  S.modal.chart = echarts.init($("modalChart"), "poe");
  S.modal.chart.on("datazoom", () => {
    const z = S.modal?.chart.getOption().dataZoom?.[0];
    if (z) S.ovZoom = [z.start, z.end];
    // all sessions: redraw once scrubbing stops, so the actions/min scale fits what is in view
    clearTimeout(S.ovZoomTimer);
    if (S.modal?.id === "overview" && S.ovMode === "all") S.ovZoomTimer = setTimeout(() => S.modal && renderModal(view()), 350);
  });
  renderModal(view(), true);
}
function closeModal() {
  if (!S.modal) return;
  S.modal.chart.dispose();
  S.modal = null; S.ovView = null;
  $("modal").hidden = true;
}
function renderModal(D, first) {
  const c = CHARTS.find((x) => x.id === S.modal.id);
  const ctx = { D, scope: S.chartScope };
  $("modalTitle").textContent = c.title;
  if (first || c.controls) {
    const scopeSeg = c.scoped ? `<div class="seg" id="modalScope">${Object.entries(SCOPE_TEXT).map(([k, v]) => `<button data-mscope="${k}" class="${k === S.chartScope ? "on" : ""}">${v}</button>`).join("")}</div>` : "";
    if (first || !$("modalControls").contains(document.activeElement)) $("modalControls").innerHTML = scopeSeg + (c.controls ? c.controls(ctx) : "");
  }
  const res = c.option(ctx, true);
  const chart = S.modal.chart;
  const prevZoom = !first && chart.getOption()?.dataZoom?.map((z) => ({ start: z.start, end: z.end }));
  let ph = $("modalChart").querySelector(".placeholder");
  if (!ph) { ph = document.createElement("div"); ph.className = "placeholder"; $("modalChart").appendChild(ph); }
  if (!res.empty && prevZoom && res.option.dataZoom) res.option.dataZoom.forEach((z, i) => prevZoom[i] && Object.assign(z, prevZoom[i]));
  applyChart(chart, res, ph);
  $("modalExtra").innerHTML = c.extra && !res.empty ? c.extra(ctx) : "";
  chart.resize();
}

// ---------- footer ----------
function renderFoot() {
  const st = S.state;
  if (!st) return;
  const c = st.config || {};
  const bits = [];
  if (st.lastLine) bits.push(`Last log line ${hms(Date.parse(st.lastLine))}`);
  if (c.item_filter) bits.push(`Filter: ${c.item_filter}`);
  if (c.gateway_id) bits.push(`Gateway: ${c.gateway_id}`);
  const L = st.lights;
  if (L?.enabled) bits.push(`HA lights: ${L.last ? `last ${L.last.event.replace("_", " ")} ${hhmm(Date.parse(L.last.ts))} ${L.last.ok ? "sent" : "FAILED"}` : "ready"}`);
  bits.push(`${num(S.events.length)} events`, "Icons: RePoE · portraits: poe2wiki · font: Fontin by Jos Buivenga");
  $("foot").textContent = bits.join(" · ");
}

// =============================================================== wiring ===
buildCards();
document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("[data-slots]")) { openSlotDialog(); return; }
  const full = t.closest("[data-full]");
  if (full) { openModal(full.dataset.full); return; }
  const cr = t.closest("[data-charsel]");
  if (cr) { setChar(selChar() === cr.dataset.charsel ? "all" : cr.dataset.charsel); return; }
  const om = t.closest("[data-ovmode]");
  if (om) { S.ovMode = om.dataset.ovmode; localStorage.setItem("poe2.ovMode", S.ovMode); S.ovZoom = null; renderModal(view(), true); return; }
  const jump = t.closest("[data-ovjump]");
  if (jump && S.ovView && S.modal) {
    const g = S.ovView.segs[+jump.dataset.ovjump];
    if (g) S.modal.chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: g.x0, endValue: g.x0 + (g.b - g.a) });
    return;
  }
  const chip = t.closest(".chip");
  if (chip) { S.enabled[chip.dataset.type] = !S.enabled[chip.dataset.type]; localStorage.setItem("poe2.types", JSON.stringify(S.enabled)); S.forceTl = true; renderAll(); return; }
  const ts = t.closest("#tlScope button");
  if (ts) { S.tlScope = ts.dataset.scope; localStorage.setItem("poe2.tlScope", S.tlScope); S.forceTl = true; renderAll(); return; }
  const cs = t.closest("#chartScope button, [data-mscope]");
  if (cs) { S.chartScope = cs.dataset.scope || cs.dataset.mscope; localStorage.setItem("poe2.chartScope", S.chartScope); S.forceCharts = true; if (S.modal) $("modalControls").innerHTML = ""; renderAll(); if (S.modal) renderModal(view(), true); return; }
  if (t.id === "modal") closeModal();
});
document.addEventListener("change", (e) => {
  const lc = e.target.closest("[data-levelchar]");
  if (lc) {
    const sel = [...document.querySelectorAll("[data-levelchar]")].filter((x) => x.checked).map((x) => x.dataset.levelchar);
    S.modalOpts.levelChars = sel.length ? sel : [selChar() || S.state?.char];
    renderModal(view());
  }
});
$("modalClose").addEventListener("click", closeModal);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
window.addEventListener("resize", () => { Object.values(S.charts).forEach((c) => c.resize()); S.modal?.chart.resize(); });
let searchTimer;
$("search").addEventListener("input", (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { S.search = e.target.value; S.forceTl = true; renderAll(); }, 200); });
$("follow").addEventListener("change", () => { S.forceTl = true; renderAll(); });

// name skill slots
async function openSlotDialog() {
  await loadBuild(); // refresh skills seen in the log
  const binds = Object.entries(S.input?.binds || {}).filter(([, b]) => b.kind === "skill").sort((a, b) => BAR_ORDER(a[0]) - BAR_ORDER(b[0]));
  const ses = S.input?.session?.actions || {}, all = S.input?.allTime?.actions || {};
  $("slotRows").innerHTML = `<span class="muted">Key</span><span class="muted">Skill</span><span class="muted">Presses: session / all</span>` + binds.map(([a, b]) => {
    const icon = gemIcon(S.slotNames[a]);
    return `<label for="sl-${a}">${esc(b.key)}</label>
      <div class="slot-in"><span class="gem" style="background-image:url('${esc(icon || "")}')"></span><input id="sl-${a}" data-action="${a}" list="gemList" placeholder="${esc(b.label)}" value="${esc(S.slotNames[a] || "")}" autocomplete="off"></div>
      <span class="cnt">${num(ses[a])} / ${num(all[a])}</span>`;
  }).join("");
  const fromBuild = (S.build?.skills || []).flatMap((g) => g.gems.filter((x) => !x.support).map((x) => x.name));
  const fromLog = S.seenSkills.map((s) => s.name);
  const names = [...new Set([...fromBuild, ...fromLog, ...Object.values(S.skillIndex).map((g) => g.name)])];
  $("gemList").innerHTML = names.map((g) => `<option value="${esc(g)}">${fromBuild.includes(g) ? "in your build" : fromLog.includes(g) ? "seen in your log" : ""}</option>`).join("");
  const hints = [fromLog.length && `seen in your log: <b>${fromLog.map(esc).join(", ")}</b>`, fromBuild.length && `in your build: <b>${[...new Set(fromBuild)].map(esc).join(", ")}</b>`].filter(Boolean);
  $("slotHint").innerHTML = hints.length ? `Suggestions: ${hints.join(" · ")}` : "Type to search every PoE2 skill.";
  $("slotDlg").showModal();
}
document.addEventListener("input", (e) => {
  const inp = e.target.closest("#slotRows input");
  if (inp) inp.previousElementSibling.style.backgroundImage = gemIcon(inp.value) ? `url('${gemIcon(inp.value)}')` : "";
});
$("slotForm").addEventListener("submit", async (e) => {
  if (e.submitter && e.submitter.value === "cancel") return;
  e.preventDefault();
  const body = Object.fromEntries([...document.querySelectorAll("#slotRows input")].map((i) => [i.dataset.action, i.value]));
  const d = await (await fetch("/api/slots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  S.slotNames = d.slotNames || {};
  $("slotDlg").close();
  S.forceCharts = true; renderAll();
});

setInterval(() => { if (S.loaded) renderHero(derive()); }, 1000);
$("charSel").addEventListener("change", (e) => setChar(e.target.value));
function setChar(v) {
  S.charSel = v; localStorage.setItem("poe2.char", v);
  S.modalOpts.levelChars = null;
  S.forceCharts = S.forceTl = true;
  renderAll();
  if (S.modal) renderModal(view(), true);
}
loadBuild();
loadHistory();
poll();

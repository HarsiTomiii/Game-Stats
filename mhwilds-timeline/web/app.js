"use strict";
// MH Wilds live dashboard: hunter + lifetime stats, live hunt, charts (each can go fullscreen), two timelines.

const POLL_MS = 2000;
// Categorical palette validated for a dark surface (same set as the PoE2 page).
const PALETTE = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"];
const EMBER = "#f0a030", EMBER_HI = "#f3c56b", RED = "#d9543f", GREEN = "#8fb86a", TEAL = "#4fb5a5", VIOLET = "#a88be0";
const TXT = "#ece6d8", MUTED = "#9c9384", LINE = "#4a4234", GRID = "#2a251d", SURF = "#14110d";
const SANS = "'Fira Sans', system-ui, sans-serif";

const TYPES = {
  quest_start: { panel: "hunt", label: "Departures", color: EMBER, on: true },
  quest_end:   { panel: "hunt", label: "Results",    color: GREEN, on: true },
  kill:        { panel: "hunt", label: "Large monsters", color: VIOLET, on: true },
  cart:        { panel: "hunt", label: "Carts",      color: RED, on: true },
  hurt:        { panel: "hunt", label: "Heavy hits taken", color: "#c9765f", on: true },
  record:      { panel: "hunt", label: "Biggest-hit records", color: EMBER_HI, on: true },
  rewards:     { panel: "hunt", label: "Quest rewards", color: TEAL, on: true },
  catch:       { panel: "sys", label: "Catches",     color: GREEN, on: true },
  stage:       { panel: "sys", label: "Locations",   color: TEAL, on: true },
  hr:          { panel: "sys", label: "Hunter Rank", color: EMBER_HI, on: true },
  weapon:      { panel: "sys", label: "Weapon swaps", color: "#5f9ed6", on: true },
  hunter:      { panel: "sys", label: "Hunter",      color: "#857a68", on: true },
  launch:      { panel: "sys", label: "Game starts", color: "#6e6a60", on: true },
  err:         { panel: "sys", label: "Script errors", color: RED, on: true },
};
const RESULT_TEXT = { clear: "Complete", fail: "Failed", abandon: "Abandoned", return: "Returned", closed: "Game closed", replaced: "Ended", end: "Ended" };
const RESULT_COLOR = { clear: GREEN, fail: RED, abandon: "#6e6a60", return: "#6e6a60", closed: "#4a4d54", replaced: "#4a4d54", end: "#4a4d54" };

const S = {
  events: [], epoch: 0, since: 0, ver: -1, minutes: new Map(), hunts: new Map(), sessions: [], lifetime: {}, monsters: {}, loot: {},
  state: null, huntLive: null, loaded: false, dirty: true, newIds: new Set(),
  tlScope: localStorage.getItem("mhw.tlScope") || "session",
  chartScope: localStorage.getItem("mhw.chartScope") || "session",
  search: "", enabled: Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.on])),
  colorMap: {}, charts: {}, modal: null, ovSession: null, lastCharts: 0, lastTl: 0,
};
try { Object.assign(S.enabled, JSON.parse(localStorage.getItem("mhw.types") || "{}")); } catch {}
try { S.colorMap = JSON.parse(localStorage.getItem("mhw.colors") || "{}"); } catch {}

// ------------------------------------------------------------- helpers ---
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const hms = (t) => `${hhmm(t)}:${pad(new Date(t).getSeconds())}`;
const ddmm = (t) => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const num = (n) => Math.round(Number(n || 0)).toLocaleString("en-US");
const short = (n) => { n = Number(n || 0); return n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + "M" : n >= 1e4 ? (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + "k" : num(n); };
const dist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 1e5 ? 0 : 1)} km` : `${Math.round(m || 0)} m`);
function dur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60), s = sec % 60;
  if (m < 60) return `${m}m ${pad(s)}s`;
  return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
const clock = (sec) => { sec = Math.max(0, Math.round(sec)); return `${pad(Math.floor(sec / 60))}'${pad(sec % 60)}"`; };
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
  if (free < 0) return null;
  S.colorMap[key] = free;
  localStorage.setItem("mhw.colors", JSON.stringify(S.colorMap));
  return PALETTE[free];
}

// ---------------------------------------------------------------- data ---
async function poll() {
  if (S.stopped) return;
  try {
    const r = await fetch(`/api/events?since=${S.since}&epoch=${S.epoch}&ver=${S.ver}`, { cache: "no-store" });
    const d = await r.json();
    if (d.reset) { S.events = []; S.minutes.clear(); S.hunts.clear(); S.newIds.clear(); }
    for (const e of d.events) { e.t = Date.parse(e.ts); S.events.push(e); if (S.loaded) S.newIds.add(e.id); }
    for (const e of d.changed || []) { e.t = Date.parse(e.ts); if (S.events[e.id - 1]?.id === e.id) S.events[e.id - 1] = e; S.dirty = true; }
    for (const b of d.minutes) S.minutes.set(`${b.s}:${b.m}`, b);
    for (const h of d.hunts) { h.t = Date.parse(h.start); h.tEnd = Date.parse(h.end); S.hunts.set(h.id, h); }
    if (d.events.length || d.minutes.length || d.hunts.length) S.dirty = true;
    S.epoch = d.epoch; S.ver = d.ver;
    S.since = S.events.length ? S.events[S.events.length - 1].id : 0;
    S.sessions = d.sessions; S.lifetime = d.lifetime; S.monsters = d.monsters; S.loot = d.loot || {}; S.state = d.state; S.huntLive = d.huntLive;
    S.loaded = true; S.offline = false;
  } catch {
    S.offline = true;
  }
  renderAll();
  setTimeout(poll, POLL_MS);
}

// Sessions with their events, hunts, minute buckets and played time.
function derive() {
  const now = Date.now();
  const byId = new Map();
  for (const x of S.sessions) {
    byId.set(x.id, { id: x.id, start: Date.parse(x.start), end: Date.parse(x.end), hunter: x.hunter, active: x.active.map((m) => m * 1000), events: [], hunts: [], minutes: [] });
  }
  for (const e of S.events) byId.get(e.session)?.events.push(e);
  for (const h of S.hunts.values()) byId.get(h.session)?.hunts.push(h);
  for (const b of S.minutes.values()) byId.get(b.s)?.minutes.push(b);
  const list = [...byId.values()].sort((a, b) => a.start - b.start);
  const cur = list[list.length - 1] || null;
  for (const s of list) {
    s.minutes.sort((a, b) => a.m - b.m);
    s.hunts.sort((a, b) => a.id - b.id);
    s.live = !!(S.state?.live && s === cur);
    if (s.live) s.end = now;
    s.activeSecs = s.active.length * 60;
    s.secs = (s.end - s.start) / 1000;
    for (const h of s.hunts) {
      h.live = s.live && h.id === S.huntLive;
      h.dur = h.live ? (now - h.t) / 1000 : h.secs ?? (h.tEnd - h.t) / 1000;
      h.dps = h.dur > 0 ? h.dealt / h.dur : 0;
    }
    s.sum = (k) => s.minutes.reduce((a, b) => a + (b[k] || 0), 0);
  }
  return { list, cur };
}
const view = () => derive();
const isQuest = (h) => h.kind !== "field";
function huntsIn(ctx) {
  const from = scopeFrom(ctx.scope, ctx.D.cur);
  const out = [];
  for (const s of ctx.D.list) {
    if (ctx.scope === "session" ? s !== ctx.D.cur : s.end < from) continue;
    for (const h of s.hunts) if (ctx.scope === "session" || h.t >= from) out.push(h);
  }
  return out;
}
function minutesIn(ctx) {
  const from = scopeFrom(ctx.scope, ctx.D.cur);
  const out = [];
  for (const s of ctx.D.list) {
    if (ctx.scope === "session" ? s !== ctx.D.cur : s.end < from) continue;
    for (const b of s.minutes) if (ctx.scope === "session" || b.m * 1000 >= from) out.push(b);
  }
  return out;
}

// --------------------------------------------------------------- render ---
function renderAll() {
  if (typeof guideTick === "function") guideTick();
  if (typeof smithyTick === "function") smithyTick();
  if (typeof lifeTick === "function") lifeTick();
  if (typeof heatTick === "function") heatTick();
  if ($("pageOverview").hidden) { renderNav(); return; }   // field guide open: the overview catches up when shown
  const D = derive();
  renderHero(D);
  renderFoot();
  renderNav();
  const now = Date.now();
  if ((S.dirty && $("follow").checked) || now - S.lastTl > 15000 || S.forceTl) {
    renderTimelines(D);
    S.lastTl = now; S.forceTl = false;
    setTimeout(() => S.newIds.clear(), 3000);
  }
  if (S.dirty || now - S.lastCharts > 5000 || S.forceCharts) {
    renderCharts(D);
    S.lastCharts = now; S.forceCharts = false;
  }
  S.dirty = false;
}

const tile = (k, v, title = "", cls = "") => `<div class="tile ${cls}" title="${esc(title)}"><div class="k">${k}</div><div class="v">${v}</div></div>`;

function renderHero(D) {
  const st = S.state || {};
  const { cur } = D;
  const dot = $("dot");
  dot.className = "dot" + (st.live ? " on" : st.running ? " away" : "");
  $("statusText").textContent = S.offline ? "server not reachable" : st.live ? "hunting · live" : st.running ? "game open · script silent" : "game closed";
  $("hunterName").textContent = st.hunter || "Hunter";
  $("hunterSub").textContent = [st.weapon, st.stageName && !st.live ? `last seen: ${st.stageName}` : null].filter(Boolean).join(" · ");
  $("crest").innerHTML = `<span>${st.hr ?? "—"}<small>HR</small></span>`;

  // lifetime
  const L = S.lifetime || {};
  const played = D.list.reduce((a, s) => a + s.activeSecs, 0);
  const first = D.list[0];
  $("lifeSince").textContent = first ? `since ${ddmm(first.start)}/${new Date(first.start).getFullYear()}` : "";
  const quests = [...S.hunts.values()].filter(isQuest);
  $("lifeTiles").innerHTML = [
    tile("Played", dur(played), `Minutes with movement, combat or a quest event, over ${D.list.length} sessions`),
    tile("Hunts", `${num(L.cleared)}<small> / ${num(L.quests)}</small>`, `${num(L.cleared)} completed of ${num(L.quests)} quests · ${num(L.failed)} failed`),
    tile("Large monsters", `${num(L.slain)}<small> + ${num(L.captured)} cap.</small>`, `${num(L.slain)} slain, ${num(L.captured)} captured`),
    tile("Damage dealt", short(L.dealt), `${num(L.dealt)} damage in ${num(L.hits)} hits`, "hot"),
    tile("Damage taken", short(L.taken), `${num(L.taken)} damage in ${num(L.hitsTaken)} hits taken`),
    tile("Carts", num(L.carts), `Fainted ${num(L.carts)} times`, L.carts ? "bad" : ""),
    tile("Distance", dist((L.foot || 0) + (L.mount || 0)), `${dist(L.foot)} on foot · ${dist(L.mount)} on your Seikret`),
    tile("Biggest hit", num(L.bestHit), "Largest single hit you dealt"),
    tile("Small monsters", num(L.small), "Small monsters killed"),
    ...lootTiles(),
  ].join("");
  const mons = Object.entries(S.monsters || {}).filter(([, m]) => m.large && (m.slain || m.captured)).sort((a, b) => (b[1].slain + b[1].captured) - (a[1].slain + a[1].captured));
  $("monList").innerHTML = mons.length
    ? `<span class="hd">Monster</span><span class="hd n">Slain</span><span class="hd n">Cap.</span><span class="hd n">Fastest</span>` +
      mons.map(([n, m]) => `<span class="nm" title="${esc(n)} · ${num(m.dealt)} damage dealt · open in the field guide"><a href="#guide/${encodeURIComponent(n)}" data-mon="${esc(n)}">${typeof art === "function" && art(n).icon ? `<img class="mon-ico" src="${art(n).icon}" alt="">` : ""}${esc(n)}</a></span><span class="n"><b>${m.slain}</b></span><span class="n"><b>${m.captured}</b></span><span class="n">${m.best ? clock(m.best) : "—"}</span>`).join("")
    : `<span class="muted" style="grid-column:1/-1">No large monster hunted yet.</span>`;

  // live panel
  const h = cur?.hunts.find((x) => x.live) || null;
  const setupNeeded = !S.events.length;
  $("setup").hidden = !setupNeeded;
  if (setupNeeded) renderSetup(st);
  if (h) {
    $("liveLabel").innerHTML = `${h.kind === "field" ? "Field" : "Quest"} <span class="result live">in progress</span>`;
    $("liveName").textContent = h.name;
    $("liveSub").textContent = [st.stageName, h.targets?.length ? `Target: ${h.targets.join(", ")}` : null, st.weapon].filter(Boolean).join(" · ");
    $("tiles").innerHTML = [
      tile("Quest time", clock(h.dur), "Since departure"),
      tile("Damage dealt", num(h.dealt), `${num(h.hits)} hits · biggest ${num(h.maxHit)}`, "hot"),
      tile("DPS", (h.dps).toFixed(1), "Damage per second since departure"),
      tile("Carts", `${h.carts}<small> / 3</small>`, "Fainted this quest", h.carts ? "bad" : ""),
      tile("Damage taken", num(h.taken), `${num(h.hitsTaken)} hits taken`),
      tile("Kills", num(h.kills.length), h.kills.map((k) => `${k.how === "capture" ? "Captured" : "Slain"}: ${k.name}`).join("\n")),
      tile("Distance", dist(h.foot + h.mount), `${dist(h.foot)} on foot · ${dist(h.mount)} on your Seikret`),
      tile("Health", st.hp != null && st.hpMax ? `${num(st.hp)}<small> / ${num(st.hpMax)}</small>` : "—", "Health after the last hit taken"),
    ].join("");
    renderTargets(h.byTarget, "Damage by target · this quest");
    $("lootLine").innerHTML = lootLine(h.loot, "Loot this quest");
  } else {
    const s = cur;
    const last = s?.hunts[s.hunts.length - 1];
    $("liveLabel").textContent = st.live ? "Now" : s ? "Last session" : "Now";
    $("liveName").textContent = st.stageName || (st.running ? "In game" : "Not in game");
    $("liveSub").innerHTML = last ? `Last: ${esc(last.name)} <span class="result ${esc(last.result || "end")}">${esc(RESULT_TEXT[last.result] || last.result || "")}</span> · ${clock(last.dur)}` : "";
    const sh = s ? s.hunts.filter(isQuest) : [];
    const kills = s ? s.hunts.reduce((a, x) => a + x.kills.length, 0) : 0;
    $("lootLine").innerHTML = s ? lootLine(lootOf(s.minutes), st.live ? "Loot this session" : "Loot last session") : "";
    $("tiles").innerHTML = s ? [
      tile("Played", dur(s.activeSecs), `Game open ${dur(s.secs)}`),
      tile("Quests", `${sh.filter((x) => x.result === "clear").length}<small> / ${sh.length}</small>`, "Completed / started this session"),
      tile("Large monsters", num(kills), "Slain or captured this session"),
      tile("Carts", num(s.hunts.reduce((a, x) => a + x.carts, 0)), "", s.hunts.some((x) => x.carts) ? "bad" : ""),
      tile("Damage dealt", short(s.sum("dealt")), `${num(s.sum("dealt"))} in ${num(s.sum("hits"))} hits`, "hot"),
      tile("Damage taken", short(s.sum("taken")), num(s.sum("taken"))),
      tile("Distance", dist(s.sum("foot") + s.sum("mount")), `${dist(s.sum("foot"))} on foot · ${dist(s.sum("mount"))} on your Seikret`),
      tile("Session", `${hhmm(s.start)}<small>–${s.live ? "now" : hhmm(s.end)}</small>`, ddmm(s.start)),
    ].join("") : "";
    const by = {};
    for (const x of s?.hunts || []) for (const [k, v] of Object.entries(x.byTarget)) by[k] = (by[k] || 0) + v;
    renderTargets(by, "Damage by target · this session");
  }
  renderRecent(cur);
}
function renderTargets(by, label) {
  $("targetsLabel").textContent = label;
  const rows = Object.entries(by || {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const max = rows[0]?.[1] || 1;
  $("targets").innerHTML = rows.length ? rows.map(([n, v]) => `<div class="tg"><span class="nm" title="${esc(n)}">${esc(n)}</span><span class="bar"><i style="width:${(100 * v / max).toFixed(1)}%"></i></span><span class="n">${num(v)}</span></div>`).join("")
    : `<span class="muted">No damage dealt yet.</span>`;
}
function renderRecent(cur) {
  const items = (cur?.events || []).filter((e) => TYPES[e.type] && e.type !== "launch").slice(-8).reverse();
  $("recent").innerHTML = items.length ? items.map(evRow).join("") : `<li class="empty" style="padding:10px 0">Nothing yet.</li>`;
}
function renderSetup(st) {
  const row = (ok, txt) => `<li><span class="${ok ? "ok" : "no"}">${ok ? "✔" : "✘"}</span> ${txt}</li>`;
  $("setup").innerHTML = `<h3>Waiting for the first hunt</h3>
    <div class="muted">The page fills once the in-game script writes events. Checklist:</div>
    <ol>
      ${row(st.reframework, "REFramework (dinput8.dll) in the game folder")}
      ${row(st.scriptInstalled, "Script reframework/autorun/mhwilds_timeline.lua installed")}
      ${st.platform === "windows" ? (st.reframework && st.scriptInstalled ? "" : `<li>Close the game, then click <b>⚙ Game setup</b> → <b>Install REFramework</b>: it installs both.</li>`) : `<li>No Steam launch option needed with proton-cachyos. Only if the REFramework menu does not appear: <code>WINEDLLOVERRIDES="dinput8=n,b" %command%</code></li>`}
      <li>Start the game. The REFramework menu (Insert key) → Script Generated UI → <b>MH Wilds Timeline</b> shows what the script sees.</li>
    </ol>
    <div class="muted" style="margin-top:6px">Reading: ${esc(st.eventsDir || "")}</div>`;
}

// ---------- loot ----------
const LOOT_SRC = ["field", "reward", "town"];   // order of the per-minute counts the server sends
const LOOT_LABEL = { field: "Gathered / carved", reward: "Quest rewards", town: "Town & camp" };
const LOOT_COLOR = { field: GREEN, reward: TEAL, town: "#8a7f6c" };
// per-minute buckets -> {item: {n, field, reward, town}}
function lootOf(minutes) {
  const out = {};
  for (const b of minutes) for (const [name, v] of Object.entries(b.loot || {})) {
    const o = (out[name] ||= { n: 0, field: 0, reward: 0, town: 0 });
    v.forEach((x, i) => { o[LOOT_SRC[i]] += x; o.n += x; });
  }
  return out;
}
const lootCount = (o) => (typeof o === "number" ? o : o.n);
const lootRows = (by) => Object.entries(by || {}).sort((a, b) => lootCount(b[1]) - lootCount(a[1]) || a[0].localeCompare(b[0]));
const itemList = (by, max) => {
  const rows = lootRows(by);
  return rows.slice(0, max).map(([n, o]) => `${n} ×${lootCount(o)}`).join(", ") + (rows.length > max ? ` +${rows.length - max} more` : "");
};
function lootLine(by, label) {
  const rows = lootRows(by);
  if (!rows.length) return "";
  const total = rows.reduce((a, r) => a + lootCount(r[1]), 0);
  return `<span class="k">${esc(label)}</span> <b>${num(total)}</b> · ${rows.slice(0, 10).map(([n, o]) => `<span class="li">${esc(n)} <b>×${lootCount(o)}</b></span>`).join("")}${rows.length > 10 ? `<span class="muted">+${rows.length - 10} more</span>` : ""}`;
}
function lootTiles() {
  const L = S.lifetime || {};
  const rows = lootRows(S.loot);
  const sum = (k) => rows.reduce((a, r) => a + (r[1][k] || 0), 0);
  const top = rows[0];
  return [
    tile("Items looted", num(L.loot || 0), `${rows.length} different items · ${num(sum("field"))} gathered/carved · ${num(sum("reward"))} quest rewards · ${num(sum("town"))} in town or camp`),
    tile("Quest rewards", num(sum("reward")), "Items from quest reward screens"),
    tile("Most looted", top ? `<span class="tile-name">${esc(top[0])}</span>` : "—", top ? `${top[0]} ×${top[1].n}` + rows.slice(1, 8).map(([n, o]) => `\n${n} ×${o.n}`).join("") : "Nothing looted yet"),
  ];
}

// ---------- timelines ----------
function itemText(it) {
  const by = (x) => (x ? ` <em>from ${esc(x)}</em>` : "");
  switch (it.type) {
    case "quest_start": return `Departed: <b>${esc(it.name)}</b>${it.targets?.length ? ` <em>· ${esc(it.targets.join(", "))}</em>` : ""}`;
    case "quest_end": return `<span class="result ${esc(it.result)}">${esc(RESULT_TEXT[it.result] || it.result)}</span> ${esc(it.name)} <em>· ${clock(it.secs)} · ${num(it.dealt)} dealt · ${num(it.taken)} taken${it.carts ? ` · ${it.carts} cart${it.carts > 1 ? "s" : ""}` : ""}</em>`;
    case "kill": return `${it.how === "capture" ? "Captured" : "Slew"} <b>${esc(it.name)}</b>${it.crown ? ` <em>· ${esc(it.crown)} crown</em>` : ""}`;
    case "cart": return `Fainted <em>(cart ${it.n})</em>${by(it.src)}`;
    case "hurt": return `Took a <b>${num(it.amount)}</b> hit <em>(${Math.round(it.share * 100)}% of health)</em>${by(it.src)}`;
    case "catch": return `${it.kind === "fish" ? "Fished" : "Caught"} <b>${esc(it.name)}</b>${it.n > 1 ? ` ×${it.n}` : ""} <em>· ${it.first ? "first one" : `${num(it.total)} in total`}</em>`;
    case "rewards": return `Rewards${it.name ? ` for ${esc(it.name)}` : ""}: <b>${num(it.n)}</b> item${it.n === 1 ? "" : "s"} <em>· ${esc(itemList(it.items, 8))}</em>`;
    case "record": return `New biggest hit: <b>${num(it.amount)}</b> on ${esc(it.to)} <em>(was ${num(it.prev)})</em>`;
    case "stage": return `${it.base ? "Back at" : "Arrived at"} <b>${esc(it.name)}</b>`;
    case "hr": return `Hunter Rank <b>${it.hr}</b> <em>(was ${it.prev})</em>`;
    case "weapon": return `Switched to <b>${esc(it.weapon)}</b> <em>(was ${esc(it.prev)})</em>`;
    case "hunter": return `Hunter <b>${esc(it.name)}</b> <em>(was ${esc(it.prev)})</em>`;
    case "launch": return `Game started${it.v ? ` <em>· script ${esc(it.v)}</em>` : ""}`;
    case "err": return `Script error: <em>${esc(it.msg)}</em>`;
  }
  return esc(it.type);
}
function evRow(it) {
  const big = it.type === "kill" || it.type === "cart" || (it.type === "quest_end" && it.result === "clear") || it.type === "hr";
  return `<li class="ev${big ? " big" : ""}${S.newIds.has(it.id) ? " new" : ""}"><time title="${esc(it.ts)}">${hms(it.t)}</time><span class="mk" style="background:${TYPES[it.type]?.color || "#777"}"></span><span class="tx">${itemText(it)}</span></li>`;
}
function matches(it, q) { return !q || itemText(it).replace(/<[^>]+>/g, "").toLowerCase().includes(q); }
function sessionHead(s) {
  const q = s.hunts.filter(isQuest), k = s.hunts.reduce((a, x) => a + x.kills.length, 0), c = s.hunts.reduce((a, x) => a + x.carts, 0);
  const bits = [`${dur(s.activeSecs)} played`, q.length && `${q.length} quest${q.length > 1 ? "s" : ""}`, k && `${k} large`, c && `${c} cart${c > 1 ? "s" : ""}`];
  return `<li class="session-head"><b>${DOW[new Date(s.start).getDay()]} ${ddmm(s.start)} · ${hhmm(s.start)}–${s.live ? "now" : hhmm(s.end)}</b><span title="game open ${dur(s.secs)}">${bits.filter(Boolean).join(" · ")}</span></li>`;
}
function huntHead(h) {
  const res = h.live ? `<span class="result live">live</span>` : `<span class="result ${esc(h.result || "end")}">${esc(RESULT_TEXT[h.result] || "")}</span>`;
  const meta = [clock(h.dur), `${short(h.dealt)} dealt`, `${h.dps.toFixed(1)} dps`, h.carts && `${h.carts} cart${h.carts > 1 ? "s" : ""}`, h.lootN && `${num(h.lootN)} items`].filter(Boolean);
  return `<li class="hunt-head ${h.live ? "live" : esc(h.result || "")}"><span class="zn">${esc(h.name)} <span class="muted" style="font:11px ${SANS}">${hhmm(h.t)}</span></span><span class="zm">${meta.map((m) => `<span>${esc(m)}</span>`).join("")}${res}</span></li>`;
}
const MAX_ROWS = 500;
function renderTimelines(D) {
  const { list, cur } = D;
  const from = scopeFrom(S.tlScope, cur);
  const inScope = (x) => (S.tlScope === "session" ? x.session === cur?.id : x.t >= from);
  const q = S.search.trim().toLowerCase();
  const counts = {};
  let hunt = "", sys = "", hRows = 0, sRows = 0;
  for (let si = list.length - 1; si >= 0; si--) {
    const s = list[si];
    if (S.tlScope === "session" ? s !== cur : s.end < from) continue;
    const evs = s.events.filter((e) => TYPES[e.type] && inScope(e));
    for (const e of evs) counts[e.type] = (counts[e.type] || 0) + 1;
    const shown = evs.filter((e) => S.enabled[e.type] && matches(e, q));
    // hunts panel: events grouped under the quest they happened in (newest first)
    let hh = "";
    const quests = s.hunts.filter(isQuest);
    const huntOf = (e) => { if (e.type === "rewards" && e.hunt) { const qh = quests.find((x) => x.id === e.hunt); if (qh) return qh; } for (let i = quests.length - 1; i >= 0; i--) if (quests[i].t <= e.t && (quests[i].live || e.t <= quests[i].tEnd + 1000)) return quests[i]; return null; };
    const groups = new Map();
    for (const e of shown.filter((x) => TYPES[x.type].panel === "hunt")) {
      const h = huntOf(e);
      const key = h ? h.id : `f${e.id}`;
      if (!groups.has(key)) groups.set(key, { h, items: [] });
      groups.get(key).items.push(e);
    }
    for (const qh of quests) if (!groups.has(qh.id) && inScope(qh) && (!q || qh.name.toLowerCase().includes(q))) groups.set(qh.id, { h: qh, items: [] });
    const ordered = [...groups.values()].sort((a, b) => (b.h?.t ?? b.items[0].t) - (a.h?.t ?? a.items[0].t));
    for (const g of ordered) {
      if (hRows >= MAX_ROWS) break;
      if (g.h) { hh += huntHead(g.h); hRows++; }
      for (const e of g.items.slice().reverse()) { hh += evRow(e); hRows++; }
    }
    let ss = "";
    for (const e of shown.filter((x) => TYPES[x.type].panel === "sys").reverse()) { if (sRows >= MAX_ROWS) break; ss += evRow(e); sRows++; }
    if (hh) hunt += sessionHead(s) + hh;
    if (ss) sys += sessionHead(s) + ss;
  }
  const more = (n) => (n >= MAX_ROWS ? `<li class="empty">Older entries hidden. Pick a shorter range or search.</li>` : "");
  $("tlHunt").innerHTML = (hunt || `<li class="empty">Nothing here yet.</li>`) + more(hRows);
  $("tlSys").innerHTML = (sys || `<li class="empty">Nothing here yet.</li>`) + more(sRows);
  for (const panel of ["hunt", "sys"]) {
    $(panel === "hunt" ? "chipsHunt" : "chipsSys").innerHTML = Object.entries(TYPES).filter(([, t]) => t.panel === panel).map(([k, t]) =>
      `<button class="chip${S.enabled[k] ? " on" : ""}" data-type="${k}"><i style="background:${t.color}"></i>${t.label}<b>${counts[k] || 0}</b></button>`).join("");
  }
  document.querySelectorAll("#tlScope button").forEach((b) => b.classList.toggle("on", b.dataset.scope === S.tlScope));
}

// ================================================================ charts ===
echarts.registerTheme("mhw", {
  color: PALETTE, backgroundColor: "transparent",
  textStyle: { fontFamily: SANS, color: MUTED },
  legend: { textStyle: { color: TXT }, inactiveColor: "#4a4d54", icon: "roundRect", itemWidth: 12, itemHeight: 8 },
  categoryAxis: { axisLine: { lineStyle: { color: LINE } }, axisTick: { show: false }, axisLabel: { color: MUTED }, splitLine: { show: false } },
  valueAxis: { axisLine: { show: false }, axisLabel: { color: MUTED }, splitLine: { lineStyle: { color: GRID } } },
  timeAxis: { axisLine: { lineStyle: { color: LINE } }, axisLabel: { color: MUTED }, splitLine: { show: false } },
  tooltip: { backgroundColor: "rgba(10,10,12,.96)", borderColor: "#4a4030", textStyle: { color: TXT, fontFamily: SANS, fontSize: 12 }, extraCssText: "box-shadow:0 6px 20px rgba(0,0,0,.6);border-radius:2px" },
});
const barEnd = (horizontal) => ({ borderRadius: horizontal ? [0, 3, 3, 0] : [3, 3, 0, 0] });
const baseGrid = (o = {}) => Object.assign({ left: 6, right: 16, top: 16, bottom: 6, containLabel: true }, o);
function fullExtras(opt, { zoomX, zoomY } = {}) {
  opt.toolbox = { right: 4, top: 0, iconStyle: { borderColor: MUTED }, emphasis: { iconStyle: { borderColor: EMBER } },
    feature: { dataView: { readOnly: true, title: "Table", lang: ["Data table", "Close", "Refresh"], backgroundColor: "#0e0f11", textareaColor: "#0e0f11", textareaBorderColor: LINE, textColor: TXT, buttonColor: "#24272c", buttonTextColor: TXT },
      saveAsImage: { title: "Save image", backgroundColor: "#0e0f11" } } };
  const dz = [];
  const xi = Array.isArray(zoomX) ? zoomX : 0;
  if (zoomX) dz.push({ type: "inside", xAxisIndex: xi }, { type: "slider", xAxisIndex: xi, height: 18, bottom: 4, borderColor: LINE, fillerColor: "rgba(233,162,59,.15)", handleStyle: { color: EMBER }, textStyle: { color: MUTED } });
  if (zoomY) dz.push({ type: "inside", yAxisIndex: 0, zoomOnMouseWheel: false, moveOnMouseWheel: true }, { type: "slider", yAxisIndex: 0, width: 14, right: 4, borderColor: LINE, fillerColor: "rgba(233,162,59,.15)", handleStyle: { color: EMBER } });
  if (dz.length) opt.dataZoom = dz;
  if (Array.isArray(opt.grid)) return opt;
  opt.grid = Object.assign({}, opt.grid, { top: 40, bottom: zoomX ? 40 : opt.grid?.bottom ?? 10, right: zoomY ? 40 : opt.grid?.right ?? 16 });
  return opt;
}
const huntLabel = (h) => `${ddmm(h.t)} ${hhmm(h.t)} · ${h.name}`;

const CHARTS = [
  { id: "overview", title: "Session overview", cls: "full", option: optOverview, controls: ctlOverview, extra: extraOverview },
  { id: "huntDmg", title: "Damage per quest", cls: "wide", scoped: true, option: optHuntDmg, extra: extraHunts },
  { id: "results", title: "Quest results", scoped: true, option: optResults },
  { id: "monsters", title: "Large monsters hunted", cls: "half", scoped: true, option: optMonsters },
  { id: "byMonster", title: "Damage by monster", cls: "half", scoped: true, option: optByMonster },
  { id: "loot", title: "Items looted", cls: "half", scoped: true, option: optLoot },
  { id: "huntLoot", title: "Loot per quest", cls: "half", scoped: true, option: optHuntLoot },
  { id: "clearTimes", title: "Clear times per monster", cls: "half", scoped: true, option: optClearTimes, extra: extraClearTimes },
  { id: "distance", title: "Distance travelled", cls: "half", option: optDistance },
  { id: "taken", title: "Damage taken and carts", scoped: true, option: optTaken },
  { id: "daily", title: "Playtime per day", option: optDaily },
  { id: "heatmap", title: "When you hunt", scoped: true, option: optHeatmap },
];

// --- session overview: damage dealt/taken per minute, quests, kills and carts
function ovSession(ctx, full) {
  if (full && S.ovSession != null) return ctx.D.list.find((s) => s.id === S.ovSession) || ctx.D.cur;
  return ctx.D.cur;
}
function optOverview(ctx, full) {
  const s = ovSession(ctx, full);
  if (!s || !s.minutes.length) return { empty: "No combat or movement recorded in this session yet." };
  const end = s.live ? Date.now() : s.end;
  const dealt = s.minutes.map((b) => [b.m * 1000 + 30000, Math.round(b.dealt)]);
  const taken = s.minutes.map((b) => [b.m * 1000 + 30000, Math.round(b.taken)]);
  const maxD = Math.max(1, ...dealt.map((x) => x[1]));
  const kills = [], carts = [];
  for (const h of s.hunts) for (const k of h.kills) kills.push({ value: [Date.parse(k.ts), maxD * 1.08], name: k.name, how: k.how, symbol: k.how === "capture" ? "pin" : "diamond", itemStyle: { color: k.how === "capture" ? VIOLET : EMBER_HI } });
  for (const e of s.events) if (e.type === "cart") carts.push({ value: [e.t, 0], src: e.src });
  const areas = s.hunts.filter(isQuest).map((h) => [
    { xAxis: h.t, name: h.name, itemStyle: { color: (h.live ? EMBER : RESULT_COLOR[h.result] || MUTED) + "22", borderColor: (h.live ? EMBER : RESULT_COLOR[h.result] || MUTED) + "55", borderWidth: 1 } },
    { xAxis: h.live ? end : h.tEnd }]);
  const huntAt = (t) => s.hunts.find((h) => isQuest(h) && h.t <= t && (h.live ? true : t <= h.tEnd));
  const opt = {
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    grid: [{ left: 50, right: 20, top: 26, height: full ? "58%" : "56%" }, { left: 50, right: 20, top: full ? "72%" : "74%", bottom: full ? 48 : 22 }],
    legend: { top: 0, right: 0, textStyle: { fontSize: 11 }, data: ["Damage dealt", "Damage taken", "Slain", "Captured", "Carts"] },
    tooltip: { trigger: "axis", formatter: (ps) => {
      const t = ps[0].value[0];
      const h = huntAt(t);
      const b = s.minutes.find((x) => x.m * 1000 + 30000 === t);
      const lines = [`<b>${hhmm(t)}</b>${h ? ` · ${esc(h.name)}` : ""}`];
      if (b) lines.push(`Dealt <b>${num(b.dealt)}</b> in ${b.hits} hits`, `Taken <b>${num(b.taken)}</b>`, `Moved ${dist(b.foot + b.mount)}${b.mount ? ` (${dist(b.mount)} on Seikret)` : ""}`);
      for (const p of ps) if (p.seriesName === "Slain" || p.seriesName === "Captured") lines.push(`${p.seriesName}: <b>${esc(p.data.name)}</b>`);
      return lines.join("<br>");
    } },
    xAxis: [{ type: "time", gridIndex: 0, min: s.start, max: end, axisLabel: { show: false } }, { type: "time", gridIndex: 1, min: s.start, max: end, axisLabel: { formatter: (v) => hhmm(v) } }],
    yAxis: [{ type: "value", gridIndex: 0, name: "dealt / min", nameTextStyle: { color: MUTED }, splitNumber: 3, max: Math.ceil(maxD * 1.15) },
            { type: "value", gridIndex: 1, name: "taken", nameTextStyle: { color: MUTED }, splitNumber: 2, inverse: true }],
    series: [
      { name: "Damage dealt", type: "bar", xAxisIndex: 0, yAxisIndex: 0, data: dealt, barMaxWidth: 6, itemStyle: { color: EMBER },
        markArea: { silent: true, label: { show: full || areas.length < 12, color: MUTED, fontSize: 10, position: "insideTopLeft", formatter: (p) => p.name.length > 22 ? p.name.slice(0, 21) + "…" : p.name }, data: areas } },
      { name: "Slain", type: "scatter", xAxisIndex: 0, yAxisIndex: 0, symbolSize: 12, data: kills.filter((k) => k.how !== "capture"), itemStyle: { color: EMBER_HI } },
      { name: "Captured", type: "scatter", xAxisIndex: 0, yAxisIndex: 0, symbolSize: 14, symbol: "pin", data: kills.filter((k) => k.how === "capture"), itemStyle: { color: VIOLET } },
      { name: "Damage taken", type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: taken, barMaxWidth: 6, itemStyle: { color: RED } },
      { name: "Carts", type: "scatter", xAxisIndex: 1, yAxisIndex: 1, symbol: "path://M2 0 L8 6 L14 0 L16 2 L10 8 L16 14 L14 16 L8 10 L2 16 L0 14 L6 8 L0 2 Z", symbolSize: 11, data: carts, itemStyle: { color: "#ff8a75" } },
    ],
  };
  if (full) fullExtras(opt, { zoomX: [0, 1] });
  return { option: opt, hint: `${DOW[new Date(s.start).getDay()]} ${ddmm(s.start)} ${hhmm(s.start)}–${s.live ? "now" : hhmm(s.end)} · shaded = quests (green complete, red failed)` };
}
function ctlOverview(ctx) {
  const cur = ovSession(ctx, true);
  return `<label>Session <select data-ovsession>${ctx.D.list.slice().reverse().map((s) => `<option value="${s.id}" ${s === cur ? "selected" : ""}>${DOW[new Date(s.start).getDay()]} ${ddmm(s.start)} ${hhmm(s.start)} · ${dur(s.activeSecs)}${s.live ? " · live" : ""}</option>`).join("")}</select></label>`;
}
function huntTable(hunts, jump) {
  return `<table class="data"><tr><th>When</th><th>Quest</th><th>Result</th><th class="r">Time</th><th class="r">Dealt</th><th class="r">DPS</th><th class="r">Biggest</th><th class="r">Taken</th><th class="r">Carts</th><th class="r">Distance</th><th>Kills</th></tr>` +
    hunts.map((h) => `<tr class="${jump ? "jump" : ""}" ${jump ? `data-ovjump="${h.id}"` : ""}><td>${ddmm(h.t)} ${hhmm(h.t)}</td><td>${esc(h.name)}</td><td><span class="result ${h.live ? "live" : esc(h.result || "end")}">${h.live ? "live" : esc(RESULT_TEXT[h.result] || "")}</span></td><td class="r">${clock(h.dur)}</td><td class="r">${num(h.dealt)}</td><td class="r">${h.dps.toFixed(1)}</td><td class="r">${num(h.maxHit)}</td><td class="r">${num(h.taken)}</td><td class="r">${h.carts}</td><td class="r">${dist(h.foot + h.mount)}</td><td>${esc(h.kills.map((k) => (k.how === "capture" ? "⌖ " : "") + k.name).join(", "))}</td></tr>`).join("") + "</table>";
}
function extraOverview(ctx) {
  const s = ovSession(ctx, true);
  return s ? huntTable(s.hunts.slice().reverse(), true) : "";
}

// --- per quest
function optHuntDmg(ctx, full) {
  const hs = huntsIn(ctx).filter((h) => isQuest(h) && (h.dealt || h.live));
  if (!hs.length) return { empty: "No quests with damage in this range." };
  const shown = full ? hs : hs.slice(-30);
  const opt = {
    grid: baseGrid({ top: 28 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => { const h = shown[ps[0].dataIndex]; return `<b>${esc(h.name)}</b> · ${ddmm(h.t)} ${hhmm(h.t)}<br>${esc(RESULT_TEXT[h.result] || (h.live ? "in progress" : ""))} in ${clock(h.dur)}<br>Dealt <b>${num(h.dealt)}</b> · ${h.dps.toFixed(1)} DPS · biggest ${num(h.maxHit)}<br>Taken ${num(h.taken)}${h.carts ? ` · ${h.carts} cart(s)` : ""}`; } },
    xAxis: { type: "category", data: shown.map((h) => `${ddmm(h.t)}\n${h.targets?.[0] || h.name}`), axisLabel: { fontSize: 10, interval: "auto", hideOverlap: true } },
    yAxis: [{ type: "value", name: "damage", nameTextStyle: { color: MUTED }, splitNumber: 3 }, { type: "value", name: "DPS", nameTextStyle: { color: MUTED }, splitLine: { show: false }, splitNumber: 3 }],
    series: [
      { name: "Damage dealt", type: "bar", data: shown.map((h) => ({ value: Math.round(h.dealt), itemStyle: { color: h.result === "fail" ? "#8a5a2c" : EMBER } })), barMaxWidth: 22, itemStyle: Object.assign({ color: EMBER }, barEnd()) },
      { name: "DPS", type: "line", yAxisIndex: 1, data: shown.map((h) => +h.dps.toFixed(1)), symbolSize: 5, lineStyle: { color: TEAL, width: 2 }, itemStyle: { color: TEAL } },
    ],
  };
  if (full) fullExtras(opt, { zoomX: shown.length > 40 });
  return { option: opt, hint: (full ? "" : hs.length > 30 ? "last 30 quests · " : "") + SCOPE_TEXT[ctx.scope] + " · darker bar = failed" };
}
function extraHunts(ctx) { return huntTable(huntsIn(ctx).filter(isQuest).reverse(), false); }

function optResults(ctx, full) {
  const hs = huntsIn(ctx).filter((h) => isQuest(h) && !h.live);
  if (!hs.length) return { empty: "No finished quests in this range." };
  const c = {};
  for (const h of hs) c[h.result || "end"] = (c[h.result || "end"] || 0) + 1;
  const opt = {
    tooltip: { formatter: (p) => `${p.name}: <b>${p.value}</b> (${p.percent}%)` },
    legend: { bottom: 0, textStyle: { fontSize: 11 } },
    series: [{ type: "pie", radius: ["48%", "72%"], center: ["50%", "45%"], itemStyle: { borderColor: SURF, borderWidth: 2 }, label: { color: TXT, formatter: "{b}\n{c}" },
      data: Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ name: RESULT_TEXT[k] || k, value: v, itemStyle: { color: RESULT_COLOR[k] || MUTED } })) }],
  };
  if (full) fullExtras(opt, {});
  return { option: opt, hint: `${SCOPE_TEXT[ctx.scope]} · ${hs.length} quests` };
}

function killAgg(ctx) {
  const m = {};
  for (const h of huntsIn(ctx)) for (const k of h.kills) { const x = m[k.name] ||= { slay: 0, capture: 0 }; x[k.how === "capture" ? "capture" : "slay"]++; }
  return m;
}
function optMonsters(ctx, full) {
  const m = Object.entries(killAgg(ctx)).sort((a, b) => (a[1].slay + a[1].capture) - (b[1].slay + b[1].capture));
  if (!m.length) return { empty: "No large monster slain or captured in this range." };
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    yAxis: { type: "category", data: m.map((x) => x[0]) },
    xAxis: { type: "value", minInterval: 1, splitNumber: 3 },
    series: [
      { name: "Slain", type: "bar", stack: "k", data: m.map((x) => x[1].slay), barMaxWidth: 16, itemStyle: { color: EMBER, borderColor: SURF, borderWidth: 1 } },
      { name: "Captured", type: "bar", stack: "k", data: m.map((x) => x[1].capture), barMaxWidth: 16, itemStyle: Object.assign({ color: VIOLET, borderColor: SURF, borderWidth: 1 }, barEnd(true)) },
    ],
  };
  if (full) fullExtras(opt, { zoomY: m.length > 25 });
  return { option: opt };
}
function optByMonster(ctx, full) {
  const by = {};
  for (const h of huntsIn(ctx)) for (const [k, v] of Object.entries(h.byTarget)) by[k] = (by[k] || 0) + v;
  let rows = Object.entries(by).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return { empty: "No damage dealt in this range." };
  const top = full ? rows : rows.slice(0, 12);
  const opt = {
    grid: baseGrid(), tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: (v) => num(v) },
    yAxis: { type: "category", data: top.map((x) => x[0]).reverse() },
    xAxis: { type: "value", splitNumber: 3, axisLabel: { formatter: (v) => short(v) } },
    series: [{ type: "bar", name: "Damage dealt", data: top.map((x) => ({ value: Math.round(x[1]), itemStyle: { color: colorFor(x[0]) || "#6f6a60" } })).reverse(), barMaxWidth: 16, itemStyle: barEnd(true),
      label: { show: true, position: "right", color: MUTED, fontSize: 10, formatter: (p) => short(p.value) } }],
  };
  if (full) fullExtras(opt, { zoomY: top.length > 25 });
  return { option: opt, hint: SCOPE_TEXT[ctx.scope] + (rows.length > 12 && !full ? ` · top 12 of ${rows.length}` : "") };
}
// --- loot: top items for the range, split by where they came from
function optLoot(ctx, full) {
  const rows = lootRows(lootOf(minutesIn(ctx)));
  if (!rows.length) return { empty: "Nothing looted in this range." };
  const top = full ? rows : rows.slice(0, 14);
  const total = rows.reduce((a, r) => a + r[1].n, 0);
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => {
      const r = top[top.length - 1 - ps[0].dataIndex];
      return `<b>${esc(r[0])}</b> ×${num(r[1].n)}<br>` + LOOT_SRC.filter((k) => r[1][k]).map((k) => `${LOOT_LABEL[k]}: ${num(r[1][k])}`).join("<br>");
    } },
    yAxis: { type: "category", data: top.map((r) => r[0]).reverse() },
    xAxis: { type: "value", minInterval: 1, splitNumber: 3 },
    series: LOOT_SRC.map((k, i) => ({ type: "bar", name: LOOT_LABEL[k], stack: "loot", barMaxWidth: 16, itemStyle: { color: LOOT_COLOR[k] },
      data: top.map((r) => r[1][k] || 0).reverse(),
      label: i === LOOT_SRC.length - 1 ? { show: true, position: "right", color: MUTED, fontSize: 10, formatter: (p) => num(top[top.length - 1 - p.dataIndex][1].n) } : undefined })),
  };
  if (full) fullExtras(opt, { zoomY: top.length > 25 });
  return { option: opt, hint: `${SCOPE_TEXT[ctx.scope]} · ${num(total)} items, ${rows.length} kinds` + (rows.length > 14 && !full ? " · top 14" : "") };
}
// --- loot per quest: items picked up during the quest + its rewards
function optHuntLoot(ctx, full) {
  const hs = huntsIn(ctx).filter((h) => isQuest(h) && h.lootN);
  if (!hs.length) return { empty: "No loot recorded in quests in this range." };
  const list = full ? hs : hs.slice(-12);
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => {
      const h = list[ps[0].dataIndex];
      return `<b>${esc(huntLabel(h))}</b><br>${num(h.lootN)} items: ${esc(itemList(h.loot, 10))}`;
    } },
    xAxis: { type: "category", data: list.map((h) => `${hhmm(h.t)}\n${h.name.length > 16 ? h.name.slice(0, 15) + "…" : h.name}`), axisLabel: { fontSize: 10, interval: 0, hideOverlap: true } },
    yAxis: { type: "value", minInterval: 1, splitNumber: 3 },
    series: ["field", "reward"].map((k) => ({ type: "bar", name: k === "field" ? "During the quest" : "Rewards", stack: "loot", barMaxWidth: 26,
      itemStyle: { color: LOOT_COLOR[k] }, data: list.map((h) => (h.lootSrc?.[k] || 0) + (k === "field" ? h.lootSrc?.town || 0 : 0)) })),
  };
  if (full) fullExtras(opt, { zoomX: list.length > 20 });
  return { option: opt, hint: SCOPE_TEXT[ctx.scope] + (hs.length > 12 && !full ? ` · last 12 of ${hs.length}` : "") };
}
function clearAgg(ctx) {
  const m = {};
  for (const h of huntsIn(ctx)) if (isQuest(h) && h.result === "clear" && h.kills.length === 1 && h.secs) (m[h.kills[0].name] ||= []).push(h);
  return Object.entries(m).map(([n, hs]) => ({ name: n, n: hs.length, best: Math.min(...hs.map((h) => h.secs)), avg: hs.reduce((a, h) => a + h.secs, 0) / hs.length, hs }))
    .sort((a, b) => a.best - b.best);
}
function optClearTimes(ctx, full) {
  const rows = clearAgg(ctx);
  if (!rows.length) return { empty: "No completed single-monster quests in this range." };
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => { const r = rows[rows.length - 1 - ps[0].dataIndex]; return `<b>${esc(r.name)}</b><br>Fastest ${clock(r.best)} · average ${clock(r.avg)}<br>${r.n} completed`; } },
    yAxis: { type: "category", data: rows.map((r) => r.name).reverse() },
    xAxis: { type: "value", splitNumber: 3, axisLabel: { formatter: (v) => clock(v) } },
    series: [
      { name: "Fastest", type: "bar", data: rows.map((r) => Math.round(r.best)).reverse(), barMaxWidth: 10, itemStyle: Object.assign({ color: EMBER }, barEnd(true)) },
      { name: "Average", type: "bar", data: rows.map((r) => Math.round(r.avg)).reverse(), barMaxWidth: 10, itemStyle: Object.assign({ color: "#5c5446" }, barEnd(true)) },
    ],
  };
  if (full) fullExtras(opt, {});
  return { option: opt, hint: SCOPE_TEXT[ctx.scope] + " · quests with one large monster, completed" };
}
function extraClearTimes(ctx) {
  return `<table class="data"><tr><th>Monster</th><th class="r">Completed</th><th class="r">Fastest</th><th class="r">Average</th><th>Fastest run</th></tr>` +
    clearAgg(ctx).map((r) => { const b = r.hs.find((h) => h.secs === r.best); return `<tr><td>${esc(r.name)}</td><td class="r">${r.n}</td><td class="r">${clock(r.best)}</td><td class="r">${clock(r.avg)}</td><td>${ddmm(b.t)} ${hhmm(b.t)} · ${esc(b.weapon || "")} · ${b.carts} carts</td></tr>`; }).join("") + "</table>";
}
function optDistance(ctx, full) {
  const days = new Map();
  for (const s of ctx.D.list) for (const b of s.minutes) { const k = dayKey(b.m * 1000); const d = days.get(k) || { foot: 0, mount: 0 }; d.foot += b.foot; d.mount += b.mount; days.set(k, d); }
  if (!days.size) return { empty: "No movement recorded yet." };
  const keys = [...days.keys()].sort();
  const start = full ? Date.parse(keys[0] + "T00:00:00") : Date.now() - 29 * 864e5;
  const all = [];
  for (let t = new Date(new Date(start).toDateString()).getTime(); t <= Date.now(); t += 864e5) all.push(dayKey(t));
  const km = (v) => +(v / 1000).toFixed(2);
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: (v) => `${v} km` },
    xAxis: { type: "category", data: all.map((d) => ddmm(Date.parse(d + "T12:00:00"))) },
    yAxis: { type: "value", name: "km", nameTextStyle: { color: MUTED }, splitNumber: 3 },
    series: [
      { name: "On foot", type: "bar", stack: "d", data: all.map((d) => km(days.get(d)?.foot || 0)), barMaxWidth: 18, itemStyle: { color: EMBER, borderColor: SURF, borderWidth: 1 } },
      { name: "On Seikret", type: "bar", stack: "d", data: all.map((d) => km(days.get(d)?.mount || 0)), barMaxWidth: 18, itemStyle: Object.assign({ color: TEAL, borderColor: SURF, borderWidth: 1 }, barEnd()) },
    ],
  };
  if (full) fullExtras(opt, { zoomX: all.length > 40 });
  return { option: opt, hint: full ? "" : "last 30 days" };
}
function optTaken(ctx, full) {
  const hs = huntsIn(ctx).filter((h) => isQuest(h) && (h.taken || h.carts || h.live));
  if (!hs.length) return { empty: "No damage taken in this range." };
  const shown = full ? hs : hs.slice(-20);
  const opt = {
    grid: baseGrid({ top: 26 }), legend: { top: 0, right: 0, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps) => { const h = shown[ps[0].dataIndex]; return `<b>${esc(h.name)}</b> · ${ddmm(h.t)}<br>Taken <b>${num(h.taken)}</b> in ${h.hitsTaken} hits<br>${h.carts} cart(s)`; } },
    xAxis: { type: "category", data: shown.map((h) => ddmm(h.t)), axisLabel: { fontSize: 10, hideOverlap: true } },
    yAxis: [{ type: "value", splitNumber: 3 }, { type: "value", max: 3, interval: 1, splitLine: { show: false } }],
    series: [
      { name: "Damage taken", type: "bar", data: shown.map((h) => Math.round(h.taken)), barMaxWidth: 16, itemStyle: Object.assign({ color: RED }, barEnd()) },
      { name: "Carts", type: "line", yAxisIndex: 1, step: "middle", data: shown.map((h) => h.carts), symbolSize: 6, lineStyle: { color: "#ff8a75", width: 1.5 }, itemStyle: { color: "#ff8a75" } },
    ],
  };
  if (full) fullExtras(opt, { zoomX: shown.length > 40 });
  return { option: opt, hint: (hs.length > 20 && !full ? "last 20 quests · " : "") + SCOPE_TEXT[ctx.scope] };
}
function playedMinutes(list) { return list.flatMap((s) => s.active); }
function optDaily(ctx, full) {
  const m = new Map();
  for (const t of playedMinutes(ctx.D.list)) { const k = dayKey(t); m.set(k, (m.get(k) || 0) + 1 / 60); }
  if (!m.size) return { empty: "No sessions yet." };
  const keys = [...m.keys()].sort();
  const start = full ? Date.parse(keys[0] + "T00:00:00") : Date.now() - 29 * 864e5;
  const days = [];
  for (let t = new Date(new Date(start).toDateString()).getTime(); t <= Date.now(); t += 864e5) days.push(dayKey(t));
  const opt = {
    grid: baseGrid({ top: 20 }),
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, formatter: (p) => `${p[0].name}<br><b>${dur(p[0].value * 3600)}</b> played` },
    xAxis: { type: "category", data: days.map((d) => ddmm(Date.parse(d + "T12:00:00"))) },
    yAxis: { type: "value", name: "hours", nameTextStyle: { color: MUTED }, splitNumber: 3 },
    series: [{ name: "Played", type: "bar", data: days.map((d) => +(m.get(d) || 0).toFixed(2)), barMaxWidth: 14, itemStyle: Object.assign({ color: EMBER }, barEnd()) }],
  };
  if (full) fullExtras(opt, { zoomX: days.length > 40 });
  return { option: opt, hint: full ? "" : "last 30 days" };
}
function optHeatmap(ctx, full) {
  const scope = ctx.scope === "session" ? "all" : ctx.scope;
  const from = scopeFrom(scope, ctx.D.cur);
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const t of playedMinutes(ctx.D.list)) if (t >= from) { const d = new Date(t); grid[(d.getDay() + 6) % 7][d.getHours()] += 1; }
  const data = [];
  let max = 0;
  grid.forEach((row, y) => row.forEach((v, x) => { data.push([x, y, v]); max = Math.max(max, v); }));
  if (!max) return { empty: "No sessions in this range." };
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const opt = {
    grid: baseGrid({ bottom: 44 }),
    tooltip: { formatter: (p) => `${days[p.value[1]]} ${pad(p.value[0])}:00–${pad((p.value[0] + 1) % 24)}:00<br><b>${p.value[2]} min</b> hunting${scope === "all" ? " (all weeks added up)" : ""}` },
    xAxis: { type: "category", data: [...Array(24).keys()].map((h) => pad(h)) },
    yAxis: { type: "category", data: days, inverse: true },
    visualMap: { min: 0, max, calculable: false, orient: "horizontal", left: "center", bottom: 0, itemHeight: 120, itemWidth: 10, text: ["more", "less"], textStyle: { color: MUTED },
      inRange: { color: ["#1c1e22", "#3d3220", "#7a5a26", "#e9a23b", "#f8dca0"] } },
    series: [{ type: "heatmap", data, itemStyle: { borderColor: SURF, borderWidth: 2, borderRadius: 2 } }],
  };
  if (full) fullExtras(opt, {});
  return { option: opt, hint: scope !== ctx.scope ? "all time" : SCOPE_TEXT[scope] };
}

// --- card plumbing
function buildCards() {
  $("chartGrid").innerHTML = CHARTS.map((c) => `<section class="frame card ${c.cls || ""}" data-chart="${c.id}">
    <div class="card-head"><h3>${c.title}</h3><span class="hint" id="hint-${c.id}"></span><button class="icon-btn" data-full="${c.id}" title="Fullscreen">⤢</button></div>
    <div class="chart-wrap"><div class="chart" id="chart-${c.id}"></div><div class="placeholder" id="ph-${c.id}" hidden></div></div></section>`).join("");
  for (const c of CHARTS) S.charts[c.id] = echarts.init($("chart-" + c.id), "mhw");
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
    if (!S.forceCharts && $("chart-" + c.id).matches(":hover")) continue;
    const res = c.option(ctx, false);
    applyChart(S.charts[c.id], res, $("ph-" + c.id));
    $("hint-" + c.id).textContent = res.hint ?? (c.scoped ? SCOPE_TEXT[S.chartScope] : "");
  }
  if (S.modal) renderModal(D);
  document.querySelectorAll("#chartScope button").forEach((b) => b.classList.toggle("on", b.dataset.scope === S.chartScope));
}
function openModal(id) {
  S.modal = { id, chart: null };
  $("modal").hidden = false;
  S.modal.chart = echarts.init($("modalChart"), "mhw");
  renderModal(view(), true);
}
function closeModal() {
  if (!S.modal) return;
  S.modal.chart.dispose();
  S.modal = null; S.ovSession = null;
  $("modal").hidden = true;
}
function renderModal(D, first) {
  const c = CHARTS.find((x) => x.id === S.modal.id);
  const ctx = { D, scope: S.chartScope };
  $("modalTitle").textContent = c.title;
  if (first || !$("modalControls").contains(document.activeElement)) {
    const seg = c.scoped ? `<div class="seg">${Object.entries(SCOPE_TEXT).map(([k, v]) => `<button data-mscope="${k}" class="${k === S.chartScope ? "on" : ""}">${v}</button>`).join("")}</div>` : "";
    $("modalControls").innerHTML = seg + (c.controls ? c.controls(ctx) : "");
  }
  const res = c.option(ctx, true);
  const chart = S.modal.chart;
  const prevZoom = !first && chart.getOption()?.dataZoom?.map((z) => ({ start: z.start, end: z.end }));
  let ph = $("modalChart").querySelector(".placeholder");
  if (!ph) { ph = document.createElement("div"); ph.className = "placeholder"; $("modalChart").appendChild(ph); }
  if (!res.empty && prevZoom && res.option.dataZoom) res.option.dataZoom.forEach((z, i) => prevZoom[i] && Object.assign(z, prevZoom[i]));
  applyChart(chart, res, ph);
  const ex = c.extra && !res.empty ? c.extra(ctx) : "";
  if ($("modalExtra").dataset.html !== ex) { $("modalExtra").innerHTML = ex; $("modalExtra").dataset.html = ex; }
  chart.resize();
}

function renderNav() {
  const st = S.state || {};
  $("navRight").innerHTML = `<span class="dot${st.live ? " on" : st.running ? " away" : ""}" style="display:inline-block;vertical-align:1px;margin-right:6px"></span>${S.offline ? "server offline" : st.live ? "hunting · live" : st.running ? "game open" : "game closed"}`;
}
function renderFoot() {
  const st = S.state;
  if (!st) return;
  const bits = [];
  if (st.lastEvent) bits.push(`Last script event ${ddmm(Date.parse(st.lastEvent))} ${hms(Date.parse(st.lastEvent))}`);
  if (st.scriptVersion) bits.push(`script ${st.scriptVersion}`);
  if (st.errors) bits.push(`${st.errors} script error(s), see Field & system`);
  bits.push(`${num(S.events.length)} events · ${num(S.hunts.size)} quests/field groups`);
  bits.push(`REFramework ${st.reframework ? "installed" : "missing"} · script ${st.scriptInstalled ? "installed" : "missing"}`);
  $("foot").textContent = bits.join(" · ");
}

// =============================================================== wiring ===
buildCards();
document.addEventListener("click", (e) => {
  const t = e.target;
  const full = t.closest("[data-full]");
  if (full) { openModal(full.dataset.full); return; }
  const jump = t.closest("[data-ovjump]");
  if (jump && S.modal) {
    const h = S.hunts.get(+jump.dataset.ovjump);
    if (h) S.modal.chart.dispatchAction({ type: "dataZoom", startValue: h.t - 60000, endValue: (h.live ? Date.now() : h.tEnd) + 60000 });
    return;
  }
  const chip = t.closest(".chip");
  if (chip) { S.enabled[chip.dataset.type] = !S.enabled[chip.dataset.type]; localStorage.setItem("mhw.types", JSON.stringify(S.enabled)); S.forceTl = true; renderAll(); return; }
  const ts = t.closest("#tlScope button");
  if (ts) { S.tlScope = ts.dataset.scope; localStorage.setItem("mhw.tlScope", S.tlScope); S.forceTl = true; renderAll(); return; }
  const cs = t.closest("#chartScope button, [data-mscope]");
  if (cs) { S.chartScope = cs.dataset.scope || cs.dataset.mscope; localStorage.setItem("mhw.chartScope", S.chartScope); S.forceCharts = true; renderAll(); if (S.modal) renderModal(view(), true); return; }
  if (t.id === "modal") closeModal();
});
document.addEventListener("change", (e) => {
  const os = e.target.closest("[data-ovsession]");
  if (os) { S.ovSession = +os.value; renderModal(view(), true); }
});
$("modalClose").addEventListener("click", closeModal);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
let searchTimer;
$("search").addEventListener("input", (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { S.search = e.target.value; S.forceTl = true; renderAll(); }, 200); });
$("follow").addEventListener("change", () => { S.forceTl = true; renderAll(); });
setInterval(() => { if (S.loaded) renderHero(derive()); }, 1000);
$("quitBtn").addEventListener("click", async () => {
  if (!confirm("Stop the dashboard server?\n\nThe game and the in-game script keep running; hunts are still written to the event file and show up when you start the server again.")) return;
  try { await fetch("/api/quit", { method: "POST", headers: { "X-MHW": "1" } }); } catch {}
  S.stopped = true;
  document.body.insertAdjacentHTML("beforeend", `<div class="stopped"><div class="frame"><h2>Server stopped</h2>
    <div class="muted">Start it again with <code>${S.state?.platform === "windows" ? "Start MH Wilds Timeline.bat" : "./run.sh"}</code> in ${esc(S.state?.projectDir || "the project folder")}, then reload this page.</div></div></div>`);
});
poll();

// ---------- game setup dialog
const fmtBytes = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(b >= 1e8 ? 0 : 1)} MB` : b >= 1e3 ? `${Math.round(b / 1e3)} kB` : `${b} B`);
const fmtWhen = (iso) => (iso ? `${ddmm(Date.parse(iso))} ${hhmm(Date.parse(iso))}` : "—");
async function openSetup(result) {
  const dlg = $("setupDlg");
  if (!dlg.open) dlg.showModal();
  let d;
  try { d = await (await fetch("/api/setup", { cache: "no-store" })).json(); }
  catch { $("setupBody").innerHTML = `<p class="no">Server not reachable.</p>`; return; }
  const R = d.reframework, Sc = d.script, P = d.proton;
  const total = d.files.reduce((a, f) => a + f.bytes, 0);
  const cacheTotal = d.caches.reduce((a, f) => a + f.bytes, 0);
  const closed = !d.running && d.gameFound, win = d.platform === "windows";
  const yes = (b, t) => `<span class="${b ? "ok" : "no"}">${b ? "✔" : "✘"}</span> ${t}`;
  const outdated = Sc.installed && Sc.version !== Sc.projectVersion;
  $("setupBody").innerHTML = `
    <div class="su-sec"><h3>Status</h3><div class="su-grid">
      <span class="k">Game</span><span>${d.running ? "running" : "closed"}</span>
      <span class="k">REFramework</span><span>${yes(R.installed, R.installed ? `installed ${fmtWhen(R.installedAt)}${R.version ? ` · v${esc(R.version)}` : ""}` : "not installed")}</span>
      <span class="k">Last loaded in game</span><span>${R.lastLoaded ? fmtWhen(R.lastLoaded) + (R.loadedSinceInstall ? "" : " (before the current install)") : "never"}</span>
      <span class="k">Timeline script</span><span>${yes(Sc.installed, Sc.installed ? `installed · ${esc(Sc.version || "?")}${outdated ? ` <span class="no">(newer ${esc(Sc.projectVersion)} available, use Install)</span>` : ""}` : "not installed")}</span>
      ${win ? `<span class="k">Game folder</span><span>${d.gameFound ? `<code>${esc(d.gameDir)}</code>` : `<span class="no">not found</span> · set it in <code>Start MH Wilds Timeline.bat</code>`}</span>` : `<span class="k">Proton</span><span>${esc(P.tool || "unknown")}${P.version ? ` · ${esc(P.version)}` : ""}${P.default ? " <span class='muted'>(Steam default)</span>" : ""}</span>
      <span class="k">Launch options</span><span>${d.launchOptions ? `<code>${esc(d.launchOptions)}</code>` : "<span class='muted'>none</span>"}</span>`}
      <span class="k">Recorded hunts</span><span>${d.events.game.length} file(s) in the game folder, ${d.events.archive.length} archived</span>
    </div></div>

    ${win ? "" : `<div class="su-sec"><h3>Is a Steam launch option needed?</h3>
      <div class="verdict ${esc(d.level)}">${esc(d.verdict)}</div>
      <p class="su-note">Proton (Wine) has its own <code>dinput8.dll</code>. ${esc(P.tool || "This Proton")} prefers the copy in the game folder, which is REFramework, so nothing has to be set.
        You only need an option if REFramework stops loading. That can happen after switching the game to another Proton, for example Valve's Proton or an older GE build. Signs: the Insert menu is missing in game and this page says "game open · script silent". Then set:</p>
      <p class="su-note"><code>WINEDLLOVERRIDES="dinput8=n,b" %command%</code> = use REFramework's file (<b>n</b>ative) first, Wine's own (<b>b</b>uiltin) as fallback.</p>
      <p class="su-note">To play <b>one</b> launch without mods: <code>WINEDLLOVERRIDES="dinput8=b" %command%</code> (Wine's own copy only). Clear it afterwards.
        Set these in Steam → Monster Hunter Wilds → Properties → Launch options. This page only reads them.</p>
    </div>`}

    <div class="su-sec"><h3>Install</h3><div class="su-act">
      <button class="btn" data-setup="install-reframework" ${closed ? "" : "disabled"}>${R.installed ? "Update REFramework" : "Install REFramework"}</button>
      <span class="muted">${d.running ? "<b class='no'>Close the game first.</b> " : ""}${d.gameFound ? "" : `<b class='no'>Game not found in ${esc(d.gameDir)}.</b> `}Downloads the latest official nightly (praydog/REFramework-nightly) and puts only its <code>dinput8.dll</code> next to the game, plus the timeline script ${esc(Sc.projectVersion)}.
        ${R.installed ? "Use it to get a newer build, e.g. when the game hangs or crashes with REFramework after a game update." : "The first start afterwards takes a bit longer."} Needs internet; takes a few seconds.</span>
      <button class="btn ghost" data-setup="fetch-assets">Download game art</button>
      <span class="muted">Monster icons and renders, frames, element and item icons, small monster data (about 60 MB into web/assets, local only). Takes a minute; reload the page afterwards.</span>
      <button class="btn ghost" data-setup="update-guide">Update monster data</button>
      <span class="muted">Field guide facts and drop rates from the open database wilds.mhdb.io: ${d.guide.monsters} large monsters${d.guide.updated ? `, stored ${fmtWhen(d.guide.updated)}` : ""}. Fetch again after a game update adds monsters.</span>
      ${Sc.installed && !outdated
        ? `<button class="btn ghost" data-setup="remove-script">Remove timeline script</button><span class="muted">Stops recording; REFramework stays. Takes effect at the next game start.</span>`
        : `<button class="btn" data-setup="install-script">${outdated ? "Update" : "Install"} timeline script</button><span class="muted">Copies version ${esc(Sc.projectVersion)} into reframework/autorun. Takes effect at the next game start.</span>`}
    </div></div>

    <div class="su-sec"><h3>Clean up</h3><div class="su-act">
      <button class="btn danger" data-setup="remove-reframework" ${closed && d.files.length ? "" : "disabled"}>Remove REFramework</button>
      <span class="muted">${d.running ? "<b class='no'>Close the game first.</b> " : ""}Leaves the game unmodded, as Steam installed it. Your recorded hunts are first moved to <code>${esc(d.events.archiveDir)}</code>, so the dashboard keeps them. Then every REFramework file is deleted from the game folder (${fmtBytes(total)}):
        <br>${d.files.map((f) => `${esc(f.name)} <span class="muted">${fmtBytes(f.bytes)}</span>`).join(" · ") || "<span class='ok'>✔ nothing left</span>"}
        <br><span class="muted">_storage_/ = copies of the game's own DLLs that REFramework made at first start; *.prev.txt = log of the launch before.${win ? "" : " A dinput8 launch option (if set) stays; clear it in Steam."} Install above puts it back.</span></span>
      <button class="btn ghost" data-setup="reset-caches" ${closed && d.caches.length ? "" : "disabled"}>Reset shader caches</button>
      <span class="muted">Not REFramework's: the game's <code>shader.cache</code>${win ? "" : " and vkd3d-proton's pipeline cache"} next to the exe (${fmtBytes(cacheTotal)}: ${d.caches.map((f) => esc(f.name)).join(", ") || "none"}). Try this if the game hangs or crashes at start even without REFramework. The next start compiles shaders again for a few minutes; let it finish.</span>
    </div></div>
    ${result ? `<div class="su-result"><b class="${result.ok ? "ok" : "no"}">${result.ok ? "Done" : "Not done"}</b><ul>${[...(result.done || []), ...(result.error ? [result.error] : [])].map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}`;
}
$("setupBtn").addEventListener("click", () => openSetup());
$("setupClose").addEventListener("click", () => $("setupDlg").close());
$("setupBody").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-setup]");
  if (!b) return;
  const a = b.dataset.setup;
  const ask = { "remove-reframework": "Remove REFramework from the game folder?\n\nRecorded hunts are moved to the dashboard first. The game runs unmodded afterwards.",
                "install-reframework": "Download the latest REFramework nightly from GitHub and install it with the timeline script?",
                "reset-caches": "Delete the game's shader cache?\n\nThe next start compiles shaders again (a few minutes on the title screen).",
                "remove-script": "Remove the timeline script? Hunts will no longer be recorded." }[a];
  if (ask && !confirm(ask)) return;
  b.disabled = true;
  if (a === "install-reframework") b.textContent = "Downloading…";
  let res;
  try { res = await (await fetch("/api/setup", { method: "POST", headers: { "X-MHW": "1", "Content-Type": "application/json" }, body: JSON.stringify({ action: a }) })).json(); }
  catch { res = { ok: false, error: "Server not reachable." }; }
  openSetup(res);
});

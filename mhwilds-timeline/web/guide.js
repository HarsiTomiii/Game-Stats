// Monster field guide page. Merges three sources per large monster:
//  - facts from the open MH Wilds database (server /api/guide: class, behaviour, weaknesses, parts, drop tables)
//  - the game's own hunt log read from the save by the in-game script (hunted / captured, size records, crowns)
//  - this dashboard's own records (S.monsters: every kill with time, quest, size; loot credited to the monster)
// All icons are drawn here as simple SVG shapes (no game assets).

const G = { data: null, huntlog: null, updated: null, assets: {}, kind: localStorage.getItem("mhw.gKind") || "large", sel: null, tab: localStorage.getItem("mhw.gTab") || "log",
  rank: localStorage.getItem("mhw.gRank") || "high", filter: "all", q: "", lastFetch: 0, lastList: "", part: {}, heroId: null };

const SPECIES = [
  ["flying-wyvern", "Flying Wyverns"], ["fanged-beast", "Fanged Beasts"], ["bird-wyvern", "Bird Wyverns"],
  ["brute-wyvern", "Brute Wyverns"], ["leviathan", "Leviathans"], ["temnoceran", "Temnocerans"], ["amphibian", "Amphibians"],
  ["cephalopod", "Cephalopods"], ["demi-elder", "Demi-Elders"], ["elder-dragon", "Elder Dragons"], ["construct", "Constructs"],
  ["machine", "Machines"], ["herbivore", "Herbivores"], ["neopteron", "Neopterons"], ["wingdrake", "Wingdrakes"], ["other", "Other"],
];
const speciesGroup = (sp) => (SPECIES.some(([k]) => k === sp) ? sp : "other");   // a class this list does not know must not vanish
const SPECIES_ONE = { "flying-wyvern": "Flying Wyvern", "fanged-beast": "Fanged Beast", "bird-wyvern": "Bird Wyvern", "brute-wyvern": "Brute Wyvern",
  leviathan: "Leviathan", temnoceran: "Temnoceran", amphibian: "Amphibian", cephalopod: "Cephalopod", "demi-elder": "Demi-Elder",
  "elder-dragon": "Elder Dragon", construct: "Construct", machine: "Machine", herbivore: "Herbivore", neopteron: "Neopteron", wingdrake: "Wingdrake", other: "Large monster" };
const GLYPH = {
  "flying-wyvern": "M3 15C7 8 12 6 21 5C17 9 15 12 14 17C12 14 9 13 3 15ZM14 17 12 21",
  "fanged-beast": "M5 6C9 4 15 4 19 6L17 10 15 8 13 15 12 8 11 15 9 8 7 10Z",
  "bird-wyvern": "M4 18C6 10 12 5 20 4C17 8 16 11 16 14L12 13 10 17ZM8 15 6 19",
  "brute-wyvern": "M4 10C6 5 15 4 20 8L18 12 14 11 12 16 9 12 6 14Z",
  leviathan: "M3 15C6 11 9 11 12 14S18 16 21 12M5 10C8 6 12 6 14 9",
  temnoceran: "M12 9a2.6 2.6 0 1 0 .01 0M12 15a2 2 0 1 0 .01 0M10 10 4 6M14 10 20 6M9.5 13H3M14.5 13H21M10 16l-5 4M14 16l5 4",
  amphibian: "M5 17C5 11 9 9 12 9S19 11 19 17ZM8 7.5a1.6 1.6 0 1 0 .01 0M16 7.5a1.6 1.6 0 1 0 .01 0",
  cephalopod: "M12 4C8 4 7 8 8 11L6 19M10 12V20M14 12V20M16 11 18 19M12 4C16 4 17 8 16 11Z",
  "demi-elder": "M3 12C7 6 17 6 21 12 17 18 7 18 3 12ZM12 9a3 3 0 1 0 .01 0",
  "elder-dragon": "M4 18 6 7 10 12 12 4 14 12 18 7 20 18Z",
  construct: "M12 8a4 4 0 1 0 .01 0M12 3V6M12 18V21M3 12H6M18 12H21M5.6 5.6 7.7 7.7M16.3 16.3 18.4 18.4M5.6 18.4 7.7 16.3M16.3 7.7 18.4 5.6",
  machine: "M12 3 20 7.5V16.5L12 21 4 16.5V7.5ZM12 8V16M8 10 16 14",
  other: "M12 5 19 12 12 19 5 12Z",
};
const ELEM = {
  fire: { label: "Fire", color: "#e0522f", d: "M12 2C14 7 19 9 18 15 17.5 19 15 22 12 22 8 22 6 19 6 15.5 6 12 9 10 9 6 11 8 11 10 12 11 13 8 13 5 12 2Z" },
  water: { label: "Water", color: "#3d8fe0", d: "M12 2C15 7 19 11 19 15 19 19 16 22 12 22S5 19 5 15C5 11 9 7 12 2Z" },
  thunder: { label: "Thunder", color: "#f2d33b", d: "M13 2 5 14H11L10 22 19 9H13Z" },
  ice: { label: "Ice", color: "#9ed8f0", d: "M12 2 17 9 12 22 7 9ZM3 9H21" },
  dragon: { label: "Dragon", color: "#a54fc8", d: "M12 2 14 8 20 6 16 11 22 14 15 15 16 22 12 17 8 22 9 15 2 14 8 11 4 6 10 8Z" },
};
const STATUS = { poison: "Poison", paralysis: "Paralysis", sleep: "Sleep", blastblight: "Blast", stun: "Stun", exhaust: "Exhaust",
  flash: "Flash pod", noise: "Sonic", "sonic-bomb": "Sonic bomb", "shock-trap": "Shock trap", "pitfall-trap": "Pitfall trap",
  "dung-pod": "Dung pod", meat: "Meat", "tranq-bomb": "Tranq bomb", "screamer-pod": "Screamer pod" };
const COND = { "target-reward": "Target reward", carve: "Carve", "carve-severed": "Carve (severed)", "carve-rotten": "Carve (rotten)",
  "carve-rotten-severed": "Carve (rotten, severed)", "carve-crystallized": "Carve (crystallized)", "broken-part": "Break",
  "broken-fragment": "Fragment", "wound-destroyed": "Wound", "tempered-wound-destroyed": "Tempered wound" };
const ITEM_COLOR = { white: "#e8e4da", red: "#d9483b", gray: "#9a9a9a", yellow: "#e8c840", blue: "#4a86d8", sky: "#7fc4e8",
  pink: "#e58fb5", green: "#6fb84f", brown: "#a87a4c", purple: "#9a63c8", vermilion: "#e8603a", ultramarine: "#3f5ad0",
  rose: "#d8607a", orange: "#e8913a", "blue-purple": "#6e6ad8", "dark-purple": "#6a3f8a" };
const ITEM_SHAPE = {
  scale: "M12 3C17 6 19 11 12 21 5 11 7 6 12 3Z", hide: "M5 5H19L18 19 12 16 6 19Z",
  bone: "M7 4C9 4 10 6 9 8L16 15C18 14 20 15 20 17S18 20 17 19C18 21 16 22 15 20 14 19 15 18 15 17L8 10C6 11 4 10 4 8S6 5 7 6C6 5 6 4 7 4Z",
  claw: "M6 20C6 11 11 5 19 3 15 8 13 13 13 20Z", shell: "M3 17C4 9 8 5 12 5S20 9 21 17ZM8 16 9.5 8M12 16V6.5M16 16 14.5 8",
  plate: "M12 3 19 7V17L12 21 5 17V7Z", gem: "M7 4H17L21 9 12 21 3 9ZM3 9H21M9 4 12 9 15 4", tail: "M4 6C10 6 13 9 14 13S18 18 21 17C18 21 12 21 10 17 8 13 7 10 4 6Z",
  wing: "M3 18 12 4 21 18 12 14Z", skull: "M12 3C17 3 20 7 20 11 20 14 18 15 17 16V20H7V16C6 15 4 14 4 11 4 7 7 3 12 3Z",
  medulla: "M12 3C16 8 19 11 19 15A7 7 0 0 1 5 15C5 11 8 8 12 3Z", extract: "M9 3H15V8L20 19C20.5 20.5 19.5 21 18 21H6C4.5 21 3.5 20.5 4 19L9 8Z",
  honey: "M9 3H15V8L20 19C20.5 20.5 19.5 21 18 21H6C4.5 21 3.5 20.5 4 19L9 8Z", powder: "M3 19C6 12 9 9 12 9S18 12 21 19Z",
  ore: "M4 15 7 7 13 4 19 8 20 15 14 20 8 19Z", certificate: "M5 5H17C18.5 5 19 6 19 7V19H7C5.5 19 5 18 5 17ZM8 9H16M8 12H16M8 15H13",
  crystal: "M12 2 17 8 15 22H9L7 8Z", "armor-sphere": "M12 4A8 8 0 1 0 12.01 4ZM6 12H18",
};
const CROWN = { gold: ["#f0c24a", "Gold crown (largest)"], silver: ["#c9d0d8", "Silver crown"], mini: ["#d9a441", "Miniature crown"] };

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// manifest paths are relative to web/assets
function assetPaths(a) {
  const pre = (p) => (p && !p.startsWith("assets/") ? "assets/" + p : p);
  for (const m of Object.values(a.monsters || {})) { m.icon = pre(m.icon); m.render = pre(m.render); }
  for (const k of ["status", "ui"]) for (const [n, p] of Object.entries(a[k] || {})) a[k][n] = pre(p);
  return a;
}
// game art from assets/manifest.json (fetch_assets.py); every helper falls back to the drawn SVG when a file is missing
const art = (name) => G.assets.monsters?.[name] || G.assets.monsters?.[Object.keys(G.assets.monsters || {}).find((k) => norm(k) === norm(name))] || {};
const STATUS_ART = { blastblight: "blast", blast: "blast", poison: "poison", paralysis: "paralysis", sleep: "sleep", stun: "stun" };
const statusImg = (k, cls = "s") => { const a = G.assets.status?.[STATUS_ART[k] || k]; return a ? `<img class="gi ${cls}" src="${a}" alt="">` : ""; };
function monIcon(name, species, unseen, sel) {
  const a = art(name);
  return a.icon ? `<span class="mi${a.opaque ? " op" : ""}"><img src="${a.icon}" alt="" loading="lazy"></span>` : `<span class="med">${medallion(species, unseen, sel)}</span>`;
}
function medallion(species, unseen, sel) {
  const d = GLYPH[species] || GLYPH.other;
  return `<svg viewBox="0 0 100 100"><defs><radialGradient id="mg" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#3a3022"/><stop offset="1" stop-color="#110f0c"/></radialGradient></defs>
    <path d="M50 3 97 50 50 97 3 50Z" fill="url(#mg)" stroke="${sel ? "#f0a030" : "#cdbb94"}" stroke-opacity="${sel ? 1 : .55}" stroke-width="1.5"/>
    <path d="M50 11 89 50 50 89 11 50Z" fill="none" stroke="#cdbb94" stroke-opacity=".18"/>
    ${unseen ? `<text x="50" y="62" text-anchor="middle" font-family="Fira Sans Condensed" font-size="34" fill="#8d8063">?</text>`
      : `<g transform="translate(26 26) scale(2)" fill="none" stroke="${sel ? "#f3c56b" : "#d8c9a6"}" stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round"><path d="${d}"/></g>`}</svg>`;
}
const elemIcon = (k, cls = "") => (G.assets.status?.[k] ? `<img class="gi ${cls}" src="${G.assets.status[k]}" alt="${ELEM[k].label}">`
  : `<svg viewBox="0 0 24 24"><path d="${ELEM[k].d}" fill="${ELEM[k].color}" stroke="rgba(0,0,0,.5)" stroke-width=".8"/></svg>`);
const crownIcon = (k, off) => `<span class="crown${off ? " off" : ""}" title="${CROWN[k][1]}"><svg viewBox="0 0 18 11"><path d="M1 10 2 3 6 7 9 1 12 7 16 3 17 10Z" fill="${CROWN[k][0]}" stroke="rgba(0,0,0,.5)" stroke-width=".7"/></svg></span>`;
function itemIcon(kind, color, iconId) {
  const d = ITEM_SHAPE[kind] || "M12 4A8 8 0 1 0 12.01 4Z";
  const c = ITEM_COLOR[color] || "#b9ab8c";
  if (iconId != null && (G.assets.items || []).includes(iconId)) {   // the game's glyph, tinted like in game
    const src = `assets/items/${String(iconId).padStart(3, "0")}.png`;
    return `<span class="ico gl" style="--c:${c};--m:url(${src})"><i></i><img src="${src}" alt="" loading="lazy"></span>`;
  }
  return `<span class="ico"><svg viewBox="0 0 24 24"><path d="${d}" fill="${c}" stroke="rgba(0,0,0,.6)" stroke-width="1" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="rgba(255,255,255,.25)" stroke-width=".6" transform="translate(-.6 -.6)"/></svg></span>`;
}
const stars = (n, max = 3) => (n <= 0 ? `<span class="stars x">✕</span>` : `<span class="stars">${"★".repeat(Math.min(n, max))}<span class="off">${"★".repeat(Math.max(0, max - n))}</span></span>`);
const partName = (p) => String(p || "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// ---------------------------------------------------------------- data
async function guideFetch(force) {
  if (!force && Date.now() - G.lastFetch < 60000) return;
  G.lastFetch = Date.now();
  try {
    const d = await (await fetch("/api/guide", { cache: "no-store" })).json();
    G.data = d.guide || []; G.extra = d.extra || {}; G.huntlog = d.huntlog; G.updated = d.updated; G.assets = assetPaths(d.assets || {});
    G.lastList = ""; G.part = {};
    renderGuide();
  } catch { /* server offline: keep what we have */ }
}

// one row per monster: database entry + game hunt log + own records
function guideRows() {
  const logs = G.huntlog?.monsters || [];
  const byName = new Map(logs.filter((m) => m.name).map((m) => [norm(m.name), m]));
  const rows = (G.data || []).map((g) => ({ name: g.name, g, lg: byName.get(norm(g.name)) || logs.find((m) => m.fixed === g.fixed) || null }));
  const known = new Set(rows.map((r) => norm(r.name)));
  // monsters the dashboard saw that the database does not list (newer than the data)
  for (const [name, m] of Object.entries(S.monsters || {})) if (!known.has(norm(name)) && (m.large || m.slain)) { rows.push({ name, g: null, lg: byName.get(norm(name)) || null }); known.add(norm(name)); }
  for (const lg of logs) if (lg.name && !known.has(norm(lg.name))) rows.push({ name: lg.name, g: null, lg });
  for (const r of rows) {
    const mine = S.monsters?.[r.name] || null;
    r.mine = mine;
    r.species = r.g?.species || "other";
    r.small = r.g ? !!r.g.small : r.lg ? !!r.lg.small : !mine?.large;
    r.myKills = mine ? mine.slain + mine.captured : 0;
    r.hunted = r.lg ? (r.lg.hunted ?? (r.lg.slain || 0) + (r.lg.captured || 0)) : r.myKills;
    r.captured = r.lg ? r.lg.captured || 0 : mine?.captured || 0;
    r.slain = r.lg ? (r.lg.slain ?? r.hunted - r.captured) : mine?.slain || 0;
    // a kill the game's log does not show yet (it is read with a delay): count it already
    const fresh = r.lg && !r.small ? (mine?.kills || []).filter((k) => k.ts > G.huntlog.ts && Date.now() - Date.parse(k.ts) < 180000) : [];
    for (const k of fresh) { r.hunted++; r[k.how === "capture" ? "captured" : "slain"]++; }
    r.seen = r.lg ? r.lg.state !== "NONE" : !!(mine && (r.myKills || mine.dealt || mine.quests));
    if (r.small) { r.hunted = r.lg ? (r.lg.slain ?? r.lg.hunted ?? 0) : mine?.slain || 0; r.slain = r.hunted; r.captured = 0; r.seen = r.seen || r.hunted > 0; }
    r.crowns = crownsOf(r);
  }
  return rows;
}
// crowns: from the game's size records (percent of base size) or crowns seen at kills
function crownsOf(r) {
  const c = { mini: false, silver: false, gold: false };
  const lg = r.lg, sz = r.g?.size;
  const lim = {
    mini: lg?.crownMini ?? (sz ? (sz.mini / sz.base) * 100 : 90),
    silver: lg?.crownSilver ?? (sz ? (sz.silver / sz.base) * 100 : 115),
    gold: lg?.crownGold ?? (sz ? (sz.gold / sz.base) * 100 : 123),
  };
  if (lg && !lg.noCrown && r.hunted > 0) {
    if (lg.min && lg.min <= lim.mini) c.mini = true;
    if (lg.max && lg.max >= lim.silver) c.silver = true;
    if (lg.max && lg.max >= lim.gold) c.gold = true;
  }
  for (const k of r.mine?.kills || []) if (k.crown && c[k.crown] === false) c[k.crown] = true;
  if (c.gold) c.silver = true;
  c.lim = lim;
  return c;
}
const cm = (pct, r) => { const base = r.lg?.base || r.g?.size?.base; return pct && base ? `${(pct / 100 * base).toFixed(1)} cm` : null; };

// ---------------------------------------------------------------- render
function renderGuide() {
  if ($("pageGuide").hidden) return;
  if (!G.data) { guideFetch(true); return; }
  const rows = guideRows();
  const sel0 = rows.find((r) => r.name === G.sel);
  if (sel0 && sel0.small !== (G.kind === "small")) G.kind = sel0.small ? "small" : "large";
  const pool = rows.filter((r) => r.small === (G.kind === "small"));
  if (!G.sel || !pool.some((r) => r.name === G.sel)) {
    const fromHash = decodeURIComponent((location.hash.split("/")[1] || ""));
    G.sel = pool.find((r) => r.name === fromHash)?.name || pool.filter((r) => r.seen).sort((a, b) => b.hunted - a.hunted)[0]?.name || pool[0]?.name;
  }
  renderGuideList(rows);
  renderGuideDetail(rows.find((r) => r.name === G.sel));
  const lg = G.huntlog;
  $("gFoot").textContent = [
    lg ? `Game hunt log read ${ddmm(Date.parse(lg.ts))} ${hhmm(Date.parse(lg.ts))} (in-game script 0.3+)` : "No hunt log from the game yet: start the game with script 0.3.0 or newer. Until then counts come from this dashboard only.",
    `Monster facts and drop rates: wilds.mhdb.io${G.updated ? `, stored ${ddmm(Date.parse(G.updated))}/${new Date(G.updated).getFullYear()}` : ""}`,
  ].join(" · ");
}

function renderGuideList(rows) {
  const q = norm(G.q);
  rows = rows.filter((r) => r.small === (G.kind === "small"));
  const vis = rows.filter((r) => (G.filter === "all" || (G.filter === "hunted" ? r.hunted > 0 : r.hunted === 0)) && (!q || norm(r.name).includes(q)));
  const html = SPECIES.map(([sp, label]) => {
    const list = vis.filter((r) => speciesGroup(r.species) === sp).sort((a, b) => a.name.localeCompare(b.name));
    if (!list.length) return "";
    return `<div class="g-class">${label}</div><div class="g-grid">${list.map((r) => {
      const sel = r.name === G.sel;
      const cr = ["mini", "silver", "gold"].filter((k) => r.crowns[k]);
      return `<button class="g-tile${sel ? " sel" : ""}${r.seen ? "" : " unseen"}${r.hunted > 0 ? "" : " shadow"}" data-mon="${esc(r.name)}" title="${esc(r.name)}${r.hunted ? ` · hunted ${r.hunted}` : ""}">
        ${r.hunted ? `<span class="cnt">${r.hunted}</span>` : ""}${cr.length ? `<span class="crowns">${cr.map((k) => crownIcon(k)).join("")}</span>` : ""}
        ${monIcon(r.name, r.species, !r.seen, sel)}<span class="nm">${r.seen ? esc(r.name) : "Unknown"}</span></button>`;
    }).join("")}</div>`;
  }).join("") || `<div class="g-empty">No monster matches.</div>`;
  if (html !== G.lastList) { $("gList").innerHTML = html; G.lastList = html; }
  const hunted = rows.filter((r) => r.hunted > 0).length, seen = rows.filter((r) => r.seen).length;
  const crowns = rows.reduce((a, r) => a + ["mini", "silver", "gold"].filter((k) => r.crowns[k]).length, 0);
  $("gCount").innerHTML = G.kind === "small" ? `Hunted <b>${hunted}</b> of ${rows.length} kinds · <b>${num(rows.reduce((a, r) => a + r.hunted, 0))}</b> killed in total`
    : `Hunted <b>${hunted}</b> of ${rows.length} · discovered <b>${seen}</b> · crowns <b>${crowns}</b>`;
  document.querySelectorAll("#gKind button").forEach((b) => b.classList.toggle("on", b.dataset.k === G.kind));
  $("gTitle").textContent = G.kind === "small" ? "Small Monster Field Guide" : "Large Monster Field Guide";
  document.querySelectorAll("#gFilter button").forEach((b) => b.classList.toggle("on", b.dataset.f === G.filter));
}

// a picture with a background has no outline, its shadow would be a black box: the icon until the monster is hunted
const artOf = (r) => { const a = art(r.name); return a.scene && r.hunted <= 0 ? { ...a, render: null, scene: false } : a; };
function renderGuideDetail(r) {
  if (!r) { $("gDetail").innerHTML = `<div class="g-empty">No monster data yet.</div>`; G.heroId = null; return; }
  const g = r.g || {}, mine = r.mine || { kills: [], loot: {}, lootN: 0, dealt: 0, best: null, quests: 0 };
  const kills = (mine.kills || []).map((k) => ({ ...k, t: Date.parse(k.ts) })).sort((a, b) => b.t - a.t);
  const first = kills[kills.length - 1], last = kills[0];
  const sizeMax = r.lg?.max, sizeMin = r.lg?.min;
  const a = artOf(r);
  const shadow = r.hunted <= 0;   // not hunted yet: shadow art only, no spoiler of the look
  // the hero frame (with the sliding-in picture) is rebuilt only when the monster (or its shadow state) changes;
  // numbers, tabs and the tab body update inside it
  const heroId = r.name + "|" + shadow + "|" + (a.render || a.icon || "");
  if (G.heroId !== heroId) {
    const pic = a.render || a.icon;
    $("gDetail").innerHTML = `
      <div class="g-hero${shadow ? " shadow" : ""}" id="gHero">
        ${pic ? `<img class="render${a.render ? (a.scene ? " scene" : "") : " icon"}${!a.render && a.opaque ? " op" : ""}" src="${pic}" alt="" data-zoom="1" title="${shadow ? "Hunt it to reveal it" : "Click to enlarge"}">` : ""}
        ${G.assets.ui?.["ring-r"] ? `<img class="ring" src="${G.assets.ui["ring-r"]}" alt="">` : ""}
        ${pic ? `<button class="g-zoom" data-zoom="1" title="${shadow ? "Shadow only until you hunt it" : "Show the image large"}">⤢ View image</button>` : ""}
        <div class="g-hero-in" id="gHeroIn"></div>
      </div>
      <div id="gStats"></div><div id="gTabs"></div><div class="g-body" id="gBody"></div>`;
    G.heroId = heroId; G.part = {};
  }
  const tabs = r.small ? [["behavior", "Behavior"], ["strategy", "Weak Points"], ["materials", "Materials"], ["log", "Hunting Log"]]
    : [["behavior", "Behavior"], ["strategy", "Weaknesses"], ["gear", "Equipment"], ["materials", "Materials"], ["log", "Hunting Log"], ["loot", "My Loot"]];
  const tabSel = tabs.some((t) => t[0] === G.tab) ? G.tab : "log";
  const body = { behavior: tabBehavior, strategy: tabStrategy, gear: (...a) => (typeof equipTab === "function" ? equipTab(...a) : ""), materials: tabMaterials, log: r.small ? tabLogSmall : tabLog, loot: tabLoot }[tabSel](r, g, mine, kills);
  const parts = {
    gHeroIn: `
      ${a.icon ? `<div class="mi${a.opaque ? " op" : ""}"><img src="${a.icon}" alt=""></div>` : `<div class="med">${medallion(r.species, !r.seen, true)}</div>`}
      <div>
        <div class="cls">${esc(SPECIES_ONE[r.species] || "Large monster")}${r.small ? " · small monster" : ""}</div>
        <h1>${esc(r.name)}</h1>
        <div class="tags">${(g.variants || []).map((v) => `<span class="g-tag">${esc(v)}</span>`).join("")}${(g.elements || []).map((e) => `<span class="g-tag warn">${esc(e)}</span>`).join("")}
          ${["mini", "silver", "gold"].filter((k) => r.crowns[k]).map((k) => `<span class="g-tag">${crownIcon(k)} ${CROWN[k][1].split(" (")[0]}</span>`).join("")}
          ${shadow ? `<span class="g-tag">Not hunted yet</span>` : ""}</div>
        <div class="big"><span class="n">${num(r.hunted)}</span><span class="k">${r.small ? "Killed" : "Hunted"}</span></div>
      </div>`,
    gStats: r.small ? `<div class="g-stats" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      ${stat("Killed", num(r.hunted), r.lg ? "game total" : "logged by the dashboard")}
      ${stat("Logged kills", num(mine.slain || 0), "since the dashboard")}
      ${stat("First logged", mine.firstTs ? ddmm(Date.parse(mine.firstTs)) : "—", mine.firstTs ? hhmm(Date.parse(mine.firstTs)) : "")}
      ${stat("Last logged", mine.lastTs ? ddmm(Date.parse(mine.lastTs)) : "—", mine.lastTs ? hhmm(Date.parse(mine.lastTs)) : "")}
    </div>` : `<div class="g-stats">
      ${stat("Slain", num(r.slain), r.lg ? "game total" : "logged")}
      ${stat("Captured", num(r.captured), r.lg ? "game total" : "logged")}
      ${stat("Largest", sizeMax ? `${sizeMax.toFixed(0)}<small>%</small>` : "—", cm(sizeMax, r) || (r.lg ? "" : "needs script 0.3"))}
      ${stat("Smallest", sizeMin ? `${sizeMin.toFixed(0)}<small>%</small>` : "—", cm(sizeMin, r) || "")}
      ${stat("Fastest clear", mine.best ? clock(mine.best) : "—", mine.best ? "single-target quest" : "")}
      ${stat("Last hunted", last ? ddmm(last.t) : "—", last ? `${hhmm(last.t)} · ${last.how === "capture" ? "captured" : "slain"}` : first ? "" : "nothing logged yet")}
    </div>`,
    gTabs: `<div class="g-tabs">${tabs.map(([k, l]) => `<button data-gtab="${k}" class="${k === tabSel ? "on" : ""}">${l}</button>`).join("")}<span class="hint">← → tabs · ↑ ↓ monsters</span></div>`,
    gBody: (r.seen ? "" : `<div class="g-unknown">Not encountered yet. The game keeps this entry hidden until you meet the monster; shown here from the database.</div>`) + body,
  };
  for (const [id, html] of Object.entries(parts)) if (G.part[id] !== html) { $(id).innerHTML = html; G.part[id] = html; }
}

// large image popup (shadow only while the monster is not hunted)
function openZoom() {
  const r = guideRows().find((x) => x.name === G.sel);
  if (!r) return;
  const a = artOf(r), pic = a.render || a.icon;
  if (!pic) return;
  const shadow = r.hunted <= 0;
  const box = document.createElement("div");
  box.className = "g-lightbox";
  box.innerHTML = `<figure class="frame"><img src="${pic}" class="${shadow ? "shadow" : ""}${!a.render && a.opaque ? " op" : ""}" alt="${esc(r.name)}">
    <figcaption><b>${esc(r.name)}</b>${shadow ? " · not hunted yet: shadow only" : a.render ? " · official art" : " · game icon"}<span>Esc or click to close</span></figcaption></figure>`;
  box.addEventListener("click", () => box.remove());
  document.body.appendChild(box);
}
document.addEventListener("keydown", (ev) => { if (ev["key"] === "Escape") document.querySelector(".g-lightbox")?.remove(); });
const stat = (k, v, s) => `<div class="g-stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${esc(s || "")}</div></div>`;

function tabBehavior(r, g) {
  if (!r.g) return `<p class="g-note">This monster is not in the stored database yet (newer than the data). Update it in Game setup.</p>`;
  return `
    <div class="g-sec"><h3 class="g-h">Ecology</h3><p class="g-flavor">${esc(g.description)}</p></div>
    <div class="g-cols">
      <div class="g-sec"><h3 class="g-h">Notable features</h3><p class="g-text">${esc(g.features)}</p></div>
      ${g.tips ? `<div class="g-sec"><h3 class="g-h">Hunting tips</h3><p class="g-text">${esc(g.tips)}</p></div>` : ""}
    </div>
    <div class="g-cols">
      <div class="g-sec"><h3 class="g-h">Known habitats</h3><div class="g-chips">${(g.locations || []).map((l) => `<span class="g-chip">${esc(l)}</span>`).join("") || `<span class="g-note">—</span>`}</div></div>
      <div class="g-sec"><h3 class="g-h">Base health <span class="muted">low rank, before multipliers</span></h3><div class="got" style="font-size:22px">${g.health ? num(g.health) : "—"}</div></div>
      ${(g.ailments || []).length ? `<div class="g-sec"><h3 class="g-h">Inflicts</h3><div class="g-chips">${g.ailments.map((a) => `<span class="g-chip">${esc(a)}</span>`).join("")}</div></div>` : ""}
    </div>`;
}

// element stars from the best element hitzone over all parts; listed resistances = ✕
const elemStars = (v) => (v >= 0.25 ? 3 : v >= 0.2 ? 2 : v >= 0.1 ? 1 : 0);
const physStars = (v) => (v >= 0.6 ? 3 : v >= 0.4 ? 2 : v >= 0.2 ? 1 : 0);
function tabStrategy(r, g) {
  if (!r.g) return `<p class="g-note">No database entry for this monster yet.</p>`;
  const resist = new Set(g.resist.filter((x) => x.kind === "element").map((x) => x.what));
  const weakEl = new Set(g.weak.filter((x) => x.kind === "element").map((x) => x.what));
  const elems = Object.keys(ELEM).map((k) => {
    const best = Math.max(0, ...g.parts.map((p) => p[k] || 0));
    let n = resist.has(k) ? 0 : elemStars(best);
    if (weakEl.has(k)) n = Math.max(n, 2);
    return `<div class="g-el${weakEl.has(k) ? " main" : ""}">${elemIcon(k, "")}<span class="nm">${ELEM[k].label}</span>${stars(n)}</div>`;
  }).join("");
  const status = g.weak.filter((x) => x.kind === "status");
  const effects = [...g.weak.filter((x) => x.kind === "effect").map((x) => ({ ...x, ok: true })), ...g.resist.filter((x) => x.kind === "effect").map((x) => ({ ...x, ok: false }))];
  const breakable = new Set(g.rewards.flatMap((rw) => rw.conds.filter((c) => c.kind === "broken-part" && c.part).map((c) => c.part)));
  const severable = g.rewards.some((rw) => rw.conds.some((c) => c.kind.includes("severed")));
  const parts = g.parts.filter((p) => p.name !== "hide").sort((a, b) => (b.slash || 0) - (a.slash || 0));
  return `
    <div class="g-sec"><h3 class="g-h">Elements <span class="muted">stars from the best element hitzone; highlighted = listed weakness</span></h3><div class="g-elems">${elems}</div></div>
    <div class="g-cols">
      <div class="g-sec"><h3 class="g-h">Status ailments</h3><div class="g-chips">${status.map((s) => `<span class="g-chip">${statusImg(s.what)}${esc(STATUS[s.what] || partName(s.what))} ${stars(s.level)}</span>`).join("") || `<span class="g-note">—</span>`}</div></div>
      <div class="g-sec"><h3 class="g-h">Items &amp; effects</h3><div class="g-chips">${effects.map((e) => `<span class="g-chip${e.ok ? "" : " bad"}">${e.ok ? "✓" : "✕"} ${esc(STATUS[e.what] || partName(e.what))}${e.cond ? ` <span class="g-note">${esc(e.cond)}</span>` : ""}</span>`).join("") || `<span class="g-note">—</span>`}</div></div>
    </div>
    <div class="g-sec"><h3 class="g-h">Weak points <span class="muted">physical stars: ★★★ ≥ 60, ★★ ≥ 40, ★ ≥ 20 hitzone${severable ? " · tail can be severed" : ""}</span></h3>
      <table class="g-table"><thead><tr><th>Part</th><th>Sever</th><th>Blunt</th><th>Ranged</th>${Object.keys(ELEM).map((k) => `<th title="${ELEM[k].label}" class="n"><span class="ico" style="width:18px;height:18px;display:inline-block;vertical-align:-4px">${elemIcon(k, "s")}</span></th>`).join("")}<th></th></tr></thead>
      <tbody>${parts.map((p) => `<tr><td>${esc(partName(p.name))}</td><td>${stars(physStars(p.slash))}</td><td>${stars(physStars(p.blunt))}</td><td>${stars(physStars(p.pierce))}</td>
        ${Object.keys(ELEM).map((k) => `<td class="n" style="color:${(p[k] || 0) >= 0.2 ? "var(--ember-hi)" : "var(--muted)"}">${Math.round((p[k] || 0) * 100)}</td>`).join("")}
        <td class="g-note">${breakable.has(p.name) ? "breakable" : ""}</td></tr>`).join("")}</tbody></table>
    </div>`;
}

function lootOfMonster(mine) { return mine?.loot || {}; }
// same source (kind + part) once, with every chance it has (quests can have several reward slots)
function condGroups(conds) {
  const m = new Map();
  for (const c of conds) { const k = c.kind + "|" + (c.part || ""); if (!m.has(k)) m.set(k, { kind: c.kind, part: c.part, list: [] }); m.get(k).list.push(c); }
  const out = [...m.values()];
  for (const g of out) g.list.sort((a, b) => b.chance - a.chance);
  return out.sort((a, b) => b.list[0].chance - a.list[0].chance);
}
function tabMaterials(r, g, mine) {
  if (!r.g) return `<p class="g-note">No database entry for this monster yet.</p>`;
  const got = lootOfMonster(mine);
  const rows = g.rewards.map((rw) => ({ ...rw, conds: rw.conds.filter((c) => c.rank === G.rank) })).filter((rw) => rw.conds.length)
    .sort((a, b) => (b.rarity || 0) - (a.rarity || 0) || a.item.localeCompare(b.item));
  return `
    <div class="g-sec"><h3 class="g-h">Obtainable materials <span class="muted">chance per carve, reward or break · your count = items credited to this monster</span>
      <span class="seg" id="gRank" style="margin-left:auto"><button data-rank="low" class="${G.rank === "low" ? "on" : ""}">Low rank</button><button data-rank="high" class="${G.rank === "high" ? "on" : ""}">High rank</button></span></h3>
      <table class="g-table"><thead><tr><th>Material</th><th>Sources</th><th class="n">You got</th></tr></thead><tbody>
      ${rows.map((rw) => { const n = got[rw.item]?.n || 0; return `<tr class="${n ? "" : "dim"}"><td><div class="g-item">${itemIcon(rw.icon, rw.color, rw.iconId)}<span title="${esc(rw.desc || "")}">${esc(rw.item)}</span>${rw.rarity ? `<span class="rar">R${rw.rarity}</span>` : ""}</div></td>
        <td>${condGroups(rw.conds).map((c) => `<span class="src">${esc(COND[c.kind] || c.kind)}${c.part ? ` · ${esc(partName(c.part))}` : ""} ${c.list.map((x) => `<b>${x.chance}%</b>${x.qty > 1 ? `×${x.qty}` : ""}`).join(" · ")}</span>`).join("")}</td>
        <td class="n">${n ? `<span class="got">${num(n)}</span>` : "—"}</td></tr>`; }).join("") || `<tr><td colspan="3" class="g-note">No ${G.rank} rank materials listed.</td></tr>`}
      </tbody></table></div>`;
}

function tabLog(r, g, mine, kills) {
  const c = r.crowns;
  const lim = (k) => `${Math.round(c.lim[k])}%`;
  // kills per week, last 16 weeks
  const weeks = 16, now = Date.now(), wk = 7 * 864e5;
  const per = Array(weeks).fill(0);
  for (const k of kills) { const i = weeks - 1 - Math.floor((now - k.t) / wk); if (i >= 0) per[i]++; }
  const mx = Math.max(1, ...per);
  const hunts = kills.length;
  return `
    <div class="g-cols">
      <div class="g-sec"><h3 class="g-h">Crowns <span class="muted">mini ≤ ${lim("mini")} · silver ≥ ${lim("silver")} · gold ≥ ${lim("gold")} of base size${r.g?.size ? ` (${(r.g.size.base).toFixed(0)} cm)` : ""}</span></h3>
        <div class="g-crowns">${["mini", "silver", "gold"].map((k) => `<span class="c${c[k] ? " got" : ""}">${crownIcon(k, !c[k])} ${CROWN[k][1].split(" (")[0]}</span>`).join("")}</div>
        ${r.lg?.noCrown ? `<p class="g-note">This monster never appears in crown sizes.</p>` : ""}</div>
      <div class="g-sec"><h3 class="g-h">Logged by this dashboard</h3>
        <p class="g-text"><span class="got">${num(hunts)}</span> kill${hunts === 1 ? "" : "s"} recorded${kills.length ? `, first ${ddmm(kills[kills.length - 1].t)}/${new Date(kills[kills.length - 1].t).getFullYear()}` : ""} ·
          ${num(mine.dealt)} damage dealt · ${mine.quests || 0} quest${mine.quests === 1 ? "" : "s"} with it as target · ${num(mine.lootN || 0)} items looted
          ${r.lg && r.hunted > hunts ? `<br><span class="g-note">The game counts ${num(r.hunted - hunts)} more hunt${r.hunted - hunts === 1 ? "" : "s"} from before this dashboard (no dates for those).</span>` : ""}</p></div>
    </div>
    <div class="g-sec"><h3 class="g-h">Kills per week <span class="muted">last 16 weeks</span></h3>
      <div class="g-weeks">${per.map((n, i) => `<i class="${n ? "" : "z"}" style="height:${n ? Math.max(8, (n / mx) * 100) : 4}%" title="${ddmm(now - (weeks - 1 - i) * wk - 6 * 864e5)}–${ddmm(now - (weeks - 1 - i) * wk)}: ${n}"></i>`).join("")}</div>
      <div class="g-weeks-x"><span>${ddmm(now - (weeks - 1) * wk)}</span><span>this week</span></div></div>
    <div class="g-sec"><h3 class="g-h">Kill history</h3>
      ${kills.length ? `<table class="g-table"><thead><tr><th>When</th><th></th><th>Quest</th><th class="n">Clear</th><th>Weapon</th><th>Locale</th><th class="n">Size</th></tr></thead><tbody>
      ${kills.slice(0, 200).map((k) => { const h = S.hunts.get(k.hunt); return `<tr><td>${ddmm(k.t)} <span class="g-note">${hhmm(k.t)}</span></td><td><span class="how ${k.how}">${k.how === "capture" ? "Captured" : "Slain"}</span>${k.variant ? ` <span class="g-note">${esc(k.variant)}</span>` : ""}</td>
        <td>${esc(k.quest || "Field")}</td><td class="n">${h && h.result === "clear" && h.secs && k.quest ? clock(h.secs) : "—"}</td><td>${esc(k.weapon || "")}</td><td class="g-note">${esc(k.stage || "")}</td>
        <td class="n">${k.size ? `${Math.round(k.size)}%` : "—"} ${k.crown ? crownIcon(k.crown) : ""}</td></tr>`; }).join("")}</tbody></table>`
      : `<p class="g-note">No kills recorded by the dashboard yet.</p>`}</div>`;
}

function tabLogSmall(r, g, mine) {
  return `<div class="g-sec"><h3 class="g-h">Hunting log</h3>
    <p class="g-text"><span class="got">${num(r.hunted)}</span> killed${r.lg ? " (the game's own count)" : ""} · <span class="got">${num(mine.slain || 0)}</span> recorded by the dashboard
      ${mine.firstTs ? `, first ${ddmm(Date.parse(mine.firstTs))} ${hhmm(Date.parse(mine.firstTs))}, last ${ddmm(Date.parse(mine.lastTs))} ${hhmm(Date.parse(mine.lastTs))}` : ""}.</p>
    <p class="g-note">Small monsters count when they die within a minute of your last hit on them. The game's own count needs in-game script 0.3.1 or newer.</p></div>`;
}
function tabLoot(r, g, mine) {
  const got = Object.entries(lootOfMonster(mine)).sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0]));
  const meta = new Map((g?.rewards || []).map((rw) => [rw.item, rw]));
  const listed = (g?.rewards || []).length;
  const have = (g?.rewards || []).filter((rw) => mine.loot?.[rw.item]).length;
  const total = got.reduce((a, x) => a + x[1].n, 0), mx = Math.max(1, ...got.map((x) => x[1].n));
  return `
    <div class="g-sec"><h3 class="g-h">Materials collected <span class="muted">items credited to ${esc(r.name)}: its name in the item, rewards of a quest with only this monster, or picked up within 90 s after you killed it</span></h3>
      <p class="g-text"><span class="got">${num(total)}</span> items in ${got.length} kinds${listed ? ` · ${have} of ${listed} known materials obtained` : ""}</p></div>
    ${got.length ? `<table class="g-table"><thead><tr><th>Item</th><th class="n">Total</th><th></th><th class="n">Carved / broken</th><th class="n">Rewards</th></tr></thead><tbody>
      ${got.map(([name, o]) => { const m = meta.get(name); return `<tr><td><div class="g-item">${itemIcon(m?.icon, m?.color, m?.iconId)}<span>${esc(name)}</span>${m?.rarity ? `<span class="rar">R${m.rarity}</span>` : ""}</div></td>
        <td class="n"><span class="got">${num(o.n)}</span></td><td style="width:30%"><div class="g-bar"><i style="width:${(o.n / mx) * 100}%"></i></div></td>
        <td class="n">${num(o.field + o.town)}</td><td class="n">${num(o.reward)}</td></tr>`; }).join("")}</tbody></table>`
      : `<p class="g-note">Nothing credited to this monster yet. Loot is recorded from in-game script 0.2.0 on.</p>`}`;
}

// ---------------------------------------------------------------- pages + input
const PAGES = ["overview", "guide", "life", "smithy", "heat"];
function showPage(page, push = true) {
  const guide = page === "guide";
  $("pageOverview").hidden = page !== "overview";
  $("pageGuide").hidden = !guide;
  $("pageSmithy").hidden = page !== "smithy";
  $("pageLife").hidden = page !== "life";
  $("pageHeat").hidden = page !== "heat";
  document.querySelectorAll(".topnav .tab").forEach((b) => b.classList.toggle("on", b.dataset.page === page));
  if (push) history.replaceState(null, "", guide ? `#guide${G.sel ? "/" + encodeURIComponent(G.sel) : ""}` : page === "overview" ? "#" : "#" + page);
  if (page === "life") { lifeFetch(true); renderLife(); return; }
  if (page === "heat") { heatFetch(true); renderHeat(); return; }
  if (page === "smithy") { if (typeof smithyFetch === "function") { smithyFetch(true); renderSmithy(); } return; }
  if (guide) { G.lastList = ""; G.part = {}; guideFetch(!G.data); renderGuide(); }
  else { S.forceCharts = true; for (const c of Object.values(S.charts)) c.resize(); renderAll(); }
}
function selectMonster(name) {
  G.sel = name; G.part = {};
  history.replaceState(null, "", `#guide/${encodeURIComponent(name)}`);
  renderGuide();
}
document.querySelector(".topnav .tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-page]"); if (b) showPage(b.dataset.page); });
$("gList").addEventListener("click", (e) => { const b = e.target.closest("[data-mon]"); if (b) selectMonster(b.dataset.mon); });
$("gDetail").addEventListener("click", (e) => {
  if (e.target.closest("[data-zoom]")) { openZoom(); return; }
  const t = e.target.closest("[data-gtab]");
  if (t) { G.tab = t.dataset.gtab; localStorage.setItem("mhw.gTab", G.tab); G.part = {}; renderGuide(); return; }
  const rk = e.target.closest("[data-rank]");
  if (rk) { G.rank = rk.dataset.rank; localStorage.setItem("mhw.gRank", G.rank); G.part = {}; renderGuide(); }
});
$("gKind").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b && b.dataset.k !== G.kind) { G.kind = b.dataset.k; localStorage.setItem("mhw.gKind", G.kind); G.sel = null; G.lastList = ""; G.part = {}; renderGuide(); } });
$("gFilter").addEventListener("click", (e) => { const b = e.target.closest("[data-f]"); if (b) { G.filter = b.dataset.f; renderGuide(); } });
$("gSearch").addEventListener("input", (e) => { G.q = e.target.value; renderGuide(); });
$("monList").addEventListener("click", (e) => { const a = e.target.closest("[data-mon]"); if (a) { e.preventDefault(); G.sel = a.dataset.mon; showPage("guide"); } });
document.addEventListener("keydown", (e) => {
  if (e.target.matches?.("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey || S.modal || $("setupDlg").open) return;
  const k = e.key.toLowerCase();
  if (k === "q" || k === "e") {
    const cur = PAGES.findIndex((p) => !$("page" + p[0].toUpperCase() + p.slice(1)).hidden);
    showPage(PAGES[(cur + (k === "e" ? 1 : PAGES.length - 1)) % PAGES.length]); return;
  }
  if ($("pageGuide").hidden) return;
  if (k === "arrowleft" || k === "arrowright") {
    const order = ["behavior", "strategy", "gear", "materials", "log", "loot"];
    G.tab = order[(order.indexOf(G.tab) + (k === "arrowright" ? 1 : order.length - 1)) % order.length];
    localStorage.setItem("mhw.gTab", G.tab); G.part = {}; renderGuide(); e.preventDefault();
  } else if (k === "arrowdown" || k === "arrowup") {
    const tiles = [...document.querySelectorAll("#gList [data-mon]")];
    const i = tiles.findIndex((t) => t.dataset.mon === G.sel);
    const n = tiles[Math.max(0, Math.min(tiles.length - 1, i + (k === "arrowdown" ? 1 : -1)))];
    if (n) { selectMonster(n.dataset.mon); n.scrollIntoView({ block: "nearest" }); }
    e.preventDefault();
  }
});
function guideTick() {
  if ($("pageGuide").hidden) return;
  const ts = S.state?.huntlogTs;   // the server has a newer hunt log from the game: get it now
  guideFetch(!!(ts && G.data && ts !== G.huntlog?.ts && Date.now() - G.lastFetch > 3000));
  renderGuide();
}
function openFromHash() {   // called when all page scripts are loaded
  const p = location.hash.slice(1).split("/")[0];
  if (p !== "overview" && PAGES.includes(p)) showPage(p, false);
}
if (!location.hash.startsWith("#guide")) guideFetch(true).then(() => { S.dirty = true; renderAll(); });   // icons for the overview's monster list

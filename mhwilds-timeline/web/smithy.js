// Smithy page: suggests the next weapon and armour upgrades and what to farm for them.
// Inputs: /api/smithy (weapons + armour with materials from wilds.mhdb.io, the gear record the in-game script
// writes: worn gear, item box + pouch, owned gear, zenny), the field guide data (drop tables, monster art) and the
// dashboard's own records. Without a gear record the page estimates from the loot the dashboard has logged.

const SM = { data: null, kind: localStorage.getItem("mhw.smKind") || "", lastFetch: 0, readyOnly: false,
  pins: new Set(JSON.parse(localStorage.getItem("mhw.smPins") || "[]")), lastHtml: "" };
const WEAPON_KINDS = [["great-sword", "Great Sword"], ["long-sword", "Long Sword"], ["sword-shield", "Sword & Shield"], ["dual-blades", "Dual Blades"],
  ["hammer", "Hammer"], ["hunting-horn", "Hunting Horn"], ["lance", "Lance"], ["gunlance", "Gunlance"], ["switch-axe", "Switch Axe"],
  ["charge-blade", "Charge Blade"], ["insect-glaive", "Insect Glaive"], ["bow", "Bow"], ["light-bowgun", "Light Bowgun"], ["heavy-bowgun", "Heavy Bowgun"]];
const TYPE_KIND = { LONG_SWORD: "great-sword", SHORT_SWORD: "sword-shield", TWIN_SWORD: "dual-blades", TACHI: "long-sword", HAMMER: "hammer",
  WHISTLE: "hunting-horn", LANCE: "lance", GUN_LANCE: "gunlance", SLASH_AXE: "switch-axe", CHARGE_AXE: "charge-blade", ROD: "insect-glaive",
  BOW: "bow", HEAVY_BOWGUN: "heavy-bowgun", LIGHT_BOWGUN: "light-bowgun" };
const SLOTS = [["head", "Head"], ["chest", "Chest"], ["arms", "Arms"], ["waist", "Waist"], ["legs", "Legs"]];
const kindOfName = (n) => (WEAPON_KINDS.find(([, l]) => l.toLowerCase() === String(n || "").toLowerCase()) || [])[0];

function smKind() {
  const g = SM.data?.gear;
  return SM.kind || TYPE_KIND[g?.weapon?.typeName] || kindOfName(S.state?.weapon) || "great-sword";
}
async function smithyFetch(force) {
  const kind = smKind();
  if (!force && Date.now() - SM.lastFetch < 30000 && SM.data?.kind === kind) return;
  SM.lastFetch = Date.now();
  try {
    const d = await (await fetch(`/api/smithy?kind=${encodeURIComponent(kind)}`, { cache: "no-store" })).json();
    d.kind = kind; SM.data = d; SM.lastHtml = "";
    if (!G.data) await guideFetch(true);
    renderSmithy();
  } catch { /* offline */ }
}

// what the hunter has: item box + pouch from the game, else the loot the dashboard logged (estimate)
function smInventory() {
  const g = SM.data?.gear;
  const have = new Map();
  if (g && (g.box || g.pouch)) {
    for (const src of [g.box || {}, g.pouch || {}]) for (const [k, v] of Object.entries(src)) have.set(k, (have.get(k) || 0) + v);
    return { have, exact: true };
  }
  for (const [k, v] of Object.entries(SM.data?.loot || S.loot || {})) have.set(k, v.n);
  return { have, exact: false };
}

// sum the materials of a list of steps; completion = share of the needed items you already have
function smCost(steps, have) {
  const need = new Map(); let zenny = 0;
  for (const st of steps) { zenny += st.z || 0; for (const m of st.mats) { const o = need.get(m.item) || { ...m, qty: 0 }; o.qty += m.qty || 0; need.set(m.item, o); } }
  let tot = 0, got = 0;
  const mats = [...need.values()].map((m) => { const h = have.get(m.item) || 0; tot += m.qty; got += Math.min(h, m.qty); return { ...m, have: h, missing: Math.max(0, m.qty - h) }; });
  return { mats, zenny, completion: tot ? got / tot : 1 };
}

// walk back the upgrade tree to something you own (or a forgeable start), at most max steps; null = no way found
function smPath(w, byName, owned, max) {
  const steps = [];
  for (let i = 0, x = w; i < max && x; i++) {
    if (x.previous && owned.has(x.previous)) { steps.unshift({ mats: x.upgrade, z: x.upgradeZ, label: `upgrade ${x.previous} → ${x.name}` }); return { steps, from: x.previous }; }
    if (x.craftable && x.craft.length) { steps.unshift({ mats: x.craft, z: x.craftZ, label: `forge ${x.name}` }); return { steps, from: null }; }
    if (!x.previous) return null;
    steps.unshift({ mats: x.upgrade, z: x.upgradeZ, label: `upgrade ${x.previous} → ${x.name}` });
    x = byName.get(x.previous);
  }
  return null;
}
// names of every weapon an owned one was upgraded from: you already have the better version
function outgrown(byName, owned) {
  const out = new Set();
  for (const n of owned) for (let x = byName.get(byName.get(n)?.previous); x && !out.has(x.name); x = byName.get(x.previous)) out.add(x.name);
  return out;
}
// an owned weapon of the same type that is at least as good in everything
function beaten(w, mine) {
  const val = (x, e) => x.element.find((q) => q.element === e.element)?.value || 0;
  return mine.some((o) => o.kind === w.kind && o.attack >= w.attack && (o.affinity || 0) >= (w.affinity || 0) && w.element.every((e) => val(o, e) >= (e.value || 0)));
}
function togglePin(n) { SM.pins.has(n) ? SM.pins.delete(n) : SM.pins.add(n); localStorage.setItem("mhw.smPins", JSON.stringify([...SM.pins])); SM.lastHtml = ""; }
// a pinned weapon or armour piece that is not among the suggestions (pinned in the field guide's Equipment tab)
function pinTarget(name, inv) {
  const byName = new Map(SM.data.weapons.map((w) => [w.name, w])), g = SM.data.gear;
  const w = byName.get(name), a = SM.data.armor.find((x) => x.name === name);
  const own = new Set([...(g?.ownedWeapons || []), g?.weapon?.name].filter(Boolean));
  if (w && outgrown(byName, own).has(name)) return null;
  const steps = w ? smPath(w, byName, own, 14)?.steps : a ? [{ mats: a.craft, z: a.craftZ }] : null;
  return steps && !(g?.ownedWeapons || []).includes(name) && !(g?.ownedArmor || []).includes(name) ? { name, mats: smCost(steps, inv.have).mats } : null;
}

function weaponSuggestions(inv) {
  const ws = SM.data?.weapons || [];
  const byName = new Map(ws.map((w) => [w.name, w]));
  const g = SM.data?.gear;
  const owned = new Set(g?.ownedWeapons || []);
  const cur = byName.get(g?.weapon?.name) || null;
  if (cur) owned.add(cur.name);
  const maxR = Math.max(cur?.rarity || 1, ...[...owned].map((n) => byName.get(n)?.rarity || 0));
  const out = [], old = outgrown(byName, owned), mine = [...owned].map((n) => byName.get(n)).filter(Boolean);
  for (const w of ws) {
    if (owned.has(w.name) || old.has(w.name) || w.rarity > maxR + 2 || beaten(w, mine)) continue;
    const path = smPath(w, byName, owned, 4);
    if (!path) continue;
    const { steps, from } = path;
    const cost = smCost(steps, inv.have);
    const elem = w.element[0];
    out.push({ w, steps, from, ...cost, ...access(cost.mats), gain: cur ? w.attack - cur.attack : 0, elem,
      ready: cost.completion >= 1 && (g?.money == null || cost.zenny <= g.money) });
  }
  const score = (s) => (s.ready ? 3 : 0) + s.completion * 1.2 + s.access * 1.6 + Math.max(-1, Math.min(1.5, s.gain / 150)) - (s.steps.length - 1) * 0.25 - s.needs.length * 0.6;
  return { list: out.sort((a, b) => score(b) - score(a)), cur, owned };
}

// your own piece with its armor sphere upgrades: a new piece is level 1, every level after that adds 2 defense
function upgraded(a, gear) {
  const lv = gear?.armor?.find((p) => p.name === a.name)?.level || gear?.armorLevels?.[a.name];
  return lv ? { ...a, level: lv, base: a.defense, defense: a.defense + 2 * (lv - 1) } : a;
}
function armorSuggestions(inv) {
  const ar = SM.data?.armor || [];
  const g = SM.data?.gear;
  const byName = new Map(ar.map((a) => [a.name, a]));
  const owned = new Set(g?.ownedArmor || []);
  const worn = {};
  for (const p of g?.armor || []) { const a = byName.get(p.name); if (a) { worn[a.kind] = upgraded(a, g); owned.add(a.name); } }
  const ownedPieces = [...owned].map((n) => byName.get(n)).filter(Boolean);
  const high = ownedPieces.some((a) => a.rank === "high") || (S.state?.hr || 0) >= 10;
  const maxR = Math.max(1, ...ownedPieces.map((a) => a.rarity || 0));
  const per = {};
  for (const [slot] of SLOTS) {
    const cur = worn[slot], best = Math.max(0, ...ownedPieces.filter((a) => a.kind === slot).map((a) => a.defense || 0));   // worn or in the box; new pieces can be upgraded too, so level 1 against level 1
    per[slot] = { cur, list: ar.filter((a) => a.kind === slot && !owned.has(a.name) && (high || a.rank === "low") && a.rarity <= maxR + 2 && a.craft.length
        && a.defense > best)
      .map((a) => { const c = smCost([{ mats: a.craft, z: a.craftZ }], inv.have); return { a, ...c, ...access(c.mats), gain: a.defense - (cur?.defense || 0), same: cur?.level > 1 ? a.defense - cur.base : null, ready: c.completion >= 1 && (g?.money == null || c.zenny <= g.money) }; })
      .sort((x, y) => (y.ready - x.ready) || (y.completion + y.access * 1.3) - (x.completion + x.access * 1.3) || (y.gain - x.gain)).slice(0, 3) };
  }
  return per;
}

// where an item drops: monsters from the field guide data with an expected count per hunt
const YIELD_MULT = { carve: 3, "carve-severed": 1, "carve-rotten": 2, "carve-rotten-severed": 1, "carve-crystallized": 2, "target-reward": 1.3,
  "broken-part": 1, "broken-fragment": 1, "wound-destroyed": 1.5, "tempered-wound-destroyed": 1 };
function itemSources(item) {
  const out = [];
  for (const m of G.data || []) {
    const rw = m.rewards.find((r) => r.item === item);
    if (!rw) continue;
    for (const rank of ["low", "high"]) {
      let e = 0;
      for (const c of rw.conds) if (c.rank === rank) e += (c.chance || 0) / 100 * (c.qty || 1) * (m.small ? Math.min(1, YIELD_MULT[c.kind] || 1) : YIELD_MULT[c.kind] || 1);
      if (e > 0) out.push({ monster: m.name, small: m.small, rank, perHunt: e });
    }
  }
  return out.sort((a, b) => b.perHunt - a.perHunt);
}

function farmPlan(targets) {
  const missing = new Map();
  for (const t of targets) for (const m of t.mats) if (m.missing > 0) { const o = missing.get(m.item) || { ...m, missing: 0, for: new Set() }; o.missing += m.missing; o.for.add(t.name); missing.set(m.item, o); }
  const rows = guideRows ? guideRows() : [];
  const hunted = new Map(rows.map((r) => [r.name, r.hunted]));
  const mons = new Map(), gather = [];
  for (const it of missing.values()) {
    const best = bestSource(it);
    if (best.gather) { const alt = GATHER_ICONS.has(it.icon) ? itemSources(it.item).slice(0, 2) : []; gather.push({ ...it, alt }); continue; }
    const g = mons.get(best.monster) || { name: best.monster, small: best.small, items: [], hunts: 0, hunted: hunted.get(best.monster) || 0 };
    const hunts = Math.ceil(it.missing / best.perHunt);
    g.items.push({ ...it, perHunt: best.perHunt, hunts, rank: best.rank, alt: best.alt || [] });
    g.hunts = Math.max(g.hunts, hunts);
    mons.set(best.monster, g);
  }
  return { mons: [...mons.values()].sort((a, b) => (b.hunted > 0) - (a.hunted > 0) || b.items.length - a.items.length || a.hunts - b.hunts), gather };
}

// gatherable kinds (mining, bugs, plants, trading): not sent to a monster
const GATHER_ICONS = new Set(["ore", "bug", "crystal", "honey", "plant", "coin", "question", "unknown", "mystery-material"]);
function smRows() {
  if (!SM.rows || SM.rowsAt !== SM.lastHtmlStamp) { SM.rows = new Map((typeof guideRows === "function" ? guideRows() : []).map((r) => [r.name, r])); SM.rowsAt = SM.lastHtmlStamp; }
  return SM.rows;
}
// best source of a missing material: { gather } or { monster, perHunt, rank, small, hunted, seen }
function bestSource(m) {
  if (GATHER_ICONS.has(m.icon)) return { gather: true };
  const src = itemSources(m.item);
  if (!src.length) return { gather: true };
  const rows = smRows();
  const withState = src.map((x) => ({ ...x, hunted: rows.get(x.monster)?.hunted || 0, seen: !!rows.get(x.monster)?.seen }));
  // prefer a monster you already hunt, then the best yield (large before small)
  withState.sort((a, b) => (b.hunted > 0) - (a.hunted > 0) || (b.small ? 0 : 1) - (a.small ? 0 : 1) || b.perHunt - a.perHunt);
  return { ...withState[0], alt: withState.slice(1, 3) };
}
// share of the missing amount you can get now (gather, or a monster you have hunted / met) + monsters still locked
function access(mats) {
  let miss = 0, ok = 0; const needs = new Set();
  for (const m of mats) {
    if (!m.missing) continue;
    miss += m.missing;
    const b = bestSource(m);
    if (b.gather || b.hunted > 0) ok += m.missing;
    else if (b.seen) { ok += m.missing * 0.6; needs.add(b.monster); }
    else needs.add(b.monster);
  }
  return { access: miss ? ok / miss : 1, needs: [...needs] };
}

// ---------------------------------------------------------------- render
const matChip = (m) => `<span class="sm-mat${m.missing ? " miss" : " ok"}" title="${esc(m.item)}: you have ${m.have}, need ${m.qty}">${itemIcon(null, m.color, m.iconId)}<span>${esc(m.item)}</span><b>${Math.min(m.have, m.qty)}/${m.qty}</b></span>`;
const pct = (v) => `<span class="sm-pct" style="--p:${Math.round(v * 100)}%"><i></i><b>${Math.round(v * 100)}%</b></span>`;
const elemTxt = (e) => (e ? `<span class="sm-el">${G.assets.status?.[e.element] ? `<img class="gi s" src="${G.assets.status[e.element]}" alt="">` : ""}${esc(partName(e.element))} ${e.value}</span>` : "");
const slotsTxt = (s) => (s.length ? `<span class="sm-slots">${s.map((n) => `<i class="s${n}">${n}</i>`).join("")}</span>` : "");
const rar = (r) => `<span class="rar r${r}">R${r}</span>`;
const pinBtn = (name) => `<button class="sm-pin${SM.pins.has(name) ? " on" : ""}" data-pin="${esc(name)}" title="Add to / remove from the farm list">${SM.pins.has(name) ? "★ Target" : "☆ Target"}</button>`;

function renderSmithy() {
  if ($("pageSmithy").hidden) return;
  if (!SM.data || SM.data.kind !== smKind()) { smithyFetch(true); if (!SM.data) { $("smMain").innerHTML = `<div class="g-empty">Loading the smithy…</div>`; return; } }
  SM.lastHtmlStamp = (SM.lastHtmlStamp || 0) + 1;
  const inv = smInventory();
  const g = SM.data.gear;
  const W = weaponSuggestions(inv);
  const A = armorSuggestions(inv);
  let wl = W.list;
  if (SM.readyOnly) wl = wl.filter((s) => s.ready);
  const top = wl.slice(0, 9);
  // farm list: pinned targets, else the best weapon + best piece per slot
  const allTargets = [...W.list.map((s) => ({ name: s.w.name, mats: s.mats })), ...SLOTS.flatMap(([k]) => A[k].list.map((s) => ({ name: s.a.name, mats: s.mats })))];
  let targets = allTargets.filter((t) => SM.pins.has(t.name));
  for (const n of SM.pins) if (!targets.some((t) => t.name === n)) { const t = pinTarget(n, inv); if (t) targets.push(t); }
  const auto = !targets.length;
  if (auto) {
    const pick = (l) => l.find((s) => !s.ready && !s.needs.length) || l.find((s) => !s.ready);
    const armorPicks = SLOTS.map(([k]) => pick(A[k].list)).filter(Boolean).sort((a, b) => b.access - a.access).slice(0, 2);
    targets = [pick(W.list), ...armorPicks].filter(Boolean).map((s) => ({ name: (s.w || s.a).name, mats: s.mats }));
  }
  const plan = farmPlan(targets);
  const kindLabel = (WEAPON_KINDS.find(([k]) => k === smKind()) || [])[1];
  const cur = W.cur;
  const html = `
    <section class="frame sm-panel">
      <div class="sm-head"><h2 class="g-title">Loadout</h2>
        <span class="g-note">${g ? `read from the game ${ddmm(Date.parse(g.ts))} ${hhmm(Date.parse(g.ts))}` : "no gear data from the game yet (needs in-game script 0.4.0): owned gear unknown, materials estimated from the items the dashboard logged"}${g?.money != null ? ` · ${num(g.money)} z` : ""}</span>
        <label class="sm-kind">Weapon type <select id="smKind">${WEAPON_KINDS.map(([k, l]) => `<option value="${k}"${k === smKind() ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
      <div class="sm-loadout">
        <div class="sm-wcur">${cur ? `<div class="k">Weapon</div><div class="nm">${esc(cur.name)} ${rar(cur.rarity)}</div>
          <div class="st"><b>${cur.attack}</b> attack ${elemTxt(cur.element[0])} ${cur.affinity ? `· ${cur.affinity}% aff.` : ""} ${slotsTxt(cur.slots)}</div>`
          : `<div class="k">Weapon</div><div class="nm">${g?.weapon?.name ? esc(g.weapon.name) : "unknown"}</div><div class="g-note">${g?.weapon?.name ? "not in the weapon data" : "start the game with script 0.4.0"}</div>`}</div>
        ${SLOTS.map(([k, l]) => { const a = A[k].cur; return `<div class="sm-acur"><div class="k">${l}</div><div class="nm">${a ? esc(a.name) : "—"}</div><div class="st">${a ? `<b>${a.defense}</b> def${a.level ? ` <span title="${a.base} at level 1, +2 per level">(Lv ${a.level})</span>` : ""} · ${esc(a.skills.join(", ") || "no skills")}` : ""}</div></div>`; }).join("")}
      </div>
    </section>

    <section class="frame sm-panel">
      <div class="sm-head"><h2 class="g-title">Next ${esc(kindLabel)}</h2>
        <span class="g-note">upgrades from what you own or forgeable now; ${inv.exact ? "your item box + pouch" : "estimated materials"} · ★ Target puts it on the farm list</span>
        <label class="sm-kind"><input type="checkbox" id="smReady"${SM.readyOnly ? " checked" : ""}> ready to craft only</label></div>
      <div class="sm-grid">${top.map((s) => `
        <article class="sm-card${s.ready ? " ready" : ""}">
          <div class="sm-ct"><span class="nm">${esc(s.w.name)}</span>${rar(s.w.rarity)}${s.ready ? `<span class="sm-ready">Ready</span>` : ""}</div>
          <div class="sm-st"><span class="atk">${s.w.attack}</span>${cur ? `<span class="${s.gain > 0 ? "up" : s.gain < 0 ? "down" : ""}">${s.gain > 0 ? "+" : ""}${s.gain}</span>` : ""} ${elemTxt(s.elem)} ${s.w.affinity ? `<span>${s.w.affinity}%</span>` : ""} ${slotsTxt(s.w.slots)}</div>
          <div class="sm-path">${s.steps.map((x) => esc(x.label)).join(" · ")}</div>
          ${s.needs.length ? `<div class="sm-needs">needs ${esc(s.needs.join(", "))} (not hunted yet)</div>` : ""}
          <div class="sm-mats">${s.mats.map(matChip).join("")}</div>
          <div class="sm-foot">${pct(s.completion)}<span class="g-note">${num(s.zenny)} z</span>${pinBtn(s.w.name)}</div>
        </article>`).join("") || `<div class="g-note">Nothing found for this weapon type${SM.readyOnly ? " that is ready to craft" : ""}.</div>`}</div>
    </section>

    <section class="frame sm-panel">
      <div class="sm-head"><h2 class="g-title">Armor upgrades</h2><span class="g-note">more defense than what you own at the same upgrade level, closest to craftable first (low rank only until you have high rank gear or HR 10)</span></div>
      <table class="g-table sm-armor"><thead><tr><th>Slot</th><th>Piece</th><th class="n">Def</th><th>Skills</th><th>Materials</th><th></th><th></th></tr></thead><tbody>
      ${SLOTS.map(([k, l]) => A[k].list.map((s, i) => `<tr class="${s.ready ? "ready" : ""}"><td>${i ? "" : l}</td><td><b>${esc(s.a.name)}</b> ${rar(s.a.rarity)}${s.ready ? ` <span class="sm-ready">Ready</span>` : ""}</td>
        <td class="n">${s.a.defense} <span class="${s.gain < 0 ? "down" : "up"}" title="New piece at level 1 against what you wear now">${signed(s.gain)}</span>${s.same != null ? `<div class="g-note" title="With the same upgrades as the piece you wear">+${s.same} at Lv ${A[k].cur.level}</div>` : ""}</td><td class="g-note">${esc(s.a.skills.join(", "))}${s.needs.length ? `<div class="sm-needs">needs ${esc(s.needs.join(", "))}</div>` : ""}</td><td><div class="sm-mats">${s.mats.map(matChip).join("")}</div></td><td>${pct(s.completion)}</td><td>${pinBtn(s.a.name)}</td></tr>`).join("")
        || `<tr><td>${l}</td><td colspan="6" class="g-note">no better piece found</td></tr>`).join("")}
      </tbody></table>
    </section>`;
  const farm = `
    <div class="sm-head"><h2 class="g-title">Farm list</h2></div>
    <p class="g-note">${auto ? "Auto: the best weapon and armor upgrades not ready yet. Pin suggestions with ★ Target to plan your own." : `${targets.length} pinned target${targets.length === 1 ? "" : "s"}: ${esc(targets.map((t) => t.name).join(", "))}`}</p>
    ${plan.mons.map((m) => `<div class="sm-mon">
      <div class="sm-mh">${monIcon(m.name, "other", false, false)}<div><a href="#guide/${encodeURIComponent(m.name)}" data-mon="${esc(m.name)}" class="nm">${esc(m.name)}</a>
        <div class="g-note">${m.small ? "small monster" : m.hunted ? `hunted ${m.hunted}×` : "not hunted yet"} · about <b class="got">${m.hunts}</b> hunt${m.hunts === 1 ? "" : "s"}</div></div></div>
      ${m.items.map((it) => `<div class="sm-need">${itemIcon(null, it.color, it.iconId)}<span>${esc(it.item)}</span><b>×${it.missing}</b><span class="g-note">~${it.perHunt.toFixed(1)}/hunt (${it.rank})${it.alt.length ? ` · also ${esc(it.alt.map((a) => a.monster).join(", "))}` : ""}</span></div>`).join("")}
    </div>`).join("")}
    ${plan.gather.length ? `<div class="sm-mon"><div class="sm-mh"><div><span class="nm">Gather, mine, trade</span><div class="g-note">not dropped by monsters</div></div></div>
      ${plan.gather.map((it) => `<div class="sm-need">${itemIcon(null, it.color, it.iconId)}<span>${esc(it.item)}</span><b>×${it.missing}</b>${it.alt.length ? `<span class="g-note">also from ${esc(it.alt.map((a) => a.monster).join(", "))}</span>` : ""}</div>`).join("")}</div>` : ""}
    ${!plan.mons.length && !plan.gather.length ? `<p class="g-text">Nothing missing for these targets.</p>` : ""}`;
  const key = html + farm;
  if (key !== SM.lastHtml) { $("smMain").innerHTML = html; $("smFarm").innerHTML = farm; SM.lastHtml = key; }
}

$("pageSmithy").addEventListener("click", (e) => {
  const p = e.target.closest("[data-pin]");
  if (p) { togglePin(p.dataset.pin); renderSmithy(); return; }
  const m = e.target.closest("[data-mon]");
  if (m) { e.preventDefault(); G.sel = m.dataset.mon; showPage("guide"); }
});
$("pageSmithy").addEventListener("change", (e) => {
  if (e.target.id === "smKind") { SM.kind = e.target.value; localStorage.setItem("mhw.smKind", SM.kind); smithyFetch(true); }
  if (e.target.id === "smReady") { SM.readyOnly = e.target.checked; SM.lastHtml = ""; renderSmithy(); }
});
function smithyTick() { if (!$("pageSmithy").hidden) { smithyFetch(false); renderSmithy(); } }

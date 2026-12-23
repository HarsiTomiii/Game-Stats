// Equipment tab of the field guide: the best weapon and armour for one monster, from what you own and from everything
// that can be crafted. Estimates from hitzones, element values, sharpness, skills and the monster's own attacks.
const EQ = { rank: localStorage.getItem("mhw.eqRank") || "" };
const SHARP = [["red", .5, .25], ["orange", .75, .5], ["yellow", 1, .75], ["green", 1.05, 1], ["blue", 1.2, 1.0625], ["white", 1.32, 1.15], ["purple", 1.39, 1.25]];
// [damage type, typical motion value per hit, how strongly an attack uses the element]
const EQ_WEAPON = { "great-sword": ["slash", .95, 1.6], "long-sword": ["slash", .38, 1], "sword-shield": ["slash", .26, 1], "dual-blades": ["slash", .16, 1], hammer: ["blunt", .62, 1.3],
  "hunting-horn": ["blunt", .45, 1], lance: ["slash", .36, 1], gunlance: ["slash", .36, 1], "switch-axe": ["slash", .36, 1], "charge-blade": ["slash", .36, 1],
  "insect-glaive": ["slash", .28, 1], bow: ["pierce", .16, 1], "light-bowgun": ["pierce", .2, 1], "heavy-bowgun": ["pierce", .28, 1] };
const EQ_AMMO = { flaming: "fire", water: "water", thunder: "thunder", freeze: "ice", dragon: "dragon" };
// what an attack type does to you -> element resistance that helps, and skills with their worth per level
const EQ_THREAT = { Fireblight: ["fire", { "Fire Resistance": 3, "Blight Resistance": 3 }], Waterblight: ["water", { "Water Resistance": 3, "Blight Resistance": 3 }],
  Thunderblight: ["thunder", { "Thunder Resistance": 3, "Blight Resistance": 3 }], Iceblight: ["ice", { "Ice Resistance": 3, "Blight Resistance": 3 }],
  Frostblight: ["ice", { "Ice Resistance": 3, "Blight Resistance": 3 }], Dragonblight: ["dragon", { "Dragon Resistance": 3, "Blight Resistance": 3 }],
  "Weak Roar": [null, { Earplugs: 3 }], "Strong Roar": [null, { Earplugs: 5 }], "Minor Tremor": [null, { "Tremor Resistance": 2 }], "Major Tremor": [null, { "Tremor Resistance": 4 }],
  "Minor Wind Pressure": [null, { Windproof: 2 }], "Major Wind Pressure": [null, { Windproof: 4 }], "Dragon Wind Pressure": [null, { Windproof: 4 }],
  Poison: [null, { "Poison Resistance": 4 }], "Noxious Poison": [null, { "Poison Resistance": 6 }], Stun: [null, { "Stun Resistance": 4 }], Paralysis: [null, { "Paralysis Resistance": 6 }],
  Sleep: [null, { "Sleep Resistance": 6 }], Webbed: [null, { "Bind Resistance": 4 }], Blastblight: [null, { "Blast Resistance": 4 }], "Defense Down": [null, { "Iron Skin": 3 }],
  "Resistance Down": [null, { "Iron Skin": 3 }], Stench: [null, { "Stench Resistance": 3 }], Bleeding: [null, { "Bleeding Resistance": 4 }], Frenzy: [null, { Antivirus: 7 }] };
const EQ_SKILL = { "Weakness Exploit": 8, Agitator: 7, Burst: 7, "Maximum Might": 6, "Latent Power": 4, "Peak Performance": 5, Counterstrike: 4, "Adrenaline Rush": 4, "Divine Blessing": 4,
  "Evade Window": 2, "Recovery Up": 1.5, "Recovery Speed": 1.5, Partbreaker: 3, Flayer: 3, Constitution: 1.5, "Stamina Surge": 1.5, "Quick Sheathe": 1, Ambush: 2, "Convert Element": 3, Coalescence: 2, "Flinch Free": 1 };
const EQ_SKILL_MORE = { "dual-blades": { Constitution: 4, "Stamina Surge": 4 }, bow: { Constitution: 4, "Stamina Surge": 4 }, lance: { Constitution: 3 }, "great-sword": { "Quick Sheathe": 4 }, "long-sword": { "Quick Sheathe": 3 }, hammer: { "Stamina Surge": 3 } };
const EQ_MAX = { Agitator: 5, "Weakness Exploit": 5, Burst: 5, "Latent Power": 5, "Adrenaline Rush": 5, "Evade Window": 5, Constitution: 5, Flayer: 5 };

function sharpOf(w) {   // average multiplier over the best 60 units of sharpness
  if (!w.sharp) return [1, 1, null];
  let left = 60, r = 0, e = 0, top = null;
  for (let i = SHARP.length - 1; i >= 0 && left > 0; i--) { const n = Math.min(left, w.sharp[SHARP[i][0]] || 0); if (n) { top ??= SHARP[i][0]; r += n * SHARP[i][1]; e += n * SHARP[i][2]; left -= n; } }
  const got = 60 - left || 1;
  return [r / got, e / got, top];
}
function weaponScore(w, g) {
  const [type, mv, em] = EQ_WEAPON[w.kind] || EQ_WEAPON["great-sword"], [sr, se, top] = sharpOf(w);
  const parts = g.parts.filter((p) => !/hide|wear/.test(p.name || ""));
  const crit = 1 + 0.25 * (w.affinity || 0) / 100;
  const els = w.element.filter((x) => x.kind === "element"), sts = w.element.filter((x) => x.kind === "status");
  const hits = (parts.length ? parts : g.parts).map((p) => { const raw = (w.raw || 0) * mv * (p[type] || 0) * sr * crit, el = els.reduce((a, x) => a + (x.raw || 0) * em * (p[x.element] || 0) * se, 0); return { p, raw, el, sum: raw + el }; })
    .sort((a, b) => b.sum - a.sum).slice(0, 3);
  const mean = (f) => hits.reduce((a, h) => a + f(h), 0) / (hits.length || 1);
  const raw = mean((h) => h.raw), el = mean((h) => h.el);
  let dmg = raw + el;
  const why = [], bestEl = (k) => Math.round(Math.max(0, ...hits.map((h) => h.p[k] || 0)) * 100);
  for (const x of els) { const z = bestEl(x.element); why.push([z >= 20 ? "good" : z >= 10 ? "" : "bad", `${partName(x.element)} hitzone ${z}${z >= 20 ? ": weak to it" : z < 10 ? ": hardly any effect" : ""}`]); }
  for (const x of sts) {
    const lv = g.weak.find((q) => q.kind === "status" && q.what === x.element)?.level || 0;
    dmg *= 1 + Math.min(0.12, lv * (x.value || 0) / 8000);
    why.push([lv >= 3 ? "good" : lv ? "" : "bad", `${STATUS[x.element] || partName(x.element)} ${lv ? "★".repeat(lv) : "does not work"}`]);
  }
  const wk = g.weak.filter((x) => x.kind === "element").map((x) => x.what);
  const am = (w.ammo || []).map((a) => EQ_AMMO[a]).filter((a) => wk.includes(a));
  if (am.length) { dmg *= 1.15; why.push(["good", `${am.map(partName).join(" + ")} ammo: weak to it`]); }
  if (w.affinity) why.push([w.affinity > 0 ? "good" : "bad", `${w.affinity > 0 ? "+" : ""}${w.affinity}% affinity`]);
  if (top) why.push(["", `${top} sharpness`]);
  const through = (k) => Math.round(mean((h) => h.p[k] || 0) * 100);
  // what the estimate is made of: [class, label, damage per hit, tooltip]
  const split = [["raw", "Attack", raw, `${through(type)}% of the attack gets through on the best parts`],
    ...(els.length ? [["el", els.map((x) => partName(x.element)).join(" + "), el, els.map((x) => `${through(x.element)}% of the ${x.element} gets through on the best parts`).join(", ")]] : []),
    ...(dmg - raw - el > 0.05 ? [["bonus", am.length ? "Ammo / status" : "Status", dmg - raw - el, "Rough bonus for status effects or matching ammo"]] : [])];
  return { w, dmg, split, why, aim: hits.map((h) => partName(h.p.name)) };
}
function skillWorth(kind, attacks) {
  const v = { ...EQ_SKILL, ...EQ_SKILL_MORE[kind] };
  for (const a of attacks) for (const [k, n] of Object.entries(EQ_THREAT[a]?.[1] || {})) v[k] = Math.max(v[k] || 0, n);
  return v;
}
// best piece per slot; skill levels above the maximum are worth nothing, so slots are re-picked a few rounds
function armorPick(pieces, kind, attacks) {
  const worth = skillWorth(kind, attacks), res = [...new Set(attacks.map((a) => EQ_THREAT[a]?.[0]).filter(Boolean))];
  // damage taken = 80 / (80 + defense) x (1 - resistance / 100 on the elemental half of the attacks), over the whole set;
  // 20 or more resistance also stops the blight. The factor turns "less damage" into the same points as the skills.
  const early = Math.max(0, ...pieces.map((a) => a.base ?? a.defense ?? 0)) < 40, points = early ? 140 : 230;
  const guard = (set) => {
    const sum = (f) => set.reduce((s, a) => s + (f(a) || 0), 0), R = res.map((k) => sum((a) => a.res?.[k]));
    return points * (Math.log(80 + sum((a) => a.defense)) - Math.log(1 - R.reduce((s, r) => s + 0.5 / res.length * r / 100, 0))) + R.filter((r) => r >= 20).length * 6;
  };
  const slotsWorth = (a) => a.slots.reduce((s, n) => s + n * 1.2, 0);
  const pick = {}, by = Object.fromEntries(SLOTS.map(([s]) => [s, pieces.filter((a) => a.kind === s)]));
  const levels = (skip) => { const l = {}; for (const [s, a] of Object.entries(pick)) if (a && s !== skip) for (const [n, lv, k] of a.sk) if (k === "armor") l[n] = (l[n] || 0) + lv; return l; };
  for (let round = 0; round < 4; round++) for (const [s] of SLOTS) {
    const have = levels(s), rest = Object.entries(pick).filter(([k, a]) => a && k !== s).map(([, a]) => a);
    let best = null, bv = -1e9;
    for (const a of by[s]) {
      let v = guard([...rest, a]) + slotsWorth(a);
      for (const [n, lv, k] of a.sk) if (k === "armor") v += Math.max(0, Math.min(lv, (EQ_MAX[n] || 3) - (have[n] || 0))) * (worth[n] ?? 0.4);
      if (v > bv) { bv = v; best = a; }
    }
    pick[s] = best;
  }
  const lv = levels(null), sel = Object.values(pick).filter(Boolean);
  return { pick, levels: Object.entries(lv).sort((a, b) => (worth[b[0]] || 0) * b[1] - (worth[a[0]] || 0) * a[1]), worth, res: res.map((k) => [k, sel.reduce((s, a) => s + (a.res?.[k] || 0), 0)]), def: sel.reduce((s, a) => s + (a.defense || 0), 0) };
}
const signed = (v) => (v > 0 ? "+" : "") + v;
function equipTab(r, g) {
  if (!r.g) return `<p class="g-note">No database entry for this monster yet.</p>`;
  const kind = smKind();
  if (SM.data?.kind !== kind) { smithyFetch(true).then(() => { if (SM.data?.kind === kind) { G.part = {}; renderGuide(); } }); return `<div class="g-empty">Comparing your equipment…</div>`; }
  smithyFetch(false);
  const inv = smInventory(), gear = SM.data.gear, ex = G.extra?.[r.name] || { attacks: [], reco: [] };
  const byName = new Map(SM.data.weapons.map((w) => [w.name, w]));
  const ownW = new Set([...(gear?.ownedWeapons || []), gear?.weapon?.name].filter(Boolean));
  const ownA = new Set([...(gear?.ownedArmor || []), ...(gear?.armor || []).map((p) => p.name)].filter(Boolean));
  const high = SM.data.armor.some((a) => a.rank === "high" && ownA.has(a.name)) || (S.state?.hr || 0) >= 10;
  const rank = EQ.rank || (high ? "all" : "low");
  const mine = SM.data.weapons.filter((w) => ownW.has(w.name)).map((w) => weaponScore(w, g)).sort((a, b) => b.dmg - a.dmg);
  const old = outgrown(byName, ownW);   // earlier stages of your own weapons are no advice
  const craft = SM.data.weapons.filter((w) => !old.has(w.name) && (rank === "all" || w.rarity <= 4)).map((w) => ({ ...weaponScore(w, g), path: ownW.has(w.name) ? { steps: [] } : smPath(w, byName, ownW, 14) }))
    .filter((x) => x.path).sort((a, b) => b.dmg - a.dmg).slice(0, 3);
  const top = Math.max(craft[0]?.dmg || 0, mine[0]?.dmg || 0) || 1;
  const armMine = armorPick(SM.data.armor.filter((a) => ownA.has(a.name)).map((a) => upgraded(a, gear)), kind, ex.attacks);
  const armBest = armorPick(SM.data.armor.filter((a) => (rank === "all" || a.rank === "low") && (a.craft.length || ownA.has(a.name))), kind, ex.attacks);
  const why = (l) => l.map(([c, t]) => `<span class="eq-why ${c}">${esc(t)}</span>`).join("");
  const wCard = (x, i) => {
    const c = x.path && x.path.steps.length ? smCost(x.path.steps, inv.have) : null, loc = c ? access(c.mats).needs : [];
    return `<div class="sm-card eq-w${i ? " alt" : ""}"><div class="sm-ct"><span class="nm">${esc(x.w.name)}</span>${rar(x.w.rarity)}${ownW.has(x.w.name) ? `<span class="sm-ready">${gear?.weapon?.name === x.w.name ? "Equipped" : "Owned"}</span>` : ""}</div>
      <div class="sm-st"><span class="atk">${x.w.attack}</span>${x.w.element.map(elemTxt).join(" ")} ${slotsTxt(x.w.slots)}<span class="eq-pow" title="Estimated damage per hit on the best parts, compared with the strongest weapon shown">${Math.round(x.dmg / top * 100)}%</span></div>
      <div class="eq-split"><div class="eq-bar">${x.split.map(([c, l, v]) => (v > 0 ? `<i class="${c}" style="width:${v / top * 100}%" title="${esc(l)}: ${v.toFixed(1)}"></i>` : "")).join("")}</div>
        ${x.split.map(([c, l, v, t]) => `<span title="${esc(t)}"><i class="${c}"></i>${esc(l)} <b>${v < 10 ? v.toFixed(1) : Math.round(v)}</b></span>`).join("")}<span class="tot">per hit <b>${Math.round(x.dmg)}</b></span></div>
      ${i ? "" : `<div>${why(x.why)}</div><div class="g-note">Aim for: ${esc(x.aim.join(", "))}</div>`}
      ${c && !i ? `<div class="sm-path">${x.path.steps.map((s) => esc(s.label)).join(" · ")}</div>${loc.length ? `<div class="sm-needs">needs ${esc(loc.join(", "))} (not hunted yet)</div>` : ""}<div class="sm-mats">${c.mats.map(matChip).join("")}</div>` : ""}
      ${c ? `<div class="sm-foot">${pct(c.completion)}<span class="g-note">${num(c.zenny)} z</span>${pinBtn(x.w.name)}</div>` : ""}</div>`;
  };
  const threats = new Set(ex.attacks.flatMap((a) => Object.keys(EQ_THREAT[a]?.[1] || {})));
  const aTable = (A, craftable) => `<table class="g-table eq-arm"><tbody>${SLOTS.map(([s, l]) => { const a = A.pick[s]; if (!a) return `<tr><td>${l}</td><td colspan="3" class="g-note">nothing owned</td></tr>`;
    const c = craftable && !ownA.has(a.name) ? smCost([{ mats: a.craft, z: a.craftZ }], inv.have) : null;
    return `<tr><td>${l}</td><td><b>${esc(a.name)}</b> ${rar(a.rarity)}${a.level ? ` <span class="g-note">Lv ${a.level}</span>` : ""}<div class="g-note">${esc(a.skills.join(", ") || "no skills")}${A.res.map(([k]) => ` · <span class="eq-res${(a.res?.[k] || 0) < 0 ? " neg" : ""}" title="${ELEM[k].label} resistance">${elemIcon(k, "s")}${signed(a.res?.[k] || 0)}</span>`).join("")}</div>${c ? `<div class="sm-mats">${c.mats.map(matChip).join("")}</div>` : ""}</td><td class="n">${a.defense}</td>
      ${craftable ? `<td>${c ? pct(c.completion) + pinBtn(a.name) : `<span class="sm-ready">Owned</span>`}</td>` : ""}</tr>`; }).join("")}</tbody></table>
    <div class="eq-sum"><span><b>${A.def}</b> defense${craftable ? " at level 1" : ""}</span>${A.res.map(([k, v]) => `<span class="eq-res${v < 0 ? " neg" : ""}" title="About ${Math.abs(v)}% ${v < 0 ? "more" : "less"} ${ELEM[k].label.toLowerCase()} damage. 20 or more also stops the blight.">${elemIcon(k, "s")} <b>${signed(v)}</b> ${ELEM[k].label} res${v >= 20 ? " · no blight" : ""}</span>`).join("")}
      ${A.levels.filter(([n]) => A.worth[n]).slice(0, 7).map(([n, v]) => `<span class="eq-why ${threats.has(n) ? "good" : ""}">${esc(n)} ${Math.min(v, EQ_MAX[n] || 3)}</span>`).join("")}</div>
    ${A.res.some(([, v]) => v < 0) ? `<p class="g-note">${craftable ? "This set" : "Of what you own, this set"} is weak to ${A.res.filter(([, v]) => v < 0).map(([k]) => ELEM[k].label.toLowerCase()).join(" and ")}, but still comes out best: its defense and skills make up for it.</p>` : ""}`;
  return `
    <div class="g-sec eq-head"><div><h3 class="g-h">What to expect</h3><div class="g-chips">${ex.attacks.map((a) => `<span class="g-chip bad">${esc(a)}</span>`).join("") || `<span class="g-note">no special attacks listed</span>`}</div></div>
      <div><h3 class="g-h">Best elements</h3><div class="g-chips">${(ex.reco.length ? ex.reco.map((x) => x.toLowerCase()) : g.weak.filter((x) => x.kind === "element").map((x) => x.what)).filter((k) => ELEM[k]).map((k) => `<span class="g-chip">${elemIcon(k, "s")} ${ELEM[k].label}</span>`).join("")}</div></div>
      <label class="sm-kind">Weapon type <select id="eqKind">${WEAPON_KINDS.map(([k, l]) => `<option value="${k}"${k === kind ? " selected" : ""}>${l}</option>`).join("")}</select></label></div>
    <div class="eq-cols">
      <section><h3 class="g-h">Best of what you own</h3>
        ${mine.length ? mine.slice(0, 3).map(wCard).join("") : `<p class="g-note">${gear ? "You own no weapon of this type." : "Your equipment is not known yet: start the game with the script."}</p>`}
        ${aTable(armMine, false)}</section>
      <section><h3 class="g-h">Best to craft <span class="seg"><button data-eqrank="low" class="${rank === "low" ? "on" : ""}">Low rank</button><button data-eqrank="all" class="${rank === "all" ? "on" : ""}">Whole game</button></span></h3>
        ${craft.map(wCard).join("")}${aTable(armBest, true)}</section>
    </div>
    <p class="g-note">The bar under each weapon splits its estimated damage per hit into attack and element after the monster's hitzones. Compare the numbers within one weapon type only. Estimates: weapons by raw, sharpness, affinity, element and status against the three best parts; armor by defense (your own with its upgrades, the craft list at level 1), resistance to this monster's attacks and useful skills. Set bonuses, weapon skills, charms, decorations and armor upgrade levels are not counted${rank === "all" ? ", and Artian weapons only with their base stats" : ""}. ★ Target puts a piece on the Smithy farm list.</p>`;
}
$("gDetail").addEventListener("click", (e) => {
  const k = e.target.closest("[data-eqrank]"), p = e.target.closest("[data-pin]");
  if (k) { EQ.rank = k.dataset.eqrank; localStorage.setItem("mhw.eqRank", EQ.rank); }
  else if (p) { togglePin(p.dataset.pin); }
  else return;
  G.part = {}; renderGuide();
});
$("gDetail").addEventListener("change", (e) => { if (e.target.id === "eqKind") { SM.kind = e.target.value; localStorage.setItem("mhw.smKind", SM.kind); G.part = {}; renderGuide(); } });

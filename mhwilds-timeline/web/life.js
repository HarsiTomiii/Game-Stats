// Endemic Life page: every creature you can meet, catch or fish, with your catches. Data: /api/life = data/life.json
// (names, notes, spawn points) + the catch counts the in-game script 0.5.0+ reads from the save.
const LF = { data: null, last: 0, kind: localStorage.getItem("mhw.lfKind") || "life", sel: { life: null, fish: null }, filter: "all", loc: "", q: "", st: null, view: null, list: "", detail: "" };
const LF_GROUPS = { life: [["net", "Capture net"], ["gather", "Gathered bugs"], ["field", "Used in the field"]], fish: [["whopper", "Whoppers"], ["fish", "Fish"]] };
const LF_HOW = { net: "Capture net", gather: "Gather by hand", field: "Use it in the field (heals, traps, status, buffs)", fish: "Fishing rod" };
const LOCALE_ST = { "Windward Plains": "ST101", "Scarlet Forest": "ST102", "Oilwell Basin": "ST103", "Iceshard Cliffs": "ST104", "Ruins of Wyveria": "ST105" };

async function lifeFetch(force) {
  if (!force && Date.now() - LF.last < 15000) return;
  LF.last = Date.now();
  try {
    await mapsLoad();
    if (!G.data) await guideFetch(true);   // art manifest
    LF.data = await (await fetch("/api/life", { cache: "no-store" })).json();
    renderLife();
  } catch { /* offline */ }
}
function lifeRows() {
  const counts = LF.data.caught?.counts || null, own = {};
  for (const c of LF.data.catches) (own[c.name] ??= []).push(c);
  return LF.data.life.map((c) => ({ ...c, isFish: c.kind === "fish", n: counts ? counts[c.name] || 0 : null, log: own[c.name] || [],
    group: c.whopper ? "whopper" : c.kind, icon: G.assets.life?.[c.name], shadow: !!counts && !counts[c.name] && c.kind !== "field" }));
}
const lifeIcon = (r) => (r.icon ? `<span class="mi"><img src="assets/${r.icon}" alt="" loading="lazy"></span>` : `<span class="med">${medallion("other", true, false)}</span>`);
function renderLife() {
  if ($("pageLife").hidden) return;
  if (!LF.data) { lifeFetch(true); return; }
  const rows = lifeRows(), pool = rows.filter((r) => r.isFish === (LF.kind === "fish"));
  const known = LF.data.caught != null, q = norm(LF.q);
  const vis = pool.filter((r) => (LF.filter === "all" || (LF.filter === "caught" ? r.n > 0 : !r.n)) && (!LF.loc || r.loc.includes(LF.loc)) && (!q || norm(r.name).includes(q)));
  let sel = pool.find((r) => r.name === LF.sel[LF.kind]);
  if (!sel) { sel = LF_GROUPS[LF.kind].map(([g]) => vis.find((r) => r.group === g)).find(Boolean) || pool[0]; LF.sel[LF.kind] = sel?.name; }
  document.querySelectorAll("#lfKind button").forEach((b) => b.classList.toggle("on", b.dataset.k === LF.kind));
  document.querySelectorAll("#lfFilter button").forEach((b) => b.classList.toggle("on", b.dataset.f === LF.filter));
  $("lfTitle").textContent = LF.kind === "fish" ? "Fishing" : "Endemic Life";
  const catchable = pool.filter((r) => r.kind !== "field");
  $("lfCount").innerHTML = known ? `Caught <b>${catchable.filter((r) => r.n > 0).length}</b> of ${catchable.length} kinds · <b>${num(pool.reduce((a, r) => a + (r.n || 0), 0))}</b> in total`
    : `${pool.length} kinds · catches unknown until the game runs with script 0.5.0`;
  const html = LF_GROUPS[LF.kind].map(([g, label]) => {
    const l = vis.filter((r) => r.group === g);
    return l.length ? `<div class="g-class">${label}</div><div class="g-grid">${l.map((r) => `<button class="g-tile${r.name === sel?.name ? " sel" : ""}${r.shadow ? " shadow" : ""}" data-life="${esc(r.name)}" title="${esc(r.name)}${r.n ? ` · caught ${r.n}` : ""}">
      ${r.n ? `<span class="cnt">${r.n}</span>` : ""}${r.rare ? `<span class="lf-rare" title="Rare">◆</span>` : ""}${lifeIcon(r)}<span class="nm">${esc(r.name)}</span></button>`).join("")}</div>` : "";
  }).join("") || `<div class="g-empty">Nothing matches.</div>`;
  if (html !== LF.list) { $("lfList").innerHTML = html; LF.list = html; }
  if (sel) lifeDetail(sel, known);
}
const list0 = (a, none) => (a.length ? a.join(", ") : none);
function lifeDetail(r, known) {
  const sts = [...new Set([...Object.keys(r.points), ...r.loc.map((l) => LOCALE_ST[l])])].filter((s) => MAPS.data?.[s]).sort();
  if (!sts.includes(LF.st)) LF.st = sts.find((s) => r.points[s]?.length) || sts[0];
  const meta = MAPS.data?.[LF.st], pts = r.points[LF.st] || [];
  const near = [...new Set(pts.map((p) => nearestArea(meta, [p[0] / 4, p[2] / 4, 0, 0, 0, p[1]])?.n).filter(Boolean))].sort((a, b) => a - b);
  const box = r.gives ? (LF.data.box.box[r.gives] || 0) + (LF.data.box.pouch[r.gives] || 0) : 0;
  const last = r.log[r.log.length - 1];
  const html = `
    <div class="g-hero lf-hero${r.shadow ? " shadow" : ""}"><div class="g-hero-in">
      ${lifeIcon(r)}<div><div class="cls">${esc(LF_HOW[r.kind])}</div><h1>${esc(r.name)}</h1>
      <div class="tags">${r.rare ? `<span class="g-tag warn">Rare</span>` : ""}${r.whopper ? `<span class="g-tag">Whopper · counts for A-fish-ionado (30)</span>` : ""}${r.shadow ? `<span class="g-tag">Not caught yet</span>` : ""}</div>
      <div class="big"><span class="n">${known ? num(r.n) : "—"}</span><span class="k">Caught</span></div></div></div></div>
    <div class="g-stats lf-stats">
      ${stat("Season", esc(list0(r.weather, "—")), r.weather.length ? "when it appears" : "not documented")}
      ${stat("Time of day", esc(list0(r.time, "—")), r.time.length ? "" : "not documented")}
      ${r.isFish ? stat("Best bait", esc(r.bait || "—"), r.bait ? "from the game's notes" : "no preference noted") : stat("Locales", String(r.loc.length), r.loc.join(", "))}
      ${stat("Last caught", last ? ddmm(Date.parse(last.ts)) : "—", last ? `${hhmm(Date.parse(last.ts))} · ${last.stage || ""}` : "since script 0.5.0")}
    </div>
    <div class="g-body">
      <div class="g-sec"><h3 class="g-h">Field notes</h3><p class="g-flavor">${esc(r.memo || "No notes for this one (event creature).")}</p></div>
      ${r.whopper ? `<div class="g-sec"><h3 class="g-h">Landing a whopper</h3><p class="g-text">Hook it like a normal fish, then steer the same way it swims so the line does not break. When it tires, reel fast. When it jumps, steer the way it leaps and press the hook button. The lake at area 17 of the Scarlet Forest has all five.</p></div>` : ""}
      ${r.gives ? `<div class="g-sec"><h3 class="g-h">Gives</h3><p class="g-text"><b>${esc(r.gives)}</b> · you have <span class="got">${num(box)}</span>${r.uses.length ? `<br>Used for: ${esc(r.uses.join(", "))}` : ""}</p></div>` : ""}
      <div class="g-sec"><h3 class="g-h">Where to find it <span class="seg lf-sts">${sts.map((s) => `<button data-lst="${s}" class="${s === LF.st ? "on" : ""}">${esc(MAPS.data[s].name)}</button>`).join("")}</span></h3>
        <p class="g-note">${pts.length ? `${pts.length} spawn point${pts.length === 1 ? "" : "s"}${near.length ? `, near area ${near.join(", ")}` : ""}` : `Known to live here${r.isFish ? " wherever there is suitable water" : ""}; exact spots are not in the data.`}</p>
        <div id="lfMapSlot"></div></div>
      ${r.log.length ? `<div class="g-sec"><h3 class="g-h">Your catches</h3><table class="g-table"><thead><tr><th>When</th><th>Where</th><th class="n">Caught</th><th class="n">Total</th></tr></thead><tbody>
        ${[...r.log].reverse().slice(0, 100).map((c) => `<tr><td>${ddmm(Date.parse(c.ts))} <span class="g-note">${hhmm(Date.parse(c.ts))}</span></td><td>${esc(c.stage || "")}</td><td class="n">+${c.n}</td><td class="n">${c.total}</td></tr>`).join("")}</tbody></table></div>` : ""}
    </div>`;
  if (html === LF.detail) return;
  LF.detail = html;
  $("lfDetail").innerHTML = html;
  if (!meta) return;
  if (!LF.view) { const d = document.createElement("div"); d.className = "lf-map"; LF.view = new MapView(d); }
  $("lfMapSlot").replaceWith(LF.view.box);
  LF.view.show(LF.st, meta);
  LF.view.setPins([...areaPins(meta), ...pts.map((p) => ({ x: p[0], z: p[2], cls: "spawn", title: r.name }))]);
}
$("pageLife").addEventListener("click", (e) => {
  const b = (a) => e.target.closest(`[data-${a}]`)?.dataset;
  if (b("life")) { LF.sel[LF.kind] = b("life").life; renderLife(); $("lfDetail").scrollTop = 0; }
  else if (b("lst")) { LF.st = b("lst").lst; renderLife(); }
  else if (b("k")) { LF.kind = b("k").k; localStorage.setItem("mhw.lfKind", LF.kind); renderLife(); }
  else if (b("f")) { LF.filter = b("f").f; renderLife(); }
});
$("lfSearch").addEventListener("input", (e) => { LF.q = e.target.value; renderLife(); });
$("lfLoc").addEventListener("change", (e) => { LF.loc = e.target.value; renderLife(); });
function lifeTick() { if (!$("pageLife").hidden) lifeFetch(false); }

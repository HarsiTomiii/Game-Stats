// Heat Map page: where you spend your time, per locale. Data: /api/heat (seconds per 4 m cell, written by the in-game
// script 0.5.0+; minutes per locale for everything recorded before that).
const H = { data: null, scope: localStorage.getItem("mhw.hScope") || "all", mode: localStorage.getItem("mhw.hMode") || "out", st: null, last: 0, view: null, cells: null, tableOn: false, sig: "" };
const H_MODES = [["out", "Out of camp", (c) => c[3] + c[4]], ["quest", "On quests", (c) => c[3]], ["field", "Exploring", (c) => c[4]], ["all", "Everything", (c) => c[2] + c[3] + c[4]]];
const H_KIND = [["base", "Base camp / town", "#338ced"], ["quest", "On quests", "#e76624"], ["field", "Exploring", "#00a888"]];
// one hue, dark -> light (amber), more opaque where more time was spent
const H_RAMP = [[92, 38, 8], [150, 66, 12], [205, 104, 22], [240, 150, 48], [250, 196, 104], [255, 240, 200]];
const rampAt = (v) => { const p = Math.max(0, Math.min(0.9999, v)) * (H_RAMP.length - 1), i = Math.floor(p), f = p - i; return H_RAMP[i].map((c, j) => Math.round(c + (H_RAMP[i + 1][j] - c) * f)); };
const hTime = (s) => (s < 60 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

async function heatFetch(force) {
  if (!force && Date.now() - H.last < 15000) return;
  H.last = Date.now();
  const scope = H.scope;
  try {
    await mapsLoad();
    const d = await (await fetch(`/api/heat?scope=${scope}`, { cache: "no-store" })).json();
    if (scope !== H.scope) return;
    H.data = d; H.sig = ""; renderHeat();
  } catch { /* server offline: keep what we have */ }
}
const heatFn = () => H_MODES.find((m) => m[0] === H.mode)[2];
function heatMeta(st) {
  if (MAPS.data?.[st]) return MAPS.data[st];
  const c = H.data.stages[st] || [];   // town or arena without a map image: frame around the cells
  if (!c.length) return null;
  const xs = c.map((p) => p[0] * 4), zs = c.map((p) => p[1] * 4), x0 = Math.min(...xs) - 30, z0 = Math.min(...zs) - 30;
  return { name: st, file: null, px: 2, x0, z0, w: (Math.max(...xs) - x0 + 34) * 2, h: (Math.max(...zs) - z0 + 34) * 2, areas: [] };
}
const heatName = (st) => MAPS.data?.[st]?.name || (S.events.findLast((e) => e.type === "stage" && e.stage === st)?.name) || st;
function nearestArea(meta, c) {
  let best = null, bd = 1e9;
  for (const a of meta.areas || []) { const d = Math.hypot(a.x - (c[0] * 4 + 2), a.z - (c[1] * 4 + 2), (a.y - c[5]) * 2); if (d < bd) { bd = d; best = a; } }
  return best;
}
function renderHeat() {
  if ($("pageHeat").hidden) return;
  if (!H.data) { heatFetch(true); return; }
  const f = heatFn(), sum = (st) => (H.data.stages[st] || []).reduce((a, c) => a + f(c), 0);
  const known = [...new Set([...Object.keys(MAPS.data || {}), ...Object.keys(H.data.stages)])];
  const tabs = known.filter((s) => /^ST10[1-5]$/.test(s) || H.data.stages[s]).map((s) => [s, sum(s)]);
  if (!H.st || !tabs.some((t) => t[0] === H.st)) H.st = tabs.some((t) => t[0] === H.data.current) ? H.data.current : tabs.sort((a, b) => b[1] - a[1])[0]?.[0];
  tabs.sort((a, b) => a[0].localeCompare(b[0]));
  const sig = JSON.stringify([H.scope, H.mode, H.st, H.tableOn, H.data.ver, H.data.locales, tabs, H.data.marks.length]);
  if (sig === H.sig) return;
  H.sig = sig;
  document.querySelectorAll("#hScope button").forEach((b) => b.classList.toggle("on", b.dataset.s === H.scope));
  document.querySelectorAll("#hMode button").forEach((b) => b.classList.toggle("on", b.dataset.m === H.mode));
  $("hTabs").innerHTML = tabs.map(([s, t]) => `<button data-st="${s}" class="${s === H.st ? "on" : ""}">${esc(heatName(s))}${t ? ` <small>${hTime(t)}</small>` : ""}</button>`).join("");

  const meta = heatMeta(H.st);
  const cells = (H.data.stages[H.st] || []).map((c) => [...c, f(c)]).filter((c) => c[6] > 0);
  const total = cells.reduce((a, c) => a + c[6], 0);
  H.cells = new Map(cells.map((c) => [c[0] + ":" + c[1], c]));
  H.view ??= new MapView($("hMap"));
  let top = 0;
  if (meta) {
    H.view.show(H.st, meta);
    top = drawHeat(H.view, cells, meta);
    const icon = { slay: "✕", capture: "◎", cart: "☠" }, label = { slay: "slain", capture: "captured", cart: "you carted" };
    const marks = H.data.marks.filter((m) => m.st === H.st && (H.mode !== "base"));
    H.view.setPins([...areaPins(meta), ...campPins(H.data.camps?.[meta.name]),
      ...marks.map((m) => ({ x: m.x, z: m.z, cls: "mark " + m.kind, html: icon[m.kind], title: `${m.kind === "cart" ? "" : m.name + " "}${label[m.kind]} · ${ddmm(Date.parse(m.ts))} ${hhmm(Date.parse(m.ts))}` }))]);
  }
  $("hEmpty").hidden = total > 0;
  $("hEmpty").innerHTML = H.data.any ? `No time recorded here for this range and filter.` : `<b>No positions recorded yet.</b> The in-game script notes where you are from version 0.5.0 on: update it in ⚙ Game setup, restart the game and play. Time per locale on the right already works for your earlier sessions.`;
  $("hLegend").innerHTML = total ? `<span>less</span><i style="background:linear-gradient(90deg,${H_RAMP.map((c) => `rgb(${c})`).join(",")})"></i><span>${hTime(top)}+ per 4 m square</span>` : "";

  // side: time per locale, time per area
  const loc = H.data.locales, mx = Math.max(1, ...loc.map((l) => l.base + l.quest + l.field));
  const by = new Map();
  if (meta) for (const c of cells) { const a = nearestArea(meta, c); if (a) by.set(a.n, (by.get(a.n) || 0) + c[6]); }
  const areas = [...by].sort((a, b) => b[1] - a[1]), am = Math.max(1, ...areas.map((a) => a[1]));
  $("hSide").innerHTML = `
    <h2 class="g-title">Time per locale</h2>
    <div class="h-key">${H_KIND.map(([, l, c]) => `<span><i style="background:${c}"></i>${l}</span>`).join("")}</div>
    ${loc.map((l) => `<div class="h-row"><div class="h-rl"><span>${esc(l.name)}</span><b>${hTime((l.base + l.quest + l.field) * 60)}</b></div>
      <div class="h-stack" style="width:${(l.base + l.quest + l.field) / mx * 100}%">${H_KIND.map(([k, lb, c]) => (l[k] ? `<i style="flex:${l[k]};background:${c}" title="${lb}: ${hTime(l[k] * 60)}"></i>` : "")).join("")}</div></div>`).join("") || `<p class="g-note">Nothing recorded in this range.</p>`}
    <p class="g-note">Minutes with activity (moving, fighting, looting).</p>
    <h2 class="g-title">Areas in ${esc(meta?.name || "this locale")}</h2>
    ${areas.slice(0, 12).map(([n, s]) => `<div class="h-row"><div class="h-rl"><span>${n ? `Area ${n}` : "Whole locale"}</span><b>${hTime(s)}</b></div><div class="h-stack" style="width:${s / am * 100}%"><i style="flex:1;background:#f0a030"></i></div></div>`).join("") || `<p class="g-note">Fills up once positions are recorded.</p>`}
    ${areas.length ? `<p class="g-note">Each square counts for the closest area number on the map. ${hTime(total)} in total.</p>` : ""}`;
}
// soft blobs on an alpha canvas, then coloured by the ramp; the 98th percentile is the top, so one long stop does not hide the rest
function drawHeat(view, cells, meta) {
  const cv = view.canvas, ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!cells.length) return 0;
  const v = cells.map((c) => c[6]).sort((a, b) => a - b), top = Math.max(2, v[Math.floor((v.length - 1) * 0.98)]);
  const r = 4 * meta.px * 1.7;
  for (const c of cells) {
    const [x, y] = view.px(c[0] * 4 + 2, c[1] * 4 + 2), a = 0.12 + 0.68 * Math.sqrt(Math.min(1, c[6] / top));
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(0,0,0,${a})`); g.addColorStop(0.45, `rgba(0,0,0,${a * 0.6})`); g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  const im = ctx.getImageData(0, 0, cv.width, cv.height), d = im.data;
  const lut = Array.from({ length: 256 }, (_, i) => rampAt(i / 255));
  for (let i = 3; i < d.length; i += 4) { const a = d[i]; if (!a) continue; const c = lut[a]; d[i - 3] = c[0]; d[i - 2] = c[1]; d[i - 1] = c[2]; d[i] = Math.min(235, a * 2.2); }
  ctx.putImageData(im, 0, 0);
  return top;
}
$("hMap").addEventListener("pointermove", (e) => {
  const tip = $("hTip");
  if (!H.view?.meta || !H.cells) return;
  const [x, z] = H.view.world(e.clientX, e.clientY), cx = Math.floor(x / 4), cz = Math.floor(z / 4);
  let c = null, sum = 0;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const q = H.cells.get(cx + i + ":" + (cz + j)); if (q) { sum += q[6]; if (!c || (!i && !j)) c = q; } }
  tip.hidden = !c;
  if (!c) return;
  const a = nearestArea(H.view.meta, c), r = $("hMap").getBoundingClientRect();
  tip.innerHTML = `<b>${hTime(sum)}</b> around here${a?.n ? ` · near area ${a.n}` : ""}`;
  tip.style.left = Math.min(r.width - 190, e.clientX - r.left + 14) + "px"; tip.style.top = e.clientY - r.top + 14 + "px";
});
$("hMap").addEventListener("pointerleave", () => { $("hTip").hidden = true; });
$("pageHeat").addEventListener("click", (e) => {
  const s = e.target.closest("[data-s]"), m = e.target.closest("[data-m]"), t = e.target.closest("[data-st]");
  if (s) { H.scope = s.dataset.s; localStorage.setItem("mhw.hScope", H.scope); H.sig = ""; heatFetch(true); }
  if (m) { H.mode = m.dataset.m; localStorage.setItem("mhw.hMode", H.mode); renderHeat(); }
  if (t) { H.st = t.dataset.st; renderHeat(); }
});
function heatTick() { if (!$("pageHeat").hidden) heatFetch(false); }

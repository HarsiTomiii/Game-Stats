// Top-down locale map with pan, zoom and markers. Used by the Heat Map and the Endemic Life page.
// Images + scale: assets/maps/maps.json (build_maps.py); positions are the game's world metres (x right, z down).
const MAPS = { data: null, loading: null };
function mapsLoad() {
  MAPS.loading ??= fetch("assets/maps/maps.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((d) => (MAPS.data = d));
  return MAPS.loading;
}
class MapView {
  constructor(box) {
    this.box = box; this.st = null; this.k = 1; this.x = 0; this.y = 0;
    box.classList.add("mv");
    box.innerHTML = `<div class="mv-in"><img alt="" draggable="false"><canvas></canvas><div class="mv-pins"></div></div>
      <div class="mv-btns"><button data-z="1.4" title="Zoom in">+</button><button data-z="0.714" title="Zoom out">−</button><button data-z="0" title="Show the whole map">⤢</button></div>`;
    this.inner = box.firstElementChild; this.img = box.querySelector("img"); this.canvas = box.querySelector("canvas"); this.pins = box.querySelector(".mv-pins");
    box.addEventListener("wheel", (e) => { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX, e.clientY); }, { passive: false });
    box.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      const s = { x: e.clientX - this.x, y: e.clientY - this.y };
      box.setPointerCapture(e.pointerId); box.classList.add("drag");
      const mv = (ev) => { this.x = ev.clientX - s.x; this.y = ev.clientY - s.y; this.apply(); };
      const up = () => { box.removeEventListener("pointermove", mv); box.classList.remove("drag"); };
      box.addEventListener("pointermove", mv); box.addEventListener("pointerup", up, { once: true }); box.addEventListener("pointercancel", up, { once: true });
    });
    box.addEventListener("click", (e) => { const b = e.target.closest("[data-z]"); if (!b) return; if (+b.dataset.z) { const r = box.getBoundingClientRect(); this.zoom(+b.dataset.z, r.left + r.width / 2, r.top + r.height / 2); } else this.fit(); });
    new ResizeObserver(() => { if (this.auto) this.fit(); }).observe(box);
  }
  // meta: a maps.json entry, or a made-up one for places without a map image (file: null)
  show(st, meta) {
    this.meta = meta;
    if (st === this.st) return;
    this.st = st;
    this.img.style.display = meta.file ? "" : "none";
    if (meta.file) this.img.src = meta.file;
    for (const el of [this.inner, this.img]) { el.style.width = meta.w + "px"; el.style.height = meta.h + "px"; }
    this.canvas.width = meta.w; this.canvas.height = meta.h;
    this.fit();
  }
  px(x, z) { return [(x - this.meta.x0) * this.meta.px, (z - this.meta.z0) * this.meta.px]; }
  world(clientX, clientY) {
    const r = this.box.getBoundingClientRect();
    return [(clientX - r.left - this.x) / this.k / this.meta.px + this.meta.x0, (clientY - r.top - this.y) / this.k / this.meta.px + this.meta.z0];
  }
  fit() {
    const w = this.box.clientWidth, h = this.box.clientHeight;
    if (!this.meta || !w || !h) { this.auto = true; return; }
    this.k = Math.min(w / this.meta.w, h / this.meta.h) * 0.98;
    this.x = (w - this.meta.w * this.k) / 2; this.y = (h - this.meta.h * this.k) / 2;
    this.apply(); this.auto = true;
  }
  zoom(f, cx, cy) {
    const r = this.box.getBoundingClientRect(), k = Math.max(0.1, Math.min(6, this.k * f));
    const px = cx - r.left, py = cy - r.top;
    this.x = px - (px - this.x) * k / this.k; this.y = py - (py - this.y) * k / this.k; this.k = k; this.apply();
  }
  apply() { this.auto = false; this.inner.style.transform = `translate(${this.x}px,${this.y}px) scale(${this.k})`; this.inner.style.setProperty("--inv", 1 / this.k); }
  // list of {x, z, cls, html, title}
  setPins(list) {
    this.pins.innerHTML = list.map((p) => { const [x, y] = this.px(p.x, p.z); return `<span class="pin ${p.cls || ""}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px" title="${esc(p.title || "")}">${p.html || ""}</span>`; }).join("");
  }
}
const areaPins = (meta) => (meta.areas || []).map((a) => ({ x: a.x, z: a.z, cls: "area", html: a.n || "", title: `Area ${a.n}` }));
const campPins = (camps) => (camps || []).map((c) => ({ x: c.x, z: c.z, cls: "camp", html: "▲", title: `Camp · ${c.name}${c.risk ? ` (${c.risk})` : ""}` }));

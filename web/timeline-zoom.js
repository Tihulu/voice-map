import { clamp } from "./media.js";

// The time axis starts after a sticky track header. Zoom changes the ruler
// and waveforms together, without moving the playhead or editing a clip.
export function bindTimelineZoom({ timeline, transport, duration, queue, cancelDrag,
  ruler = document.getElementById("ruler"), content = document.getElementById("laneContent"),
  menu = document.getElementById("zoom"), zoomRange = document.getElementById("zoomRange"),
}) {
  const presets = Array.from(menu.options, o => Number(o.value));
  const maximum = Math.max(...presets);
  const custom = new Option();
  custom.hidden = true;
  menu.append(custom);
  let level = 1, pending, wheel, webkit;
  const touches = new Map();
  let pinch, multi = false, suppressClick = false;

  function display(scale) {
    level = scale;
    content.style.setProperty("--timeline-zoom", String(scale));
    if (!presets.includes(scale)) {
      custom.value = String(scale);
      custom.text = Number(scale.toFixed(scale < 10 ? 2 : scale < 100 ? 1 : 0)) + "×";
    }
    menu.value = String(scale);
  }
  function reset() {
    pending = wheel = webkit = pinch = null;
    display(1);
    timeline.scrollLeft = 0;
  }
  function viewport() {
    const left = timeline.getBoundingClientRect().left + timeline.clientLeft + ruler.offsetLeft;
    return { left, width: timeline.clientWidth - ruler.offsetLeft };
  }
  function anchor(clientX) {
    const view = viewport(), rect = ruler.getBoundingClientRect();
    const x = Number.isFinite(clientX) ? clamp(clientX - view.left, 0, view.width) : view.width / 2;
    return { at: clamp((view.left + x - rect.left) / rect.width, 0, 1), x };
  }
  function request(scale, at, x) {
    if (Number.isNaN(scale) || !Number.isFinite(at)) return;
    pending = { scale: clamp(scale, 1, maximum), at, x };
    queue();
  }
  // Apply once per animation frame, before measuring the visible canvas tiles.
  function flush() {
    if (!pending) return;
    const { scale, at, x } = pending;
    pending = null;
    display(scale);
    const width = ruler.getBoundingClientRect().width;
    // A selection handle or playhead can overhang the final sample.
    // Clamp to the audio width, not the overflow of those decorations.
    const limit = Math.max(0, width - viewport().width);
    timeline.scrollLeft = scale === 1 ? 0 : clamp(at * width - x, 0, limit);
    if (wheel) wheel.scroll = timeline.scrollLeft;
  }
  function center(scale, time) {
    if (!duration()) return;
    wheel = null;
    request(scale, time / duration(), viewport().width / 2);
  }
  menu.onchange = () => {
    const r = transport.range;
    center(Number(menu.value), r ? (r.from + r.to) / 2 : transport.position);
  };
  zoomRange.onclick = () => {
    const r = transport.range;
    if (!r) return;
    const ratio = 0.88 * duration() / (r.to - r.from);
    center(Math.max(1, ...presets.filter(x => x <= ratio)), (r.from + r.to) / 2);
  };

  const enabled = () => !timeline.hidden && !menu.disabled && duration() > 0;
  const hit = e => enabled() && !e.target.closest(".laneHead, .rulerLabel, button, input, select");
  // Chromium (including Electron) reports a trackpad pinch as Ctrl+wheel.
  // Keep the original time across a burst so rounded scroll positions don't
  // accumulate an error as the magnification grows.
  timeline.addEventListener("wheel", e => {
    if (!e.ctrlKey || !hit(e)) { wheel = null; return; }
    e.preventDefault();
    if (webkit || multi || !e.deltaY) return;
    if (!wheel || wheel.clientX !== e.clientX || e.timeStamp - wheel.stamp > 250 ||
        wheel.scroll !== timeline.scrollLeft) {
      wheel = { ...anchor(e.clientX), clientX: e.clientX, scroll: timeline.scrollLeft };
    }
    wheel.stamp = e.timeStamp;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? timeline.clientWidth : 1;
    request((pending?.scale ?? level) * Math.exp(-e.deltaY * unit / 100), wheel.at, wheel.x);
  }, { passive: false });

  // Safari sends the cumulative magnification since gesturestart.
  timeline.addEventListener("gesturestart", e => {
    if (!hit(e)) return;
    e.preventDefault();
    wheel = null;
    if (!touches.size) webkit = { ...anchor(e.clientX || undefined), level };
  }, { passive: false });
  for (const type of ["gesturechange", "gestureend"]) {
    window.addEventListener(type, e => {
      if (!webkit) return;
      e.preventDefault();
      if (enabled() && type === "gesturechange" && e.scale > 0)
        request(webkit.level * e.scale, webkit.at, webkit.x);
      if (type === "gestureend") webkit = null;
    }, { capture: true, passive: false });
  }

  // Direct touch: the midpoint can move as the fingers spread. Once the
  // second finger lands neither contact may finish a selection or clip move.
  function pair() {
    const [a, b] = touches.values();
    return {
      mid: (a.clientX + b.clientX) / 2,
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    };
  }
  function startPair() {
    const { mid, distance } = pair();
    pinch = { at: anchor(mid).at, distance, level: pending?.scale ?? level };
  }
  function consume(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  timeline.addEventListener("pointerdown", e => {
    if (!multi) suppressClick = false;
    if (e.pointerType !== "touch" || (!touches.size && !hit(e))) return;
    touches.set(e.pointerId, e);
    if (touches.size < 2 && !multi) return;
    consume(e);
    wheel = webkit = null;
    if (!multi) cancelDrag();
    multi = suppressClick = true;
    if (touches.size === 2) startPair();
    for (const id of touches.keys()) timeline.setPointerCapture(id);
  }, true);
  window.addEventListener("pointermove", e => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, e);
    if (!multi) return;
    consume(e);
    if (touches.size !== 2 || !pinch || !enabled()) return;
    const { mid, distance } = pair(), view = viewport();
    request(pinch.level * distance / pinch.distance, pinch.at, clamp(mid - view.left, 0, view.width));
  }, true);
  function release(e) {
    if (!touches.delete(e.pointerId) || !multi) return;
    consume(e);
    if (touches.size === 2) startPair();
    if (!touches.size) { multi = false; pinch = null; }
  }
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  timeline.addEventListener("click", e => {
    if (suppressClick && e.detail) consume(e);
  }, true);
  timeline.addEventListener("touchmove", e => {
    if (multi) e.preventDefault();
  }, { passive: false });
  window.addEventListener("blur", () => {
    if (touches.size) cancelDrag();
    touches.clear();
    multi = suppressClick = false;
    pinch = webkit = wheel = null;
  });
  return { flush, reset };
}

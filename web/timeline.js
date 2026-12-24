import { clamp, endTime, formatTime } from "./media.js";
const $ = (id) => document.getElementById(id);
export function createTimeline({
  all,
  current,
  choose,
  transport,
  locked,
  report,
  refresh,
  apply,
}) {
  const timeline = $("timeline"),
    overlay = $("selection"),
    bar = $("editBar"),
    timeFields = $("times");
  let mode = "select",
    gesture,
    ignoreClick = false,
    frame = 0;
  const setMode = (m) => {
    mode = m;
    timeline.dataset.mode = m;
    $("rangeTool").setAttribute("aria-pressed", m === "select");
    $("moveTool").setAttribute("aria-pressed", m === "move");
  };
  setMode(mode);
  $("rangeTool").onclick = () => setMode("select");
  $("moveTool").onclick = () => setMode("move");
  function set(range, jump = true) {
    if (locked()) return;
    transport.pause();
    const end = endTime(all());
    let next = null;
    if (range) {
      const from = clamp(range.from, 0, end),
        to = clamp(range.to, 0, end);
      if (Number.isFinite(from) && Number.isFinite(to) && to - from >= 0.01999)
        next = { from, to };
      else {
        report(Error("Choose an interval of at least 20 milliseconds."));
        drawRange();
        return;
      }
    }
    transport.range = next;
    if (next && jump) transport.cursor = next.from;
    transport.update();
    drawRange();
    refresh();
  }
  function drawRange() {
    const tracks = all(),
      end = endTime(tracks),
      ruler = $("ruler");
    const visible = !!end && !timeline.hidden;
    if (transport.range && transport.range.to > end) transport.range = null;
    const r = transport.range;
    bar.hidden = !visible;
    $("editActions").hidden = !r || !visible;
    overlay.hidden = !r || !visible;
    $("howSelect").hidden = !!r;
    $("clearRange").hidden = !r;
    $("rangeLength").hidden = !r;
    const scope = $("scope");
    scope.hidden = !r || !current();
    if (r)
      scope.textContent =
        formatTime(r.from) +
        " – " +
        formatTime(r.to) +
        " · " +
        (r.to - r.from).toFixed(2) +
        " s";
    if (!visible) return;
    if (r) {
      const l = ruler.offsetLeft + (r.from / end) * ruler.clientWidth;
      overlay.style.left = l + "px";
      overlay.style.width =
        Math.max(2, ((r.to - r.from) / end) * ruler.clientWidth) + "px";
      $("rangeLength").textContent = (r.to - r.from).toFixed(3) + " s";
    }
    for (const [id, value] of [
      ["inTime", r?.from ?? 0],
      ["outTime", r?.to ?? end],
    ]) {
      const f = $(id);
      if (document.activeElement !== f) f.value = String(+value.toFixed(3));
      f.max = String(Math.ceil(end * 1000) / 1000);
    }
    timeFields.classList.toggle("selected", !!r);
    const target = $("swapTarget"),
      was = target.value;
    const other = tracks.filter((t) => t !== current());
    const ids = JSON.stringify(other.map((t) => [t.id, t.name]));
    if (target.dataset.items !== ids) {
      target.dataset.items = ids;
      target.replaceChildren(...other.map((t) => new Option(t.name, t.id)));
      target.value =
        other.find((t) => !t.mute && t.pair && current()?.pair === t.pair)
          ?.id ??
        other.find((t) => t.id === was)?.id ??
        other.find((t) => !t.mute)?.id ??
        other[0]?.id ??
        "";
    }
    $("swapGroup").hidden = !other.length;
  }
  function marker(end) {
    if (!all().length || locked()) return;
    const t = transport.position,
      r = transport.range;
    set(
      end
        ? { from: r && r.from < t ? r.from : 0, to: t }
        : { from: t, to: r && r.to > t ? r.to : endTime(all()) },
      false,
    );
  }
  $("markIn").onclick = () => marker(false);
  $("markOut").onclick = () => marker(true);
  for (const id of ["inTime", "outTime"])
    $(id).onchange = () => {
      const a = $("inTime").valueAsNumber,
        b = $("outTime").valueAsNumber;
      if (
        !Number.isFinite(a) ||
        !Number.isFinite(b) ||
        a < 0 ||
        b > endTime(all()) + 0.001 ||
        b - a < 0.01999
      ) {
        $(id).blur();
        drawRange();
        return report(
          Error("Set the start before the end, inside the session."),
        );
      }
      set({ from: a, to: b });
    };
  $("clearRange").onclick = () => set(null);
  $("fullClip").onclick = () => {
    const t = current();
    if (t) set({ from: t.start, to: t.start + t.meta.frames / t.meta.rate });
  };
  for (const el of document.querySelectorAll("[data-edit]"))
    el.onclick = () => {
      if (transport.range && !locked())
        apply(el.dataset.edit, $("swapTarget").value);
    };
  function point(e) {
    const rect = $("ruler").getBoundingClientRect();
    return clamp((e.clientX - rect.left) / rect.width, 0, 1) * endTime(all());
  }
  function begin(e) {
    if (e.button !== 0 || locked() || !all().length) return;
    const body = e.target.closest(".laneBody"),
      edge = e.target.closest("[data-edge]")?.dataset.edge;
    if (!body && !edge && !e.target.closest("#ruler")) return;
    if (body && mode === "move" && !e.shiftKey) return;
    if (e.shiftKey && body && mode === "select" && !edge) return;
    if (body) choose(all().find((t) => t.id === body.parentElement.dataset.id));
    const position = point(e),
      r = transport.range;
    gesture = {
      id: e.pointerId,
      x: e.clientX,
      anchor: edge && r ? r[edge === "from" ? "to" : "from"] : position,
      edge,
      prev: r,
      drag: false,
    };
    e.stopPropagation();
    timeline.setPointerCapture(e.pointerId);
  }
  timeline.addEventListener("pointerdown", begin, true);
  timeline.addEventListener("pointermove", (e) => {
    if (!gesture || gesture.id !== e.pointerId || locked()) return;
    if (!gesture.drag && Math.abs(e.clientX - gesture.x) < 3) return;
    if (!gesture.drag) transport.pause();
    gesture.drag = true;
    const start = gesture.anchor,
      end = point(e);
    transport.range = { from: Math.min(start, end), to: Math.max(start, end) };
    drawRange();
  });
  function finish(e) {
    if (!gesture || gesture.id !== e.pointerId) return;
    const g = gesture;
    gesture = null;
    ignoreClick = true;
    setTimeout(() => (ignoreClick = false), 0);
    const r = transport.range;
    transport.range = g.prev;
    if (e.type === "pointercancel") {
      drawRange();
      return;
    }
    if (g.drag && r && r.to - r.from >= 0.02) set(r);
    else if (!g.edge) {
      const pos = point(e);
      if (g.prev && (pos < g.prev.from || pos >= g.prev.to)) set(null);
      transport.seek(pos).catch(report);
    } else drawRange();
  }
  timeline.addEventListener("pointerup", finish);
  timeline.addEventListener("pointercancel", finish);
  timeline.addEventListener(
    "click",
    (e) => {
      if (ignoreClick) e.stopPropagation();
    },
    true,
  );
  const painted = new WeakMap();
  function drawWave({ c, peaks, color, bounds, width, height }, box) {
    const pad = box.width * 0.55;
    const left = Math.floor(box.left - bounds.left),
      right = Math.ceil(box.right - bounds.left);
    const start = Math.max(0, Math.floor(left - pad)),
      stop = Math.min(width, Math.ceil(right + pad));
    const old = painted.get(c);
    // Keep an extra lane or two ready while scrolling. Reclaim old backing
    // stores so a long project doesn't retain a large canvas for every track.
    if (stop <= start || bounds.top > box.bottom + 180 || bounds.bottom < box.top - 180) {
      if (old) {
        c.width = 0;
        painted.delete(c);
      }
      return;
    }
    const d = Math.min(2, window.devicePixelRatio || 1);
    if (old && old.peaks === peaks && old.color === color &&
        old.width === width && old.height === height && old.d === d &&
        old.start <= Math.max(0, left) && old.stop >= Math.min(width, right)) return;
    painted.set(c, { peaks, color, width, height, d, start, stop });
    c.style.left = start + "px";
    c.style.width = stop - start + "px";
    c.width = Math.min(8192, Math.ceil((stop - start) * d));
    c.height = Math.round(height * d);
    const g = c.getContext("2d"),
      mid = c.height / 2;
    const grad = g.createLinearGradient(0, 0, 0, c.height);
    grad.addColorStop(0, color);
    grad.addColorStop(0.5, color + "dc");
    grad.addColorStop(1, color);
    g.fillStyle = grad;
    const index = (i) =>
      ((start + (i * (stop - start)) / c.width) * peaks.length) / width;
    for (let i = 0; i < c.width; i++) {
      const a = Math.floor(index(i)),
        b = Math.max(a + 1, Math.ceil(index(i + 1)));
      let peak = 0;
      for (let j = a; j < b; j++) peak = Math.max(peak, peaks[j] || 0);
      const h = Math.max(1, peak * mid * 0.95);
      g.fillRect(i, mid - h, 1, 2 * h);
    }
  }
  function ticks() {
    const ruler = $("ruler"),
      width = ruler.clientWidth,
      box = timeline.getBoundingClientRect();
    const start = ruler.getBoundingClientRect().left;
    const dur = endTime(all()) || 60;
    const ideal = (dur * 82) / Math.max(1, width);
    const p = 10 ** Math.floor(Math.log10(ideal));
    const interval = [1, 2, 2.5, 5, 10].find((s) => s * p >= ideal) * p;
    const dx = (width * interval) / dur;
    if (!(dx > 0)) return;
    const tickMarks = [];
    for (
      let i = Math.max(0, Math.floor((box.left - start) / dx) - 1);
      i * dx < Math.min(width, box.right - start + dx);
      i++
    ) {
      const mark = document.createElement("span");
      mark.className = "tick";
      const seconds = i * interval;
      mark.textContent =
        interval < 0.1
          ? seconds.toFixed(3) + "s"
          : interval < 1
            ? seconds.toFixed(2) + "s"
            : interval % 1
              ? formatTime(seconds + 0.00001)
              : formatTime(seconds + 0.00001).split(".")[0];
      mark.style.left = i * dx + "px";
      tickMarks.push(mark);
    }
    ruler.replaceChildren(...tickMarks);
  }
  function draw() {
    if (timeline.hidden) return;
    // Measure the layout in one pass before changing any canvas dimensions.
    const box = timeline.getBoundingClientRect();
    const tracks = new Map(all().map(t => [t.id, t]));
    const waves = [];
    for (const lane of $("lanes").children) {
      const t = tracks.get(lane.dataset.id);
      const c = lane.querySelector("canvas");
      if (!t || !c) continue;
      const clip = c.parentElement;
      waves.push({
        c, peaks: t.peaks, color: lane.style.getPropertyValue("--track").trim(),
        bounds: clip.getBoundingClientRect(),
        width: clip.clientWidth, height: clip.clientHeight,
      });
    }
    for (const wave of waves) drawWave(wave, box);
    ticks();
    drawRange();
    transport.update();
  }
  function queue() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  }
  timeline.addEventListener("scroll", queue, { passive: true });
  function zoom(factor, center) {
    const end = endTime(all());
    if (!end) return;
    $("zoom").value = String(factor);
    const usable = timeline.clientWidth - $("ruler").offsetLeft;
    $("laneContent").style.width =
      "calc(100% + " + Math.max(0, (factor - 1) * usable) + "px)";
    timeline.scrollLeft = (center / end) * $("ruler").clientWidth - usable / 2;
    queue();
  }
  $("zoom").onchange = () =>
    zoom(
      +$("zoom").value,
      transport.range
        ? (transport.range.from + transport.range.to) / 2
        : transport.position,
    );
  $("zoomRange").onclick = () => {
    const r = transport.range;
    if (!r) return;
    const ratio = (0.88 * endTime(all())) / (r.to - r.from);
    zoom(
      Math.max(
        1,
        ...Array.from($("zoom").options, (o) => +o.value).filter(
          (x) => x <= ratio,
        ),
      ),
      (r.from + r.to) / 2,
    );
  };
  document.addEventListener("keydown", (e) => {
    if (
      locked() ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.target.matches("input,textarea,select") ||
      document.querySelector("dialog[open]")
    )
      return;
    if (e.code === "Escape" && transport.range) set(null);
    if (e.code === "KeyI") marker(false);
    if (e.code === "KeyO") marker(true);
    if (e.code === "KeyV") setMode("move");
    if (e.code === "KeyR") setMode("select");
  });
  return { draw, drawRange, set, queue };
}

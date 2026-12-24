import glyphs from "./vendor/icons.js";
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const [type, attrs] of glyphs[name] ?? glyphs["audio-lines"]) {
    const part = document.createElementNS(ns, type);
    for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, v);
    svg.append(part);
  }
  return svg;
}
export function decorate() {
  for (const e of document.querySelectorAll("[data-icon]"))
    e.prepend(icon(e.dataset.icon));
  const canvas = document.getElementById("signalArt"),
    g = canvas.getContext("2d");
  const ramp = g.createLinearGradient(0, 0, canvas.width, 0);
  for (const [at, color] of [
    [0, "#8d78ee00"],
    [0.16, "#7f74eb"],
    [0.48, "#c4a0ff"],
    [0.74, "#6eace9"],
    [0.87, "#5bd9ce"],
    [1, "#63ddd200"],
  ])
    ramp.addColorStop(at, color);
  g.strokeStyle = ramp;
  // A silent contour illustration in the empty drop zone.
  for (let layer = 0; layer < 35; layer++) {
    const f = layer / 34;
    g.beginPath();
    for (let i = 0; i <= canvas.width; i++) {
      const u = i / canvas.width,
        x = (u - 0.5) * 8;
      const scale = 108 * Math.exp(-0.32 * x * x);
      const y =
        135 +
        scale *
          (Math.sin(x * 2.7 + f * 3.1) * (0.68 + 0.16 * Math.cos(f * 5.2)) +
            0.28 * Math.sin(x * 4.3 - f * 1.6) +
            0.26 * Math.sin(x * 0.96 + f * 6));
      g.lineTo(i, y);
    }
    g.globalAlpha = 0.35 + 0.52 * (1 - f);
    g.lineWidth = 1.6;
    g.stroke();
  }
}

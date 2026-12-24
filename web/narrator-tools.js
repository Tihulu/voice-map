import { turkishReading } from "./turkish.js";

// These presets change the visible controls. A script, pronunciation entries
// and per-voice settings are never replaced when a preset is applied.
export const delivery = {
  steady: { speed:0.95, timbreVariation:0.5, rhythmVariation:0.25 },
  standard: { speed:1, timbreVariation:0.667, rhythmVariation:0.8 },
};

export function excerpt(script, settings) {
  const {value,selectionStart,selectionEnd} = script;
  const marked = value.slice(selectionStart, selectionEnd).trim();
  let text = marked || value.trim();
  if (!text) throw Error("Enter a line to preview first.");
  // A selection may cross sentence boundaries. Without one, stop after a
  // sentence but keep common Turkish titles connected to the following name.
  if (!marked) {
    const boundary = text.search(/(?<!\bDr\.)(?<!\bProf\.)(?<!\bDoç\.)(?<!\bT\.C\.)(?<=[.!?…])\s+|[\r\n]+/iu);
    if (boundary > 0) text = text.slice(0,boundary);
  }
  const short = Array.from(text).slice(0,240).join("");
  if (short !== text) text = short.replace(/\s+\S*$/u,"");
  const reading = settings.language?.startsWith("tr")
    ? turkishReading(text,settings.pronunciations ?? "") : text;
  return {text,reading};
}

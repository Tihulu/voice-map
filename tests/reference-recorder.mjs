// node tests/reference-recorder.mjs [web-directory] — no device or model access.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { referenceRecorder } = await import(
  pathToFileURL(join(process.argv[2] || "web", "reference-recorder.js"))
);
const elements = new Map(), pending = [], saved = [], errors = [];
let dialog, rec, now = 0, tick, busy = false, before = 0;
const get = id => elements.get("#reference" + id);
class Element {
  classList = { add() {}, remove() {} };
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  pause() {}
  load() {}
  showModal() { this.open = true; }
  close() { this.open = false; queueMicrotask(() => this.onclose()); }
  click() { if (!this.hidden && !this.disabled) return this.onclick(); }
  querySelector(selector) {
    assert.ok(this.innerHTML.includes('id="' + selector.slice(1) + '"'));
    const node = new Element();
    elements.set(selector, node);
    return node;
  }
}
globalThis.document = { createElement: () => new Element(), body: { append(el) { dialog = el; } } };
globalThis.window = Object.assign(new EventTarget(), {
  MediaRecorder: class {
    constructor(stream) { rec = this; this.stream = stream; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      const { ondataavailable, onstop } = this;
      queueMicrotask(() => {
        ondataavailable?.({ data: new Blob([new Uint8Array(64)], { type: "audio/mp4" }) });
        onstop?.();
      });
    }
  },
});
Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: {
  getUserMedia({video}) {
    assert.equal(video, false);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  },
}}});
globalThis.performance = { now: () => now };
globalThis.setInterval = fn => tick = fn;
globalThis.clearInterval = fn => { if (tick === fn) tick = undefined; };
function grant() {
  const track = { stopped: false, stop() { this.stopped = true; } };
  pending.shift().resolve({ getTracks: () => [track] });
  return track;
}
const mic = referenceRecorder({
  beforeStart() { before++; if (busy) throw Error("Busy"); },
  onTake: f => saved.push(f),
  report: (msg, error) => { assert.equal(error, true); errors.push(msg); },
});
mic.open();
assert.ok(mic.active());
assert.equal(pending.length, 0);
busy = true;
await get("Start").click();
assert.equal(errors.pop(), "Busy");
assert.equal(pending.length, 0);
busy = false;
const denied = get("Start").click();
pending.shift().reject(new DOMException("Permission denied", "NotAllowedError"));
await denied;
assert.match(errors.pop(), /Allow microphone/);
const old = get("Start").click();
get("Cancel").click();
mic.open();
const next = get("Start").click();
const late = grant();
await old;
assert.ok(late.stopped && !rec);
const live = grant();
await next;
assert.ok(!live.stopped && !get("Stop").hidden);
get("Stop").click();
dialog.oncancel({ preventDefault() {} });
await Promise.resolve();
assert.ok(live.stopped && !mic.active() && !saved.length);
mic.open();
const auto = get("Start").click();
const timed = grant();
await auto;
now = 20000;
tick();
await Promise.resolve();
assert.ok(timed.stopped && !tick && !get("Use").hidden && !saved.length);
const preview = get("Playback").src;
await get("Use").click();
await get("Use").click();
assert.ok(!mic.active());
assert.equal(saved.length, 1);
assert.equal(saved[0].name, "Reference.m4a");
assert.equal(saved[0].size, 64);
await assert.rejects(fetch(preview));
mic.open();
const last = get("Start").click();
const leaving = grant();
await last;
window.dispatchEvent(new Event("pagehide"));
assert.ok(leaving.stopped && !mic.active() && !tick);
assert.equal(saved.length, 1);
assert.equal(before, 6);
console.log("PASS · microphone consent, permission races, cancellation, timed stop, review and cleanup");

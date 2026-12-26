// node tests/mobile-recording.mjs [web-directory] — simulated device events only.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { recorder } = await import(
  pathToFileURL(join(process.argv[2] || "web", "recorder.js"))
);

const pending = [], saved = [], errors = [];
let last;
class Capture {
  state = "inactive";
  mimeType = ""; // The format may be unknown at construction time.
  constructor() { last = this; }
  start() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    const done = this.onstop;
    queueMicrotask(() => done?.());
  }
  emit(type, text = "sample") {
    this.ondataavailable({ data: new Blob([text], { type }) });
  }
}
globalThis.window = Object.assign(new EventTarget(), { MediaRecorder: Capture });
Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: {
  getUserMedia({video}) {
    assert.equal(video, false);
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  },
}}});
function grant() {
  const track = { stopped: false, stop() { this.stopped = true; } };
  pending.shift().resolve({ getTracks: () => [track] });
  return track;
}
const button = { classList: { add() {}, remove() {} }, setAttribute() {} };
const active = recorder({
  button, other: null, busy: () => false, pause() {},
  onTake: file => saved.push(file),
  report: (message, error) => { if (error) errors.push(message); },
});
const leave = () => window.dispatchEvent(new Event("pagehide"));
const denied = button.onclick();
pending.shift().reject(new DOMException("Permission denied", "NotAllowedError"));
await denied;
assert.match(errors.pop(), /Allow microphone/);
assert(!active());

const old = button.onclick();
assert(active());
leave();
assert(!active());
const fresh = button.onclick();
const stale = grant();
await old;
assert(stale.stopped && !last && active());
const live = grant();
await fresh;
assert(!live.stopped && active());
last.emit("audio/mp4", ""); // empty event
last.emit("", "a");
last.emit("audio/mp4;codecs=mp4a.40.2", "b");
await button.onclick();
assert(!active() && live.stopped);
const aac = saved.pop();
assert.match(aac.name, /^Take [^:]+\.m4a$/);
assert.equal(aac.type, "audio/mp4;codecs=mp4a.40.2");
assert.equal(await aac.text(), "ab");

async function start() {
  const request = button.onclick();
  const track = grant();
  await request;
  return track;
}
for (const [mime, ext] of [["audio/ogg;codecs=opus", "ogg"], ["audio/webm", "webm"]]) {
  const track = await start();
  last.mimeType = mime;
  last.emit("");
  await button.onclick();
  const file = saved.pop();
  assert.equal(file.type, mime);
  assert(file.name.endsWith("." + ext) && track.stopped && !active());
}

// A delayed stop from a discarded capture must not import or cancel a new one.
const abandoned = await start();
last.emit("audio/webm");
const lateStop = last.onstop;
leave();
const resumed = await start();
lateStop();
assert(abandoned.stopped && !resumed.stopped && active() && !saved.length);
last.emit("audio/webm");
last.onerror();
await Promise.resolve();
assert(!active() && resumed.stopped && !saved.length);
assert.equal(errors.length, 1);
assert.match(errors[0], /unexpectedly/);
console.log("PASS · delayed MP4/Ogg/WebM types, denied or late microphone access, resumed sessions and error cleanup");

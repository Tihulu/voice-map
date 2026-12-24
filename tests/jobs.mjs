// node tests/jobs.mjs [web-directory] — no browser or model downloads.
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { JobQueue } = await import(pathToFileURL(join(process.argv[2] || "web", "jobs.js")));
const receipts = [], starts = [];
const queue = new JobQueue(receipt => { if (receipt) receipts.push(receipt); });

// Keep the jobs open until explicitly resolved. No test depends on wall time.
function submit(title, resources, lane = "audio") {
  const gate = Promise.withResolvers();
  let signal;
  const done = queue.submit({label:title, title, lane, resources, targets:[]}, async current => {
    signal = current;
    starts.push(title);
    current.addEventListener("abort", () => gate.reject(current.reason), {once:true});
    return gate.promise;
  });
  const job = queue.pending.find(j => j.title === title);
  return {...gate, done, job, signal:() => signal};
}
const a = submit("A", ["a"]);
const pair = submit("A+B", ["a", "b"]);
const b = submit("B", ["b"]);
const c = submit("C", ["c"]);
const d = submit("D", ["d"]);
const save = submit("Project", [], "file");
const exportWav = submit("WAV", [], "file");
assert(queue.busy);
assert.deepEqual(starts, ["A", "C", "Project"]);
assert.equal(queue.get(a.signal()), a.job);
assert.equal(pair.job.state, "queued");
assert.equal(b.job.state, "queued", "B jumped ahead of a waiting pair");
assert.equal(d.job.state, "queued", "Audio slot limit exceeded");
assert.equal(exportWav.job.state, "queued", "File slot limit exceeded");

queue.progress(a.signal(), "Preparing", .25);
queue.progress(c.signal(), "Reading", .75);
assert.equal(a.job.message, "Preparing");
assert.equal(a.job.fraction, .25);
assert.equal(c.job.fraction, .75);
queue.cancel(d.job);
await d.done;
assert.equal(d.signal(), undefined, "Cancelled waiting job started");
assert.equal(queue.pending.includes(d.job), false);
save.resolve("Saved");
await save.done;
assert.equal(exportWav.job.state, "running");
assert.equal(a.job.state, "running");
exportWav.resolve("Exported");
await exportWav.done;

a.resolve("Rendered");
await a.done;
assert.equal(queue.get(a.signal()), undefined);
queue.progress(a.signal(), "Late progress", .9);
assert.equal(a.job.message, "Preparing");
assert.equal(pair.job.state, "running");
assert.equal(b.job.state, "queued");
pair.reject(Error("Read failed"));
await pair.done;
assert.equal(b.job.state, "running", "Job failure did not release its resources");
queue.cancel(c.job);
queue.cancel(c.job);
await c.done;
assert(c.signal().aborted);
assert(!b.signal().aborted, "Cancelling C also aborted B");
b.resolve("Done");
await b.done;
assert.deepEqual(starts, ["A", "C", "Project", "WAV", "A+B", "B"]);
assert.equal(queue.busy, false);
assert.equal(queue.pending.length, 0);
assert.equal(receipts.length, 7);
assert.deepEqual(receipts.filter(x => x.cancelled).map(x => x.title), ["D", "C"]);
assert.deepEqual(receipts.filter(x => x.failed).map(x => x.message), ["Read failed"]);
console.log("PASS · independent audio and file slots, paired work ordering, progress isolation, cancellation and failure recovery");

// A stale selection can fail synchronously in verifySources(), before the
// job returns a promise. Dispatch must still respect shared engines and slots.
const edit = submit("Edit A", ["a"]);
const stale = queue.submit({ title:"Swap A+B", lane:"file", resources:["a", "b"] }, () => {
  throw Error("Source changed");
});
const first = submit("RVC B", ["b", "rvc"]);
const second = submit("RVC C", ["c", "rvc"]);
const other = submit("Studio D", ["d"]);
assert.deepEqual(starts.slice(-2), ["Edit A", "Studio D"]);
edit.resolve();
await Promise.all([edit.done, stale]);
assert.equal(receipts.at(-1).message, "Source changed");
assert.equal(first.job.state, "running");
assert.equal(other.job.state, "running");
assert.equal(second.job.state, "queued", "Synchronous failure overbooked RVC and the audio pool");
other.resolve();
await other.done;
assert.equal(second.job.state, "queued", "Sharing RVC requires waiting even with a free audio slot");
first.resolve();
await first.done;
assert.equal(second.job.state, "running");
second.resolve();
await second.done;
assert.equal(queue.busy, false);
console.log("PASS · synchronous validation errors preserve the audio limit and exclusive engine access");

// A failed cross-track job also must not allow a second edit of B while
// a waiting voice conversion is acquiring B from a different lane.
const trim = submit("Trim A", ["a"], "file");
const invalid = queue.submit({ title:"RVC A", resources:["a", "rvc"] }, () => {
  throw Error("Source changed");
});
const convert = submit("Convert B", ["b", "rvc"]);
const enhance = submit("Enhance B", ["b"]);
trim.resolve();
await Promise.all([trim.done, invalid]);
assert.equal(convert.job.state, "running");
assert.equal(enhance.job.state, "queued", "Two jobs started on the same track");
convert.resolve();
await convert.done;
assert.equal(enhance.job.state, "running");
enhance.resolve();
await enhance.done;
assert.equal(queue.busy, false);
console.log("PASS · stale inputs cannot bypass per-track ordering");

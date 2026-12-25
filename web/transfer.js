import { channelPlan, cloneTracks, trimmed } from "./arrangement.js";
import { packProject, unpackProject } from "./project.js";
import { mixdown, endTime, peakEnvelope } from "./media.js";

// Use the validated project container in memory. Carry the audible render,
// not a path, hidden pre-edit audio, voice reference, transcript or job state.
export function editorTransfer(rows) {
  if (!rows.length) throw Error("Choose a track with audio to copy.");
  return packProject("Copied tracks", rows.map(({name,start,gain,pan,mute,solo,color,blob})=>
    ({name,start,gain,pan,mute,solo,color,formants:true,original:blob,blob})));
}

export async function arrangementTransfer(tracks, signal, progress) {
  const rows = [];
  for (const track of cloneTracks(tracks)) {
    signal.throwIfAborted();
    if (!track.clips.length) continue;
    const start = Math.min(...track.clips.map(c=>c.start));
    // The main editor has one waveform per channel. Keep a single clip's
    // exact format, or print multiple regions with gaps, before the fader.
    const sources = channelPlan({...track,gain:0,pan:0});
    const blob = track.clips.length === 1 ? trimmed(track.clips[0])
      : await mixdown(sources,start,endTime(sources),n=>progress?.(track.name,n),signal);
    rows.push({...track,blob,start});
  }
  signal.throwIfAborted();
  return editorTransfer(rows);
}

export async function readTransfer(file, signal, capacity, progress) {
  if (!(file instanceof Blob)) throw Error("Missing channel audio.");
  const {tracks} = await unpackProject(file,{signal});
  if (!tracks.length) throw Error("No tracks to copy.");
  if (tracks.length > capacity) throw Error("Not enough space. Choose fewer tracks (256 maximum).");
  const peaks = new Map();
  for (const t of tracks) {
    signal.throwIfAborted();
    if (!peaks.has(t.blob))
      peaks.set(t.blob,await peakEnvelope(t.blob,t.meta,signal,null,null,n=>progress?.(t.name,n)));
    t.peaks = peaks.get(t.blob);
  }
  signal.throwIfAborted();
  return tracks;
}

// Electron relays only a single-use MessagePort between the two renderers.
// Wait for the destination to commit its entire batch before reporting success.
export function sendTransfer(file, signal, singer = false) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const {port1,port2} = new MessageChannel();
    const lost = ()=>finish(Error("The other editor disconnected. Reopen it and try again."));
    const timer = setTimeout(lost,20000);
    function finish(error) {
      clearTimeout(timer);
      port1.removeEventListener("close",lost);
      signal.removeEventListener("abort",cancel);
      window.removeEventListener("pagehide",cancel);
      port1.close();
      if (error) reject(error); else resolve();
    }
    function cancel() {
      port1.postMessage({cancel:true});
      finish(new DOMException("Copy cancelled.","AbortError"));
    }
    signal.addEventListener("abort",cancel,{once:true});
    window.addEventListener("pagehide",cancel,{once:true});
    port1.onmessageerror = lost;
    port1.addEventListener("close",lost);
    port1.onmessage = ({data})=>{
      if (data.ready) {
        clearTimeout(timer);
        try { port1.postMessage({file, singer}); } catch (e) { finish(e); }
      } else if (data.done) finish();
      else finish(Error(data.error || "Could not copy the tracks."));
    };
    window.postMessage("vm:send-tracks","*",[port2]);
  });
}

export function receiveTransfer(port, apply) {
  const controller = new AbortController();
  const cancel = ()=>controller.abort();
  port.onmessageerror = cancel;
  port.addEventListener("close",cancel);
  port.onmessage = async ({data})=>{
    if (data?.cancel) { cancel(); port.close(); return; }
    port.onmessage = cancel;
    try {
      await apply(data.file,controller.signal,data.singer === true);
      port.postMessage({done:true});
    } catch (e) { port.postMessage({error:e.message}); }
    finally { port.close(); }
  };
  port.postMessage({ready:true});
}

import { channelPlan, cloneTracks, trimmed } from "./arrangement.js";
import { packProject, unpackProject } from "./project.js";
import { renderChannel, peakEnvelope } from "./media.js";

// Keep the vocal/backing link inside a batch, never across repeated copies.
export function copyVocalLinks(rows) {
  const groups = new Map();
  return rows.map(({vocalMix,...row})=>{
    if (vocalMix?.id && ["lead","backing","vocal"].includes(vocalMix.role)) {
      if (!groups.has(vocalMix.id)) groups.set(vocalMix.id,crypto.randomUUID());
      row.vocalMix = {id:groups.get(vocalMix.id),role:vocalMix.role};
    }
    return row;
  });
}

// Use the validated project container in memory. Keep the audible render
// and mixer settings. Exclude paths, hidden takes, references and transcripts.
export function editorTransfer(rows) {
  if (!rows.length) throw Error("Choose a track with audio to copy.");
  return packProject("Copied tracks", copyVocalLinks(rows).map(({name,start,gain,pan,mute,solo,color,blob,vocalMix})=>
    ({name,start,gain,pan,mute,solo,color,formants:true,original:blob,blob,vocalMix})));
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
      : await renderChannel(sources,n=>progress?.(track.name,n),signal);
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
export function sendTransfer(file, signal, intent) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    if (!(file instanceof Blob)) throw Error("Missing channel audio.");
    const {port1,port2} = new MessageChannel();
    let sent = false, finished = false;
    const lost = ()=>finish(Error("The other editor disconnected. Reopen it and try again."));
    const timer = setTimeout(lost,20000);
    function finish(error) {
      if (finished) return;
      finished = true;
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
      if (!sent && data?.ready === true) {
        sent = true;
        clearTimeout(timer);
        try { port1.postMessage(intent==="replace-vocal" ? {file,intent} : {file}); }
        catch (e) { finish(e); }
      } else if (sent && data?.done === true) finish();
      else finish(Error(data?.error || "Could not copy the tracks."));
    };
    try { window.postMessage("vm:send-tracks","*",[port2]); }
    catch (error) { port2.close(); finish(error); }
  });
}

export function receiveTransfer(port, apply) {
  const controller = new AbortController();
  const cancel = ()=>{ controller.abort(); port.close(); };
  port.onmessageerror = cancel;
  port.addEventListener("close",cancel);
  port.onmessage = async ({data})=>{
    if (data?.cancel) return cancel();
    port.onmessage = cancel;
    try {
      if (!(data?.file instanceof Blob)) throw Error("Missing channel audio.");
      await apply(data.file,controller.signal,data.intent==="replace-vocal" ? data.intent : undefined);
      controller.signal.throwIfAborted();
      port.postMessage({done:true});
    } catch (e) {
      if (!controller.signal.aborted) port.postMessage({error:e?.message || "Could not copy the tracks."});
    } finally { port.removeEventListener("close",cancel); port.close(); }
  };
  port.postMessage({ready:true});
}

"use strict";
// A region edit is a normal native queue item. Keep its completion callback
// and selection snapshot in this renderer only, never in the saved session.
async function requestRegionEdit(reference, settings, progress, signal) {
  const target = project;
  signal.throwIfAborted();
  progress("Saving the local reference…");
  const source = await saveMusic(reference,"Region reference.wav");
  signal.throwIfAborted();
  if (target !== project) throw Error("The project folder changed. Start the fill again.");
  progress("Queued · See Activity for progress and cancellation.");
  const result = await new Promise((resolve,reject)=>{
    const task = {resolve, reject,
      name: "AI Fill · " + settings.takes + (settings.takes === 1 ? " take" : " takes"),
      ready: "Fill ready. Open Music production → AI Fill to compare takes.",
    };
    launch("recipe",{
      goal:"music",mode:"rework",source,...marketMusicArgs("rework"),
      prompt:settings.prompt,bpm:settings.bpm,meter:String(settings.meter),
      key:settings.key,takes:settings.takes,start:settings.start,end:settings.end,
      seed:-1,
    },task);
  });
  signal.throwIfAborted();
  if (!result.takes?.length) throw Error("There are no takes to audition.");
  return result.takes.map(take=>({
    label:"Take "+take.number,
    async load() {
      const r = await fetch(audioURL(take.audio),{signal});
      if (!r.ok) throw Error("This take is unavailable. Reconnect the project drive.");
      return r.blob();
    },
  }));
}

// Electron transfers the port, not a local path, into the mixer. Both
// renderers exchange immutable audio blobs, including in offline sessions.
function desktopStems({blob}, settings, progress, signal) {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const {port1,port2} = new MessageChannel();
    let done = false;
    function finish(error,outputs) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort",cancel);
      window.removeEventListener("pagehide",cancel);
      port1.close();
      if (error) reject(error);
      else resolve(outputs);
    }
    function cancel() {
      port1.postMessage({cancel:true});
      finish(new DOMException("Separation cancelled.","AbortError"));
    }
    const lost = ()=>finish(Error("The mixer disconnected. Reopen Voice Map Studio and try again."));
    const timer = setTimeout(lost,15000);
    signal.addEventListener("abort",cancel,{once:true});
    window.addEventListener("pagehide",cancel,{once:true});
    port1.onmessageerror = lost;
    port1.addEventListener("close",lost);
    port1.onmessage = ({data})=>{
      if (data.ready) {
        clearTimeout(timer);
        progress("Waiting for the local mixer…");
        port1.postMessage({blob,settings});
      } else if (data.error) finish(Error(data.error));
      else if (data.outputs) finish(null,data.outputs);
      else progress(data.message,data.fraction);
    };
    window.postMessage("vm:split-channel",location.origin,[port2]);
  });
}

// With the standalone loopback engine there is no Electron mixer. The
// native vocal/backing job can still isolate either side or both.
async function nativeStems({blob},settings,progress,signal) {
  signal.throwIfAborted();
  const target = project;
  const source = await saveMusic(blob,"Channel reference.wav");
  signal.throwIfAborted();
  if (target !== project) throw Error("The project folder changed. Try again.");
  progress("Separating locally · See Activity for progress.");
  const result = await new Promise((resolve,reject)=>{
    const task = {resolve,reject,name:"Separate channel",ready:"Channel stems ready.",signal};
    const cancel = ()=>{
      const index = waiting.findIndex(item=>item.completion === task);
      if (index >= 0) { waiting.splice(index,1); drawQueue(); }
      if (current?.completion === task && current.id) $("stop").click();
      reject(signal.reason);
    };
    signal.addEventListener("abort",cancel,{once:true});
    task.resolve = value=>{ signal.removeEventListener("abort",cancel); resolve(value); };
    task.reject = error=>{ signal.removeEventListener("abort",cancel); reject(error); };
    launch("recipe",{
      goal:"vocals",mode:"stems",source,
      isolationQuality:settings.quality==="fast" ? "standard" : "detail",
    },task);
  });
  signal.throwIfAborted();
  const layers = [];
  for (const [i,name] of ["Vocals","Instrumental"].entries()) {
    if (settings.mode==="pair" || settings.mode===(i?"instrumental":"voice"))
      layers.push({name,blob:await readOutput(result.files[i],signal)});
  }
  return layers;
}

// Keep production-only native browser sessions independent of Electron.
function productionTransfers() {
  if (!window.voiceMapStemPort) return {};
  return {
    send:async (file,signal,singer)=>(await import("/transfer.js")).sendTransfer(file,signal,singer),
  };
}
if (window.voiceMapStemPort) window.addEventListener("message",async e=>{
  if (e.source!==window || e.origin!==location.origin || e.data!=="vm:receive-tracks" || e.ports.length!==1) return;
  const [port] = e.ports;
  try {
    const {receiveTransfer} = await import("/transfer.js");
    const desk = await mountMusic();
    receiveTransfer(port,desk.receive);
  } catch (error) {
    port.postMessage({error:error.message});
    port.close();
  }
});

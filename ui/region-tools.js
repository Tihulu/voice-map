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
      goal:"music",mode:"rework",source,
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

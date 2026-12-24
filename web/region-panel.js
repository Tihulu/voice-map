import { importAudio, peakEnvelope, mixdown } from "./media.js";
import { flatten, cloneTracks } from "./arrangement.js";
import { stamp } from "./arranger-view.js";
import { Transport } from "./transport.js";
import { describeRegion, contextPlan, sameRegion, snapshotRegion, repeatRegion, replaceRegion } from "./regions.js";

// Auditions run on a disposable playback plan. They never write the session
// or the undo stack. Only Apply commits a change to the original channel.
export function regionPanel({root, get, options, session, pause, commit, message, onState}) {
  const panel = document.createElement("section");
  panel.className = "daw-fill-panel";
  panel.hidden = true;
  panel.setAttribute("aria-label","Fill region");
  panel.innerHTML = `
    <div class="fill-top"><strong>Fill region</strong><button data-close-fill aria-label="Close region panel">×</button></div>
    <div class="fill-target">
      <strong data-fill-name></strong><span data-fill-time></span>
      <button data-retarget>Use current selection</button>
    </div>
    <div class="fill-modes">
      ${options.fill ? '<button data-mode-ai>AI Fill</button>' : ''}
      <button data-mode-loop>Loop clip</button>
      <button data-mode-file>Import take</button>
    </div>
    <div data-ai-settings>
      <label>Direction<textarea data-prompt rows="3" maxlength="4000" placeholder="Describe the change you want for this region"></textarea></label>
      <div class="fill-settings">
        <label>Key<input data-key maxlength="30" value="C major"></label>
        <label>Alternatives<select data-takes>
          <option value="1">1 take</option><option value="2">2 takes</option>
          <option value="3">3 takes</option><option value="4">4 takes</option>
        </select></label>
      </div>
      <button data-create>Create takes</button>
      <small>Local model · First use downloads weights. The reference and takes stay in your project folder. Cancel in Activity.</small>
    </div>
    <div data-loop-settings>
      <label>Source clip<select data-loop-source></select></label>
      <small>Repeat an existing clip up to the right edge of the selection. The final copy is trimmed to fit.</small>
    </div>
    <div data-file-settings hidden>
      <input type="file" data-region-file hidden accept="audio/*,.wav,.aif,.aiff,.flac,.mp3,.ogg,.m4a">
      <button data-pick-take>Choose audio</button>
      <small>Start at the left edge. Short takes leave a gap. Longer ones are trimmed.</small>
    </div>
    <div class="fill-results" hidden>
      <label>Audition<select data-versions></select></label>
      <div class="fill-compare">
        <button data-original aria-pressed="false">Original</button>
        <button data-preview aria-pressed="false">Preview</button>
      </div>
      <button data-apply>Apply to region</button>
    </div>
    <p data-fill-status role="status"></p>
    ${options.fill ? "" : '<small>For AI Fill, open Music production in the desktop app. You can transfer this arrangement with Save and Open.</small>'}`;
  root.querySelector(".daw-stage").append(panel);
  const modes = options.fill ? ["ai","loop","file"] : ["loop","file"];
  const results = panel.querySelector(".fill-results");
  let mode = modes[0], target, clipBank = [], active, running = false, candidate, versions = [];
  let music = [], audition = [], original = false;
  const display = (text,error = false) => {
    get("fill-status").textContent = text;
    get("fill-status").classList.toggle("error",error);
  };
  const error = e => display(e.message || String(e),true);
  const playing = new Transport(()=>audition,()=>{
    for (const [key,isOriginal,label] of [["original",true,"Original"],["preview",false,"Preview"]]) {
      const current = !!playing.playing && original === isOriginal;
      if (get(key).getAttribute("aria-pressed") !== String(current)) {
        get(key).setAttribute("aria-pressed",current);
        get(key).textContent = current ? "Stop" : label;
      }
    }
  },error);
  function stop() {
    playing.pause();
    audition = [];
  }
  function isCurrent() {
    const s = session();
    return !!target && sameRegion(s.tracks.find(t=>t.id===target.id),target);
  }
  function check() {
    const stale = !isCurrent();
    get("create").disabled = !!running || stale || !get("prompt").value.trim();
    get("retarget").disabled = !!running || !session().item;
    get("apply").disabled = get("preview").disabled = get("original").disabled =
      !candidate || !!running || stale;
    for (const key of ["prompt","takes","key","loop-source","pick-take","versions",...modes.map(m=>"mode-"+m)])
      get(key).disabled = !!running;
    if (stale && target) display("The track changed. Use the current selection to start again.",true);
    get("fill").classList.toggle("has-result",panel.hidden && !!candidate && !stale);
    get("fill").classList.toggle("is-running",!!running);
  }
  function change(modeName) {
    mode = modeName;
    panel.scrollTop = 0;
    stop();
    versions = [];
    candidate = null;
    results.hidden = true;
    for (const key of ["ai","loop","file"]) {
      get(key+"-settings").hidden = key !== mode;
      get("mode-"+key)?.setAttribute("aria-pressed", String(key===mode));
    }
    display(mode==="ai" ? "Select a clip or drag a range on the ruler before creating takes." : "");
    if (mode==="loop") useLoop();
    check();
  }
  function capture() {
    const {item,range,bpm,meter,tracks} = session();
    if (!item) throw Error("Select an audio clip first.");
    const interval = describeRegion(item.track,range,item.clip.id);
    target = {...snapshotRegion(item.track,interval),bpm,meter};
    get("fill-name").textContent = item.track.name;
    get("fill-time").textContent = stamp(target.from)+" – "+stamp(target.to)+" · "+bpm+" BPM";
    get("loop-source").replaceChildren();
    clipBank = tracks.flatMap(t=>t.clips);
    clipBank.forEach((c,i)=>{
      const label = c.name+" · "+stamp(c.start);
      get("loop-source").add(new Option(label,i,false,c===item.clip));
    });
    music = [];
    change(mode);
  }
  function displayVersion(index) {
    stop();
    candidate = versions[index];
    check();
  }
  function showVersions(list) {
    versions = list;
    get("versions").replaceChildren(...versions.map((v,i)=>new Option(v.name,i)));
    results.hidden = !list.length;
    displayVersion(0);
  }
  function useLoop() {
    const clip = clipBank[Number(get("loop-source").value)];
    if (clip) showVersions([{...clip,repeat:true}]);
  }
  // Keep the main window and timeline still when a background take arrives.
  function revealResults() {
    if (panel.hidden || results.hidden || !candidate) return;
    const bottom = get("apply").getBoundingClientRect().bottom + 12;
    const overflow = bottom - panel.getBoundingClientRect().bottom;
    if (overflow > 0) panel.scrollTop += Math.ceil(overflow);
  }
  function open() {
    try {
      options.beforeFill?.();
      if (!target || (!running && !music.length && !candidate)) capture();
      else if (!running && mode==="loop") capture();
      panel.hidden = false;
      get("fill").setAttribute("aria-expanded","true");
      check();
      revealResults();
    } catch (e) { message(e.message,true); }
  }
  function close() {
    stop();
    panel.hidden = true;
    get("fill").setAttribute("aria-expanded","false");
    check();
  }
  function work(fn) {
    if (running) return;
    if (session().blocked) return display("Finish recording or opening the project first.",true);
    stop();
    running = true;
    onState();
    const controller = active = new AbortController();
    check();
    Promise.resolve().then(()=>fn(controller.signal)).catch(error).finally(()=>{
      if (active !== controller) return;
      running = false;
      onState();
      check();
      revealResults();
    });
  }
  async function media(file, name, signal, start=0, end=null) {
    const {blob,meta} = await importAudio(file,()=>playing.context(),signal);
    const first = Math.round(start*meta.rate);
    const last = end===null ? meta.frames : Math.round(end*meta.rate);
    if (first < 0 || last<=first || last>meta.frames)
      throw Error("This take is shorter than the selected passage.");
    const peaks = await peakEnvelope(blob,meta,signal);
    return {blob,meta,name,first,last,peaks};
  }
  async function choose(index,signal) {
    const take = music[index];
    display("Loading "+take.label+"…");
    const result = await media(await take.load(),take.label,signal,take.start,take.end);
    signal.throwIfAborted();
    versions[index] = result;
    displayVersion(index);
    results.hidden = false;
    display("Compare the original and the new take before applying.");
  }
  async function create(signal) {
    const track = session().tracks.find(t=>t.id===target.id);
    if (!sameRegion(track,target)) throw Error("The track changed. Select it again.");
    const ctx = contextPlan(track,target);
    const settings = {prompt:get("prompt").value.trim(),key:get("key").value.trim() || "C major",
      takes:Number(get("takes").value),bpm:target.bpm,meter:target.meter,
      start:ctx.start,end:ctx.end};
    display("Preparing audio…");
    const reference = await mixdown(ctx.plan,0,ctx.length,
      p=>display("Preparing audio · "+Math.round(100*p)+"%"),signal);
    const list = await options.fill(reference,settings,display,signal);
    music = list.map(take=>({...take,start:ctx.start,end:ctx.end}));
    get("versions").replaceChildren(...music.map((t,i)=>new Option(t.label,i)));
    versions = [];
    candidate = null;
    await choose(0,signal);
  }
  function edited() {
    const s = session();
    if (s.blocked) throw Error("Finish the current edit or recording first.");
    const src = s.tracks.find(t=>t.id===target.id);
    if (!sameRegion(src,target)) throw Error("The track changed. Select it again.");
    const [track] = cloneTracks([src]);
    const clip = (candidate.repeat ? repeatRegion : replaceRegion)(track,target,candidate);
    const tracks = s.tracks.map(t=>t===src ? track : t);
    if (tracks.reduce((n,t)=>n+t.clips.length,0)>256) throw Error("Choose a shorter loop. Projects support 256 regions.");
    return {tracks,clip};
  }
  function listen(dry) {
    try {
      const was = playing.playing && original===dry;
      stop();
      if (was) return;
      const {tracks} = edited();
      pause();
      original = dry;
      // Give both takes the same lead-in, mix and listening interval.
      audition = flatten(dry ? session().tracks : tracks);
      const from = Math.max(0,target.from-.35);
      playing.range = {from,to:target.to+.35};
      playing.cursor = from;
      playing.play().catch(error);
    } catch (e) { error(e); }
  }
  get("apply").onclick = () => {
    try {
      const {tracks,clip} = edited();
      close();
      commit(tracks,clip.id,{from:target.from,to:target.to});
      target = candidate = null;
      music = versions = clipBank = [];
      check();
      message("Region applied · Undo to restore the previous edit.");
    } catch (e) { error(e); }
  };
  get("original").onclick = ()=>listen(true);
  get("preview").onclick = ()=>listen(false);
  get("versions").onchange = e=> {
    const i = Number(e.target.value);
    if (versions[i]) displayVersion(i);
    else { candidate = null; work(signal=>choose(i,signal)); }
  };
  get("create").onclick = ()=>work(create);
  get("pick-take").onclick = ()=>get("region-file").click();
  get("region-file").onchange = e=>{
    const file = e.target.files[0];
    e.target.value = "";
    if (file) work(async signal=>{
      display("Opening "+file.name);
      showVersions([await media(file,file.name,signal)]);
      display("Compare this take with the original.");
    });
  };
  get("loop-source").onchange = useLoop;
  get("prompt").oninput = check;
  get("retarget").onclick = ()=>{try { capture(); } catch(e) { error(e); }};
  for (const m of modes) get("mode-"+m).onclick = ()=>{
    if (m===mode) return;
    change(m);
    if (m==="ai" && music.length) {
      get("versions").replaceChildren(...music.map((t,i)=>new Option(t.label,i)));
      work(signal=>choose(0,signal));
    }
  };
  get("close-fill").onclick = close;
  get("fill").onclick = ()=>panel.hidden ? open() : close();
  get("fill").setAttribute("aria-expanded","false");
  panel.addEventListener("keydown",e=>{
    if (e.key==="Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  });
  function reset() {
    close();
    target = candidate = null;
    music = versions = clipBank = [];
    get("prompt").value = "";
    check();
  }
  return {close,stop,check,reset,busy:()=>running,isOpen:()=>!panel.hidden};
}

import { arrangementTransfer, copyVocalLinks, readTransfer } from "./transfer.js";
import { stemPicker, splitChannel, stemTracks, takeTracks, takeWidth, sameMedia } from "./channel-stems.js";
import { regionPanel } from "./region-panel.js";
import { importAudio, peakEnvelope, mixdown, endTime, clamp } from "./media.js";
import { Transport } from "./transport.js";
import { recorder } from "./recorder.js";
import { bindTimelineZoom } from "./timeline-zoom.js";
import { newTrack, splitClip, flatten, cloneTracks, duplicateTrack, channelPlan, packArrangement, unpackArrangement } from "./arrangement.js";
import { createView, createTrackMenu, palette, stamp, span, ticks, waveform } from "./arranger-view.js";

const element = (cls, parent, tag = "div") => {
  const child = document.createElement(tag);
  child.className = cls;
  parent.append(child);
  return child;
};
const pressed = (b, v) => b.setAttribute("aria-pressed", String(!!v));
const titleFor = file => file.name.replace(/\.[^.]+$/, "") || file.name;
// Limit each part by Unicode code point to stay within the native 235-byte
// file name limit, including the track number and extension.
const safeName = (s,size) => Array.from(s.replace(/[\\/:*?"<>|\p{Cc}\p{Cs}]/gu,"-")
  .replace(/^[. ]+/,"")).slice(0,size).join("").trimEnd();
const hint = "Drag clips to move · Drag edges to trim · Shift + drag to select · F to fill · Pinch to zoom";
const limit = 256;

export function createArranger(root, options) {
  const { $, get, playIcon } = createView(root, options);
  const scroll = $(".daw-scroll"), content = $(".daw-content"), ruler = $(".daw-ruler");
  const lanes = $(".daw-lanes"), head = $(".daw-playhead"), range = $(".daw-range");
  const output = [...root.querySelectorAll(".daw-master i")], status = $(".daw-status");
  let tracks = [], selected, bpm = 120, meter = 4, title = get("title").value;
  let plan = [], length = 0, extent = 16, drawId = 0, drag, playing, job;
  let version = 0, serial = 0, saved = 0, session = 0, placing = 0;
  let takeQueue = Promise.resolve();
  const hasTake = path => tracks.some(t=>t.takePath === path);
  const undo = [], redo = [], clips = new Map(), strips = new Map();
  const trackMenu = createTrackMenu(root,canEditTrack,editTrack,!!options.send);
  const beat = () => 60/bpm * (meter === 6 ? .5 : 1);
  const snap = t => {
    const v = get("snap").value;
    const step = beat() * (v === "bar" ? meter : Number(v));
    return step ? Math.round(t/step)*step : t;
  };
  function say(message, error = false) {
    status.textContent = status.title = message;
    status.classList.toggle("error", !!error);
  }
  const fail = err => say(err.message || String(err), true);
  let fill, rangeMode = false;
  const transport = new Transport(() => plan, update, fail);
  const zoom = bindTimelineZoom({
    timeline: scroll, transport, duration: () => extent, queue, cancelDrag,
    ruler, content, menu: get("zoom"), zoomRange: get("focus"),
  });
  let recordStart = 0;
  const recording = recorder({
    button: get("record"), other: null, report: say,
    busy: () => !!job || !!fill?.busy(),
    pause: () => { trackMenu.close(); fill?.stop(); transport.pause(); recordStart = transport.position; },
    onTake: file => addFiles([file], recordStart),
  });
  const unsaved = () => saved !== version && !!tracks.length;
  const busy = () => !!placing || recording() || !!job || unsaved() || fill.busy();
  const snapshot = () => ({tracks:cloneTracks(tracks), selected, bpm, meter, title, version});
  function mark(prev = snapshot()) {
    undo.push(prev);
    if (undo.length > 50) undo.shift();
    redo.length = 0;
    version = ++serial;
    state();
  }
  function history(from,to) {
    if (!from.length || drag || job?.opening) return;
    to.push(snapshot());
    ({tracks, selected, title, bpm, meter, version} = from.pop());
    render();
  }
  function state() {
    get("undo").disabled = !undo.length;
    get("redo").disabled = !redo.length;
    get("title").classList.toggle("changed",unsaved());
    get("title").title = unsaved() ? "Unsaved arrangement" : "Arrangement name";
    for (const name of ["open","add","import","copy","save","export"]) {
      const node = get(name);
      if (node) node.disabled = !!job || (["save","export"].includes(name) && !length);
    }
    get("record").disabled = !!job || fill?.busy();
    get("open").disabled = !!job || fill?.busy() || recording();
    get("cancel").hidden = !job || !!job.writing;
  }
  function select(id) {
    selected = id;
    for (const [key, {node}] of clips) node.classList.toggle("is-selected", id === key);
    for (const [t, strip] of strips) strip.classList.toggle("is-current", t === clips.get(id)?.track);
    get("duplicate").disabled = !clips.has(id) || plan.length >= limit;
    get("delete").disabled = !clips.has(id);
    get("fill").disabled = !clips.has(id);
    fill?.check();
    update();
  }
  // The timeline uses a bar-aligned right margin. Playback and WAV export
  // always stop at the last actual frame, never at the end of the grid.
  function render(keepPlayback = false) {
    trackMenu.close();
    cancelDrag();
    fill?.stop();
    if (transport.playing && !keepPlayback) transport.pause();
    plan = flatten(tracks);
    if (keepPlayback) transport.syncTracks();
    length = endTime(plan);
    const bar = meter*beat();
    extent = Math.max(4, Math.ceil(length/bar + .25))*bar;
    if (transport.range?.to > length) transport.range = null;
    transport.cursor = Math.min(transport.cursor,length);
    get("title").value = title;
    get("bpm").value = bpm;
    get("meter").value = meter;
    get("count").textContent = tracks.length ? tracks.length + (tracks.length === 1 ? " track" : " tracks") : "Tracks";
    $(".daw-empty").hidden = !!tracks.length;
    root.classList.toggle("is-empty",!tracks.length);
    lanes.replaceChildren();
    clips.clear();
    strips.clear();
    tracks.forEach(makeTrack);
    if (!length) zoom.reset();
    for (const key of ["play","loop","stop","home","zoom"]) get(key).disabled = !length;
    if (!job && !recording()) say(length ? hint : "Local audio  ·  24-bit stereo export  ·  44.1 kHz");
    select(clips.has(selected) ? selected : clips.keys().next().value);
    state();
    queue();
  }
  function syncMix() {
    plan = flatten(tracks);
    transport.levels();
    const solo = tracks.some(t=>t.solo);
    for (const [t,strip] of strips) {
      strip.classList.toggle("is-muted", t.mute || (solo && !t.solo));
      for (const key of ["mute","solo"]) pressed(strip.querySelector("[data-"+key+"]"), t[key]);
    }
  }
  function canEditTrack(t,action) {
    const index = tracks.indexOf(t);
    if (index < 0 || drag || job?.opening || recording()) return false;
    switch (action) {
      case "up": return index > 0;
      case "down": return index < tracks.length - 1;
      case "duplicate": return tracks.length < limit && plan.length + t.clips.length <= limit;
      case "replace-vocal":
      case "send": return !job && !!options.send && !!t.clips.length;
      case "send-all": return !job && !!options.send && !!plan.length;
      case "stems": return !job && !!options.separate && !!t.clips.length;
      case "export": return !job && !!t.clips.length;
      default: return true;
    }
  }
  function editTrack(t,action) {
    if (action === "send" || action === "send-all" || action === "replace-vocal") {
      const sources = action==="send-all" ? tracks.filter(x=>x.clips.length) : [t];
      return run("Copying to editor…",async signal=>{
        const file = await arrangementTransfer(sources,signal,
          (name,n)=>say("Preparing "+name+" · "+Math.round(n*100)+"%"));
        await options.send(file,signal,action==="replace-vocal" ? action : undefined);
        return "Copied "+sources.length+(sources.length===1?" track":" tracks")+" to editor.";
      });
    }
    if (action === "export") return save(true,t);
    if (action === "stems") {
      fill.close();
      options.beforeFill?.();
      return stemPicker(root,t,options.fullStems !== false,(settings,count)=>separateTrack(t,settings,count));
    }
    if (action === "rename") {
      const field = strips.get(t).querySelector(".daw-name");
      field.readOnly = false;
      field.focus({preventScroll:true});
      field.select();
      return;
    }
    const index = tracks.indexOf(t);
    const active = t.clips.findIndex(c=>c.id === selected);
    let target = t;
    mark();
    if (action === "duplicate") {
      target = duplicateTrack(t);
      tracks.splice(index + 1,0,target);
      selected = target.clips[Math.max(0,active)]?.id;
    } else if (action === "remove") {
      tracks.splice(index,1);
      target = tracks[index] || tracks[index - 1];
      if (active >= 0) selected = target?.clips[0]?.id;
    } else {
      const at = index + (action === "up" ? -1 : 1);
      [tracks[at],tracks[index]] = [t,tracks[at]];
      if (active < 0) selected = t.clips[0]?.id;
    }
    render();
    if (action === "remove" && !job) say("Removed " + t.name + " · Undo to restore this track.");
    const row = strips.get(target);
    if (!row) return get("undo").focus({preventScroll:true});
    // Reveal the moved strip vertically without changing the horizontal zoom.
    reveal(target);
    row.querySelector("[data-track-menu]").focus({preventScroll:true});
  }
  function separateTrack(source,settings,count) {
    if (!canEditTrack(source,"stems")) return say("Select this channel again.",true);
    if (plan.length+count>limit || tracks.length+count>limit)
      return say("A project supports up to 256 tracks and regions.",true);
    const before = source.clips.map(c=>({...c}));
    return run("Preparing "+source.name+"…",async signal=>{
      const progress = (message,n)=>say(message+(Number.isFinite(n)?" · "+Math.round(n*100)+"%":""));
      const layers = await splitChannel(source,settings,options.separate,progress,signal);
      signal.throwIfAborted();
      const index = tracks.findIndex(t=>t.id===source.id), t = tracks[index];
      if (drag || !sameMedia(before,t))
        throw Error("The channel changed during separation. Run it again on the current audio.");
      if (layers.length!==count || plan.length+count>limit || tracks.length+count>limit)
        throw Error("Could not add all stems. The source is unchanged.");
      const next = stemTracks(t,layers);
      mark();
      t.mute = true;
      t.solo = false;
      tracks.splice(index+1,0,...next);
      selected = next[0].clips[0].id;
      render(true);
      reveal(next[0]);
      return "Added "+layers.map(x=>x.name).join(", ")+" · Original muted · Undo to restore";
    });
  }
  function reveal(track) {
    const row = strips.get(track);
    if (!row || !scroll.clientHeight) return;
    const box = scroll.getBoundingClientRect(), r = row.getBoundingClientRect();
    const top = box.top + $(".daw-axis").offsetHeight;
    if (r.top < top) scroll.scrollTop -= top - r.top;
    else if (r.bottom > box.top + scroll.clientHeight)
      scroll.scrollTop += r.bottom - box.top - scroll.clientHeight;
  }
  function makeTrack(t,i) {
    const row = element("daw-track",lanes), color = palette[t.color];
    row.dataset.track = t.id;
    row.style.setProperty("--color",color);
    row.classList.toggle("is-muted",t.mute || (tracks.some(v=>v.solo) && !t.solo));
    strips.set(t,row);
    const strip = element("laneHead daw-strip",row);
    const top = element("daw-channel",strip);
    element("daw-index",top,"span").textContent = String(i+1).padStart(2,"0");
    const name = element("daw-name",top,"input");
    name.value = name.title = t.name;
    name.maxLength = 100;
    name.setAttribute("aria-label","Track "+(i+1)+" name");
    name.onchange = () => {
      const value = name.value.trim() || t.name;
      name.value = value;
      if (t.name === value) return;
      mark();
      name.title = t.name = value;
      menu.setAttribute("aria-label","Track actions for " + value);
    };
    name.onkeydown = e => {
      if (e.isComposing || !["Enter","Escape"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") name.value = t.name;
      else name.onchange();
      name.blur();
      menu.focus({preventScroll:true});
    };
    for (const key of ["mute","solo"]) {
      const b = element("daw-switch",top,"button");
      b.dataset[key] = "";
      b.type = "button";
      b.textContent = key[0].toUpperCase();
      b.title = key === "mute" ? "Mute track" : "Solo track";
      b.setAttribute("aria-label",b.title);
      pressed(b,t[key]);
      b.onclick = () => { mark(); t[key] = !t[key]; syncMix(); };
    }
    const menu = trackMenu.attach(strip,t);
    for (const key of ["gain","pan"]) {
      const group = element("daw-fader",strip,"label"), pan = key === "pan";
      element("",group,"span").textContent = pan ? "Pan" : "Vol";
      const input = element("",group,"input");
      Object.assign(input,{type:"range", min:pan?-1:-60, max:pan?1:12, step:pan ? .01 : .5, value:t[key]});
      input.title = pan ? "Stereo balance" : "Channel gain";
      const value = element("",group,"output");
      const show = () => value.textContent = pan ? (t.pan ? (t.pan<0?"L ":"R ")+Math.round(Math.abs(t.pan)*100) : "C") : t.gain.toFixed(1)+" dB";
      let moving = false;
      input.oninput = () => {
        if (!moving) mark();
        moving = true;
        t[key] = Number(input.value);
        show();
        syncMix();
      };
      input.onchange = () => moving = false;
      input.ondblclick = () => { input.value = 0; input.oninput(); moving = false; };
      show();
    }
    const body = element("daw-body",row);
    for (const clip of t.clips) {
      const node = element("daw-clip",body);
      node.dataset.clip = clip.id;
      const label = element("",node,"span");
      label.textContent = clip.name;
      const canvas = element("",node,"canvas");
      for (const edge of ["left","right"]) element("daw-edge",node,"i").dataset.trim = edge;
      clips.set(clip.id,{clip,track:t,node,color,canvas});
      place(node,clip);
    }
  }
  function place(node,c) {
    node.style.left = c.start/extent*100+"%";
    node.style.width = span(c)/extent*100+"%";
    node.title = c.name+" · "+stamp(c.start)+" – "+stamp(c.start+span(c));
  }
  function update() {
    const pos = transport.position, beatIndex = Math.floor(pos/beat()+1e-8);
    get("clock").textContent = stamp(pos);
    get("position").textContent = `Bar ${Math.floor(beatIndex/meter)+1} · Beat ${beatIndex%meter+1}`;
    head.style.left = `calc(var(--strip) + (100% - var(--strip)) * ${pos/extent})`;
    if (playing !== !!transport.playing) {
      playing = !!transport.playing;
      const play = get("play");
      pressed(play,playing);
      play.innerHTML = playIcon(playing);
      play.setAttribute("aria-label",playing ? "Pause" : "Play");
    }
    for (const [i,bar] of output.entries()) {
      const peak = playing ? transport.meters?.[i]() || 0 : 0;
      bar.style.transform = "scaleX("+clamp(1+Math.log10(peak || .0001)/3,0,1)+")";
      bar.classList.toggle("over",peak>1);
    }
    const clip = clips.get(selected)?.clip;
    get("split").disabled = !clip || plan.length >= limit || pos<=clip.start || pos>=clip.start+span(clip);
    const r = transport.range;
    get("focus").disabled = !r;
    get("clear").hidden = !r;
    if (r) {
      const description = stamp(r.from)+" – "+stamp(r.to);
      if (get("clear").title !== description) {
        get("clear").title = description;
        range.firstChild.textContent = (r.to-r.from).toFixed(2)+" s";
      }
    }
    range.hidden = !r;
    if (r) {
      range.style.left = `calc(var(--strip) + (100% - var(--strip)) * ${r.from/extent})`;
      range.style.width = `calc((100% - var(--strip)) * ${(r.to-r.from)/extent})`;
    }
  }
  function queue() {
    if (drawId) return;
    drawId = requestAnimationFrame(() => {
      drawId = 0;
      if (!scroll.clientWidth) return;
      zoom.flush();
      const view = scroll.getBoundingClientRect();
      ticks(ruler,$(".daw-grid"),extent,beat(),meter,view);
      for (const {clip,color,canvas} of clips.values()) waveform(canvas,clip,color,view);
      update();
    });
  }
  new ResizeObserver(queue).observe(scroll);
  scroll.addEventListener("scroll",()=>{ trackMenu.scroll(scroll); queue(); },{passive:true});

  function cancelDrag() {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.item) {
      Object.assign(d.item.clip,d.before);
      place(d.item.node,d.item.clip);
      d.item.node.classList.remove("dragging");
    }
    transport.range = d.range;
    queue();
  }
  function setRangeMode(value) {
    rangeMode = value;
    pressed(get("rangeTool"),value);
    scroll.classList.toggle("draw-region",value);
  }
  setRangeMode(false);
  get("rangeTool").onclick = ()=>setRangeMode(!rangeMode);
  const timeAt = x => {
    const rect = ruler.getBoundingClientRect();
    return clamp(snap((x-rect.left)*extent/rect.width),0,length);
  };
  scroll.addEventListener("pointerdown",e => {
    if (e.button || !length || drag || job?.opening || !e.target.closest(".daw-ruler,.daw-body")) return;
    const region = clips.get(e.target.closest(".daw-clip")?.dataset.clip);
    const item = (rangeMode || e.shiftKey) ? null : region;
    const lane = e.target.closest(".daw-track")?.dataset.track;
    const channel = tracks.find(t=>t.id===lane);
    const target = region?.clip.id || (channel && channel!==clips.get(selected)?.track ? channel.clips[0]?.id : null);
    drag = {item,target, id:e.pointerId, x:e.clientX, time:timeAt(e.clientX),
      width:ruler.getBoundingClientRect().width, edge:e.target.dataset.trim,
      before:item ? {...item.clip} : null, range:transport.range};
    scroll.setPointerCapture(e.pointerId);
    scroll.focus({preventScroll:true});
  });
  scroll.addEventListener("pointermove",e => {
    const d = drag;
    if (!d || e.pointerId!==d.id) return;
    if (!d.moved && Math.abs(e.clientX-d.x)<4) return;
    if (!d.moved) {
      d.moved = true;
      transport.pause();
      d.prev = snapshot();
    }
    if (!d.item) {
      const end = timeAt(e.clientX);
      transport.range = {from:Math.min(d.time,end),to:Math.max(d.time,end)};
      update();
      return;
    }
    const {clip:c,node,track} = d.item, o = d.before;
    const dt = (e.clientX-d.x)*extent/d.width;
    const rate = c.meta.rate, min = Math.min(o.last-o.first, Math.ceil(rate*.01));
    const others = track.clips.filter(v => v!==c);
    const left = Math.max(0,...others.filter(v=>v.start<o.start).map(v=>v.start+span(v)));
    const right = Math.min(...others.filter(v=>v.start>o.start).map(v=>v.start));
    if (d.edge === "left") {
      const delta = clamp(Math.round((snap(o.start+dt)-o.start)*rate),
        Math.max(-o.first,Math.ceil((left-o.start)*rate-1e-6)), o.last-o.first-min);
      c.first = o.first+delta;
      c.start = Math.max(0,o.start+delta/rate);
    } else if (d.edge === "right") {
      const end = Math.min(right,snap(o.start+span(o)+dt));
      c.last = clamp(o.first+Math.round((end-o.start)*rate),o.first+min,c.meta.frames);
    } else c.start = clamp(snap(o.start+dt),left,Math.min(86400,right-span(o)));
    node.classList.add("dragging");
    place(node,c);
    queue();
  });
  scroll.addEventListener("pointerup",e => {
    const d = drag;
    if (!d || e.pointerId!==d.id) return;
    drag = null;
    if (d.target) select(d.target);
    else if (!d.moved) {
      // A seek on the ruler should still allow Split anywhere in the
      // current channel, including a different region after the first cut.
      const track = clips.get(selected)?.track;
      const at = track?.clips.find(c => d.time>=c.start && d.time<c.start+span(c));
      if (at) select(at.id);
    }
    if (d.moved && d.item) {
      mark(d.prev);
      render();
      return;
    }
    if (d.moved && transport.range && transport.range.to-transport.range.from >= .02) {
      transport.seek(transport.range.from).catch(fail);
      return;
    }
    transport.range = null;
    transport.seek(d.time).catch(fail);
  });
  scroll.addEventListener("pointercancel",cancelDrag);
  window.addEventListener("blur",cancelDrag);
  function edit(action) {
    const item = clips.get(selected);
    if (!item || drag) return;
    const {track,clip} = item, before = snapshot();
    if (action === "split") {
      const right = splitClip(track,clip,transport.position);
      if (!right) return;
      selected = right.id;
    } else if (action === "duplicate") {
      const start = Math.max(...track.clips.map(c=>c.start+span(c)));
      if (start>86400) return say("The new region would start after 24 hours.",true);
      selected = crypto.randomUUID();
      track.clips.push({...clip,id:selected,start});
    } else {
      track.clips = track.clips.filter(c=>c!==clip);
      if (!track.clips.length) tracks = tracks.filter(t=>t!==track);
      selected = track.clips[0]?.id;
    }
    mark(before);
    render();
  }
  for (const action of ["split","duplicate","delete"]) get(action).onclick = () => edit(action);
  get("undo").onclick = () => history(undo,redo);
  get("redo").onclick = () => history(redo,undo);
  get("clear").onclick = () => { transport.pause(); transport.range = null; update(); };
  get("play").onclick = () => {
    if (recording()) return;
    fill.stop();
    if (transport.playing) transport.pause();
    else transport.play().catch(fail);
  };
  get("stop").onclick = () => { fill.stop(); transport.pause(true); };
  get("home").onclick = () => transport.seek(transport.range?.from || 0).catch(fail);
  get("loop").onclick = () => {
    const resume = transport.playing;
    if (resume) transport.pause();
    transport.loop = !transport.loop;
    pressed(get("loop"),transport.loop);
    if (resume) transport.play().catch(fail);
  };
  pressed(get("loop"),false);
  get("title").onchange = () => {
    mark();
    title = get("title").value = get("title").value.trim() || "Untitled arrangement";
  };
  get("bpm").onchange = get("meter").onchange = () => {
    mark();
    bpm = clamp(Math.round(get("bpm").valueAsNumber || bpm),30,300);
    meter = Number(get("meter").value);
    render();
  };

  async function run(label, action, opening = false, propagate = false) {
    if (job || recording()) return say("Finish or cancel the current operation first.",true);
    trackMenu.close();
    const controller = new AbortController();
    job = {controller, opening};
    if (opening) {
      transport.pause();
      $(".daw-transport").inert = $(".daw-edit").inert = scroll.inert = get("title").inert = true;
    }
    state();
    say(label);
    try {
      say(await action(controller.signal));
    } catch (e) {
      if (controller.signal.aborted) say("Cancelled");
      else fail(e);
      if (propagate) throw e;
    } finally {
      if (opening) $(".daw-transport").inert = $(".daw-edit").inert = scroll.inert = get("title").inert = false;
      job = null;
      state();
    }
  }
  get("cancel").onclick = () => job?.controller.abort();
  function add(newTracks, keepPlayback = false) {
    if (!newTracks.length) throw Error("No tracks to import.");
    if (plan.length+newTracks.length > limit) throw Error("A project supports up to 256 regions.");
    mark();
    tracks.push(...newTracks);
    if (!fill.isOpen()) selected = newTracks[0].clips[0].id;
    render(keepPlayback);
    return newTracks.length+" added  ·  "+hint;
  }
  // Renders may complete while an import, separation, recording or another
  // take batch is active. Serialize only insertion, never native generation.
  function addTakes(items, stillCurrent, { linked = false } = {}) {
    placing++;
    const batch = takeQueue.then(async ()=>{
      const verify = ()=>{
        if (!stillCurrent()) throw Error("The arrangement changed. Nothing was added.");
      };
      while (job || recording() || drag) {
        verify();
        await new Promise(resolve=>setTimeout(resolve,150));
      }
      verify();
      const unique = [...new Map(items.map(item=>[item.key || item.path,item])).values()];
      // A fixed seed can return the same guide with a different set of
      // instruments. Check every requested file, including on the final commit.
      const missing = item=>{
        const count=takeWidth(item.outputMode,item.layers);
        if (item.outputMode!=="layers") return hasTake(item.key || item.path) ? 0 : count;
        return Number(!hasTake(item.path))+item.layers.filter(part=>!hasTake(part.path)).length;
      };
      const fresh = unique.filter(missing);
      if (!fresh.length) return 0;
      const width = fresh.reduce((n,item)=>n+missing(item),0);
      if (Math.max(tracks.length,plan.length)+width>limit)
        throw Error("Not enough space for all takes and stems (256 tracks and regions maximum).");
      let added = 0;
      await run("Adding music…",async signal=>{
        const ready = [];
        let color = tracks.length;
        for (const item of fresh) {
          verify();
          const progress = (message,n)=>say(item.name+" · "+message+(Number.isFinite(n)?" · "+Math.round(n*100)+"%":""));
          const file = await item.load(signal);
          const {blob,meta} = await importAudio(file,()=>transport.context(),signal);
          const peaks = await peakEnvelope(blob,meta,signal,null,null,n=>progress("Reading",n));
          verify();
          const gain = clamp(Number(item.gain)||0,-60,12);
          const t = newTrack({blob,meta,peaks,name:item.name,gain,vocalMix:item.vocalMix},color);
          t.takePath = item.key || item.path;
          t.takeSource = item.path; // Session only. Never include a local path in the saved project.
          try {
            let group;
            if (item.outputMode==="layers") {
              group=[{...t,mute:true,solo:false}];
              for (const part of item.layers) {
                if (hasTake(part.path)) continue;
                verify();
                signal.throwIfAborted();
                progress("Loading "+part.name);
                const layer=await importAudio(await part.load(signal),()=>transport.context(),signal);
                if (Math.abs(layer.meta.frames/layer.meta.rate - meta.frames/meta.rate)>1/meta.rate)
                  throw Error("An instrument has a different duration from its guide.");
                const peaks=await peakEnvelope(layer.blob,layer.meta,signal);
                const channel=newTrack({...layer,peaks,name:part.name,gain:-3},color+group.length);
                channel.takePath=part.path;
                group.push(channel);
              }
            } else group = await takeTracks(t,item.outputMode,options,progress,signal);
            ready.push(group);
            color += group.length;
          } catch (error) {
            signal.throwIfAborted();
            throw Error(item.name+" · "+error.message+" No tracks added. Check Latest takes.");
          }
        }
        while (drag) {
          signal.throwIfAborted();
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        verify();
        signal.throwIfAborted();
        const next = ready.flatMap((group,i)=>{
          const item=fresh[i];
          const prior=tracks.find(t=>t.takePath===(item.key || item.path));
          if (prior && item.outputMode!=="layers") return [];
          const alternate=tracks.some(t=>t.takeSource===item.path && t.takePath!==(item.key || item.path));
          // A linked vocal and backing play together. Alternate performances
          // of the same take still start muted.
          if ((!linked && item!==unique[0]) || alternate || (prior && !prior.mute))
            for (const t of group) t.mute=true;
          return group.filter(t=>!t.takePath || !hasTake(t.takePath));
        });
        if (!next.length) return "Music already in the arrangement.";
        if (tracks.length+next.length>limit) throw Error("A project supports up to 256 tracks.");
        add(next, true);
        added = next.length;
        reveal(next[0]);
        if (linked) return "Vocal and backing ready · Undo to remove the new tracks";
        if (width>fresh.length) return "Added "+added+" tracks · Original mixes muted · Undo to remove";
        return added===1 ? "Added "+next[0].name : "Added "+added+" tracks · Alternative takes muted";
      },false,true);
      return added;
    }).finally(()=>{placing--;});
    takeQueue = batch.catch(()=>{});
    return batch;
  }
  async function addFiles(files,start = 0) {
    if (!files.length) return;
    if (files.some(f=>/\.vmap$/i.test(f.name))) {
      if (files.length === 1) return open(files[0]);
      return say("Open one project at a time.",true);
    }
    return run("Reading audio…",async signal => {
      if (plan.length+files.length > limit) throw Error("A project supports up to 256 regions.");
      const next = [];
      for (const file of files) {
        say("Reading "+file.name);
        const {blob,meta} = await importAudio(file,()=>transport.context(),signal);
        const peaks = await peakEnvelope(blob,meta,signal,null,null,n=>say(file.name+" · "+Math.round(n*100)+"%"));
        signal.throwIfAborted();
        next.push(newTrack({blob,meta,peaks,name:titleFor(file),start},tracks.length+next.length));
      }
      return add(next);
    });
  }
  function open(file) {
    if (fill.busy()) return say("Finish or cancel the pending region edit before opening a project.",true);
    if (!file || (unsaved() && !confirm("Discard unsaved arrangement edits and open a different project?"))) return;
    return run("Opening project…",async signal => {
      const next = await unpackArrangement(file,signal);
      signal.throwIfAborted();
      fill.reset();
      session++;
      ({tracks,title,bpm,meter} = next);
      version = saved = ++serial;
      undo.length = redo.length = 0;
      transport.range = null;
      transport.pause(true);
      zoom.reset();
      render();
      return "Opened "+file.name;
    },true);
  }
  function save(mix,channel) {
    if (!length || drag) return;
    const revision = version, name = safeName(title,channel ? 26 : 52) || "Arrangement";
    const suffix = channel
      ? "-" + String(tracks.indexOf(channel)+1).padStart(2,"0") + "-" + (safeName(channel.name,26) || "Track") + ".wav"
      : mix ? "-mix.wav" : ".vmap";
    const sources = channel ? channelPlan(channel) : plan, duration = length;
    return run(mix ? "Mixing…" : "Saving…",async signal => {
      const blob = mix ? await mixdown(sources,0,duration,n=>say("Mixing · "+Math.round(n*100)+"%"),signal)
        : packArrangement(tracks,{title,bpm,meter},signal);
      signal.throwIfAborted();
      job.writing = true;
      state();
      const file = await options.save(blob,name+suffix);
      if (!mix && file) saved = revision;
      return file ? "Saved "+file : "Download requested. Check your downloads.";
    });
  }
  get("save").onclick = () => save(false);
  get("export").onclick = () => save(true);
  get("open").onclick = () => get("project").click();
  get("project").onchange = e => { open(e.target.files[0]); e.target.value = ""; };
  get("import").onclick = get("add").onclick = () => get("files").click();
  get("files").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
  // The standalone editor can share immutable blobs and peak maps.
  // Electron validates the complete snapshot before a single undo point.
  async function receive(source,external) {
    if (drag || job || recording()) throw Error("Finish the current operation in Music production first.");
    return run("Copying editor tracks…",async local=>{
      const signal = external ? AbortSignal.any([local,external]) : local;
      const incoming = Array.isArray(source) ? copyVocalLinks(source) : await readTransfer(source,signal,
        limit - Math.max(tracks.length,plan.length),
        (name,n)=>say("Reading "+name+" · "+Math.round(n*100)+"%"));
      signal.throwIfAborted();
      if (drag) throw Error("Finish moving the region and try again.");
      if (tracks.length+incoming.length>limit) throw Error("A project supports up to 256 tracks.");
      const next = incoming.map(t=>newTrack(t,t.color));
      add(next,true);
      reveal(next[0]);
      return "Copied "+next.length+(next.length===1?" track":" tracks")+" from editor.";
    },false,true);
  }
  if (options.copy) get("copy").onclick = () => receive(options.copy()).catch(fail);
  fill = regionPanel({
    root, get, options, message:say, pause:()=>transport.pause(), onState:state,
    session:()=>({tracks,item:clips.get(selected),range:transport.range,bpm,meter,
      blocked:!!(drag || recording() || job?.opening)}),
    commit(next,id,r) {
      transport.pause();
      mark();
      tracks = next;
      selected = id;
      transport.range = r;
      transport.cursor = r.from;
      render();
    },
  });
  if (options.tools) get("tools").onclick = options.tools;
  if (options.close) get("close").onclick = options.close;
  // Keep the ruler drag and the first finger of a pinch transactional even
  // if the renderer loses capture before the pointer-up event arrives.
  scroll.addEventListener("lostpointercapture",e => {
    if (drag?.id === e.pointerId) cancelDrag();
  });
  root.ondragover = e => { e.preventDefault(); root.classList.add("dropping"); };
  root.ondragleave = e => { if (!root.contains(e.relatedTarget)) root.classList.remove("dropping"); };
  root.ondrop = e => {
    e.preventDefault();
    root.classList.remove("dropping");
    addFiles([...e.dataTransfer.files]);
  };
  document.addEventListener("keydown", e => {
    if (!root.getClientRects().length || root.querySelector(".daw-stems[open]") || e.target.closest("input,textarea,select,summary,[contenteditable=true]") ||
        e.altKey || job?.opening || (options.blockKeys?.())) return;
    const key = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey;
    if (key==="escape" && fill.isOpen()) {
      e.preventDefault();
      fill.close();
      return;
    }
    const action = mod ? ({z:e.shiftKey?"redo":"undo", s:"save",d:"duplicate"})[key]
      : ({s:"split",l:"loop",f:"fill",r:"rangeTool"," ":"play",home:"home",delete:"delete",backspace:"delete",escape:"clear"})[key];
    if (!action || (key===" " && e.target.matches("button:focus-visible")) ||
        (action==="clear" && !transport.range)) return;
    e.preventDefault();
    if (key==="escape") e.stopPropagation();
    get(action).click();
  });
  render();
  return { busy, recording, receive, addFiles, addTakes, hasTake, sessionId:()=>session, refresh:queue, closeFill:fill.close,
    pause:()=>{ trackMenu.close(); fill.stop(); transport.pause(); }, toolsButton:get("tools") };
}

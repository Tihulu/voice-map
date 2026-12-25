import { arrangementTransfer, readTransfer } from "./transfer.js";
import { stemPicker, splitChannel, stemTracks, takeTracks, takeWidth, sameMedia, findRepeatedPart } from "./channel-stems.js";
import { regionPanel } from "./region-panel.js";
import { importAudio, peakEnvelope, mixdown, endTime, clamp, takeTrim } from "./media.js";
import { Transport, mountMaster } from "./transport.js";
import { recorder } from "./recorder.js";
import { bindTimelineZoom } from "./timeline-zoom.js";
import { newTrack, splitClip, flatten, cloneTracks, duplicateTrack, channelPlan, packArrangement, unpackArrangement, arrangeSections } from "./arrangement.js";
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
  let tracks = [], sections = [], selected, bpm = 120, meter = 4, title = get("title").value;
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
  let fill, rangeMode = false, listening, monitorPlan;
  const transport = new Transport(() => monitorPlan || plan, update, e => {
    endListen();
    fail(e);
  });
  function pausePlayers() {
    for (const player of document.querySelectorAll("#production audio, audio.player"))
      if (!player.paused) player.pause();
  }
  // Keep the normal plan intact for WAV exports. Preserve every scheduled
  // clip during A/B switches and change only the temporary monitor gains.
  function refreshPlan() {
    plan = flatten(tracks);
    if (listening && !tracks.includes(listening)) listening = null;
    const ids = listening && new Set(listening.clips.map(c => c.id));
    monitorPlan = ids && plan.map(c => ({...c, mute:!ids.has(c.id), solo:false}));
  }
  function endListen() {
    if (!listening) return;
    listening = monitorPlan = null;
    updateStrips();
    if (!job) say(hint);
  }
  function pause(rewind = false) {
    transport.pause(rewind);
    endListen();
  }
  function listen(t) {
    if (recording() || drag || job?.opening || !tracks.includes(t) || !t.clips.length) return;
    if (listening === t) return pause();
    fill.stop();
    pausePlayers();
    listening = t;
    syncMix();
    if (!job) say("Listening only to " + t.name + " · Press headphones again to stop");
    if (!transport.playing) transport.play().then(() => {
      if (listening === t && !transport.playing) endListen();
    }).catch(e => { endListen(); fail(e); });
  }
  mountMaster(get("add"));
  const zoom = bindTimelineZoom({
    timeline: scroll, transport, duration: () => extent, queue, cancelDrag,
    ruler, content, menu: get("zoom"), zoomRange: get("focus"),
  });
  let recordStart = 0;
  const recording = recorder({
    button: get("record"), other: null, report: say,
    busy: () => !!job || !!fill?.busy(),
    pause: () => { trackMenu.close(); fill?.stop(); pause(); recordStart = transport.position; },
    onTake: file => addFiles([file], recordStart),
  });
  const unsaved = () => saved !== version && !!tracks.length;
  const busy = () => !!placing || recording() || !!job || unsaved() || fill.busy() || song.open;
  const snapshot = () => ({tracks:cloneTracks(tracks), sections, selected, bpm, meter, title, version});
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
    ({tracks, sections, selected, title, bpm, meter, version} = from.pop());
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
    get("sections").disabled = !length || !!job || fill?.busy() || recording();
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
    if (!keepPlayback && (transport.playing || listening)) pause();
    refreshPlan();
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
    updateStrips();
    if (!length) zoom.reset();
    for (const key of ["play","loop","stop","home","zoom"]) get(key).disabled = !length;
    if (!job && !recording()) say(length ? hint : "Local audio  ·  24-bit stereo export  ·  44.1 kHz");
    select(clips.has(selected) ? selected : clips.keys().next().value);
    state();
    queue();
  }
  function syncMix() {
    refreshPlan();
    transport.levels();
    updateStrips();
  }
  function updateStrips() {
    const solo = tracks.some(t=>t.solo);
    for (const [t,strip] of strips) {
      strip.classList.toggle("is-muted", listening ? listening !== t : t.mute || (solo && !t.solo));
      strip.classList.toggle("is-listening", listening === t);
      pressed(strip.querySelector("[data-listen]"), listening === t);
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
      case "singer":
      case "send": return !job && !!options.send && !!t.clips.length;
      case "send-all": return !job && !!options.send && !!plan.length;
      case "stems": return !job && !!options.separate && !!t.clips.length;
      case "export": return !job && !!t.clips.length;
      default: return true;
    }
  }
  function editTrack(t,action) {
    if (action === "send" || action === "send-all" || action === "singer") {
      const sources = action === "send-all" ? tracks.filter(x=>x.clips.length) : [t];
      return run("Copying to editor…",async signal=>{
        const file = await arrangementTransfer(sources,signal,
          (name,n)=>say("Preparing "+name+" · "+Math.round(n*100)+"%"));
        await options.send(file,signal,action === "singer");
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
      phones.setAttribute("aria-label","Listen only to " + value);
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
    const phones = element("daw-switch",top,"button");
    phones.dataset.listen = "";
    phones.type = "button";
    phones.title = "Listen to this track only · Press again to stop";
    phones.setAttribute("aria-label","Listen only to " + t.name);
    phones.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16v-4a9 9 0 0 1 18 0v4M3 14h5v7H6a3 3 0 0 1-3-3zM21 14h-5v7h2a3 3 0 0 0 3-3z"/></svg>';
    phones.onclick = () => listen(t);
    for (const key of ["mute","solo"]) {
      const b = element("daw-switch",top,"button");
      b.dataset[key] = "";
      b.type = "button";
      b.textContent = key[0].toUpperCase();
      b.title = key === "mute" ? "Mute track" : "Solo track";
      b.setAttribute("aria-label",b.title);
      pressed(b,t[key]);
      b.onclick = () => { endListen(); mark(); t[key] = !t[key]; syncMix(); };
    }
    const menu = trackMenu.attach(strip,t);
    for (const key of ["gain","pan"]) {
      const group = element("daw-fader",strip,"label"), pan = key === "pan";
      element("",group,"span").textContent = pan ? "Pan" : "Vol";
      const input = element("",group,"input");
      Object.assign(input,{type:"range", min:pan?-1:-60, max:pan?1:12, step:pan ? .01 : .1, value:t[key]});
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
      if (!playing && !transport.loop && pos >= transport.end) endListen();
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
      pause();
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
  get("clear").onclick = () => { pause(); transport.range = null; update(); };
  get("play").onclick = () => {
    if (recording()) return;
    fill.stop();
    if (transport.playing || listening) pause();
    else {
      pausePlayers();
      transport.play().catch(fail);
    }
  };
  get("stop").onclick = () => { fill.stop(); pause(true); };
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
      pause();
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
  function add(newTracks, keepPlayback = false, muteSources) {
    if (!newTracks.length) throw Error("No tracks to import.");
    if (plan.length+newTracks.length > limit) throw Error("A project supports up to 256 regions.");
    mark();
    if (muteSources?.size) for (const t of tracks) {
      if (!muteSources.has(t.takeSource)) continue;
      t.mute = true;
      t.solo = false;
    }
    tracks.push(...newTracks);
    if (!fill.isOpen()) selected = newTracks[0].clips[0].id;
    render(keepPlayback);
    return newTracks.length+" added  ·  "+hint;
  }
  // Renders may complete while an import, separation, recording or another
  // take batch is active. Serialize only insertion, never native generation.
  function addTakes(items, stillCurrent) {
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
          const t = newTrack({blob,meta,peaks,name:item.name,gain},color);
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
            // A second pass can add just one more part to a fixed-seed
            // take. Compare with the already imported parts as well.
            const parts = group.slice(1);
            if (item.outputMode==="layers") {
              for (const part of item.layers) {
                const prior = tracks.find(track=>track.takePath===part.path);
                if (prior?.clips.length===1) parts.push(prior);
              }
            }
            if (parts.length > 1) {
              // A valid isolated voice can equal a speech-only source. For
              // ordinary two/four-way splits compare only sibling stems.
              if (item.outputMode==="layers") parts.unshift(group[0]);
              progress("Comparing the separated parts");
              const match = await findRepeatedPart(parts,signal);
              if (match) throw Error(parts[match.second].name+" sounds nearly identical to "+
                parts[match.first].name+". Choose a different separation in Latest takes.");
            }
            for (const part of group) {
              part.takeSource = item.path;
              part.takeLayout = item.outputMode || "mix";
            }
            // Check each take before alternatives are muted. A guide that is
            // already muted contributes neither audio nor gain to the group.
            const trim = await takeTrim(flatten(group), n=>progress("Checking levels",n), signal);
            if (trim < 0) for (const channel of group) {
              if (channel.mute) continue;
              if (channel.gain + trim < -60)
                throw Error("This take is too loud for the available fader range.");
              channel.gain += trim;
            }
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
          // A new instrument in the same layout belongs with its siblings.
          // Only a different rendering of the take competes with this group.
          const alternate=tracks.some(t=>t.takeSource===item.path &&
            t.takePath!==(item.key || item.path) && t.takeLayout!==(item.outputMode || "mix"));
          if (!item.replaceLayout && (item!==unique[0] || alternate || (prior && !prior.mute)))
            for (const t of group) t.mute=true;
          return group.filter(t=>!t.takePath || !hasTake(t.takePath));
        });
        if (!next.length) return "Music already in the arrangement.";
        if (tracks.length+next.length>limit) throw Error("A project supports up to 256 tracks.");
        add(next, true, new Set(fresh.filter(item=>item.replaceLayout).map(item=>item.path)));
        added = next.length;
        reveal(next[0]);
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
      ({tracks,title,bpm,meter,sections = []} = next);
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
        : packArrangement(tracks,{title,bpm,meter,sections},signal);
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
      const incoming = Array.isArray(source) ? source : await readTransfer(source,signal,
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
    root, get, options, message:say, pause:()=>{ pausePlayers(); pause(); }, onState:state,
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
  const song = songEditor(root, get, {
    session: () => ({tracks, sections, length, range:transport.range, version}),
    save(next, revision) {
      if (revision !== version || job || recording() || fill.busy() || drag)
        throw Error("The arrangement changed. Close Sections and review the current audio first.");
      if (!next.tracks && JSON.stringify(next.sections) === JSON.stringify(sections)) return;
      mark();
      sections = next.sections;
      if (next.tracks) {
        tracks = next.tracks;
        transport.range = null;
        transport.pause(true);
        zoom.reset();
        render();
      }
      say(next.tracks ? "Applied song order to all tracks. Undo restores the previous arrangement."
        : "Sections updated. Save the project to keep the lyrics and time ranges.");
    },
  });
  get("sections").onclick = () => {
    if (!length || job || drag || recording() || fill.busy()) return;
    trackMenu.close();
    fill.close();
    pausePlayers();
    pause();
    song.show();
  };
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
    if (!root.getClientRects().length || song.open || root.querySelector(".daw-stems[open]") || e.target.closest("input,textarea,select,summary,[contenteditable=true]") ||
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
    pause:()=>{ trackMenu.close(); fill.stop(); song.stop(); pause(); }, toolsButton:get("tools") };
}

// A draft holds time ranges, words and order only. Preview uses the same
// frame-accurate edit as Apply and leaves the original clips untouched.
function songEditor(root, get, {session, save}) {
  const box = element("daw-song", root, "dialog");
  box.setAttribute("aria-label", "Song sections and lyrics");
  box.innerHTML = `
    <div class="song-head">
      <h2>Song sections</h2>
      <button data-song-close type="button" aria-label="Close song sections">×</button>
    </div>
    <p>Choose a section, set its source times and add lyrics. Repeat or reorder sections across every track.</p>
    <div class="song-add">
      <select data-song-type aria-label="New section type">
        <option>Verse</option><option>Chorus</option><option>Intro</option><option>Pre-chorus</option>
        <option>Bridge</option><option>Instrumental</option><option>Outro</option>
      </select>
      <button data-song-add>Add section</button>
      <span data-song-range></span>
    </div>
    <div class="song-work">
      <div class="song-list" data-song-list aria-label="Song order"></div>
      <div data-song-fields>
        <label>Section name<input type="text" data-song-name maxlength="64" required></label>
        <div class="song-times">
          <label>From (seconds)<input type="number" min="0" step="any" data-song-from required></label>
          <label>To (seconds)<input type="number" min="0" step="any" data-song-to required></label>
        </div>
        <label>Lyrics or notes<textarea data-song-lyrics maxlength="4000" rows="5"
          placeholder="Write or paste the words for this section…"></textarea></label>
        <div class="song-actions">
          <button data-song-up aria-label="Move section up" title="Move up">↑</button>
          <button data-song-down aria-label="Move section down" title="Move down">↓</button>
          <button data-song-repeat>Repeat</button>
          <button data-song-delete>Remove</button>
        </div>
      </div>
      <div data-song-empty>Drag on the ruler before opening Sections to start with a time range. You can also add the full song and edit its start and end here.</div>
    </div>
    <div class="song-actions song-playback">
      <button data-song-original>Original</button>
      <button data-song-preview>Preview order</button>
      <span data-song-time></span>
    </div>
    <div data-song-now></div>
    <p data-song-status role="status"></p>
    <p>Keep sections saves the list in this session. Apply order replaces the timeline with only the listed ranges. You can undo either edit.</p>
    <div class="song-actions">
      <button data-song-copy>Copy lyrics</button>
      <button data-song-save>Keep sections</button>
      <button data-song-apply>Apply order</button>
    </div>`;
  const field = key => get("song-" + key);
  mountMaster(field("close"));
  const list = field("list"), status = field("status");
  const keys = ["name","from","to","lyrics"];
  let draft, source, index, mode, preview = [], markers = [];
  const fail = e => { status.textContent = e.message || String(e); };
  const audition = new Transport(() => preview, () => {
    const active = audition.playing;
    const time = audition.position;
    field("original").textContent = active && mode === "original" ? "Stop" : "Original";
    field("preview").textContent = active && mode === "preview" ? "Stop" : "Preview order";
    field("time").textContent = active ? stamp(time) : "";
    const now = active && markers.find(m => time >= m.from && time < m.to);
    const text = now ? [now.name,now.lyrics].filter(Boolean).join(" · ") : "";
    if (field("now").textContent !== text) field("now").textContent = text;
  }, fail);
  function stop() {
    audition.pause(true);
    preview = markers = [];
  }
  function change(fn) {
    return () => {
      stop();
      status.textContent = "";
      try { fn(); } catch (e) { fail(e); }
    };
  }
  function caption(row, i) {
    row.textContent = (i+1) + " · " + (draft[i].name.trim() || "Untitled");
    const {from,to} = draft[i];
    element("", row, "small").textContent = Number.isFinite(from) && Number.isFinite(to)
      ? stamp(from) + " – " + stamp(to) : "Enter both times";
  }
  function showRow(next) {
    index = next;
    const item = draft[index];
    list.replaceChildren();
    draft.forEach((s,i) => {
      const row = element("",list,"button");
      row.dataset.songRow = i;
      pressed(row, i === index);
      caption(row,i);
      row.onclick = change(() => showRow(i));
    });
    field("fields").hidden = !item;
    field("empty").hidden = !!item;
    for (const key of ["preview","apply","copy"]) field(key).disabled = !item;
    field("repeat").disabled = field("add").disabled = draft.length >= 64;
    field("up").disabled = index <= 0;
    field("down").disabled = index >= draft.length-1;
    if (!item) return;
    for (const key of keys) {
      const input = field(key);
      input.value = item[key];
      input.oninput = () => {
        if (audition.playing) stop();
        status.textContent = "";
        item[key] = input.type === "number" ? input.valueAsNumber : input.value;
        if (key !== "lyrics") caption(list.children[index],index);
      };
    }
    list.children[index].scrollIntoView({block:"nearest"});
  }
  function validated() {
    return draft.map((s,i) => {
      if (!s.name.trim() || !Number.isFinite(s.from) || !Number.isFinite(s.to) ||
          s.from < 0 || s.to <= s.from || s.to > 86400) {
        showRow(i);
        throw Error("Check section " + (i+1) + ". Enter a name and increasing times between 0 and 86400 seconds.");
      }
      return {...s, name:s.name.trim()};
    });
  }
  function arrange() {
    const rows = validated();
    if (rows.some(s => s.to > source.length + 0.0001))
      throw Error("A section extends beyond the source. The current timeline ends at " + stamp(source.length) + ".");
    return arrangeSections(source.tracks, rows);
  }
  field("add").onclick = change(() => {
    const {from, to} = source.range || {from:0,to:Math.min(source.length,86400)};
    draft.push({name:field("type").value,from,to,lyrics:""});
    showRow(draft.length-1);
  });
  field("repeat").onclick = change(() => {
    draft.splice(index+1, 0, {...draft[index]});
    showRow(index+1);
  });
  for (const [key,step] of [["up",-1],["down",1]]) field(key).onclick = change(() => {
    const [item] = draft.splice(index,1);
    draft.splice(index+step,0,item);
    showRow(index+step);
  });
  field("delete").onclick = change(() => {
    draft.splice(index,1);
    showRow(Math.min(index,draft.length-1));
  });
  for (const key of ["original","preview"]) field(key).onclick = () => {
    const same = mode === key && audition.playing;
    change(() => {
      if (same) return;
      const next = key === "original" ? source : arrange();
      preview = flatten(next.tracks);
      markers = next.sections;
      mode = key;
      audition.play().catch(fail);
    })();
  };
  field("copy").onclick = async () => {
    try {
      const text = validated().map(s => "["+s.name+"]\n"+s.lyrics).join("\n\n");
      await navigator.clipboard.writeText(text);
      status.textContent = "Copied the sections and lyrics.";
    } catch (e) { fail(e); }
  };
  for (const key of ["save","apply"]) field(key).onclick = change(() => {
    save(key === "apply" ? arrange() : {sections:validated()}, source.version);
    box.close();
  });
  const cancel = () => {
    if (JSON.stringify(source.sections) !== JSON.stringify(draft) &&
        !confirm("Discard the edits to this section list?")) return;
    stop();
    box.close();
  };
  field("close").onclick = cancel;
  box.oncancel = e => { e.preventDefault(); cancel(); };
  box.onclose = () => {
    if (!box.open) {
      stop();
      draft = source = null;
      list.replaceChildren();
      for (const key of keys) {
        field(key).value = "";
        field(key).oninput = null;
      }
    }
  };
  return {
    stop, get open() { return box.open; },
    show() {
      source = session();
      draft = source.sections.map(s=>({...s}));
      status.textContent = "";
      field("range").textContent = source.range
        ? stamp(source.range.from)+" – "+stamp(source.range.to)
        : "Full timeline · "+stamp(source.length);
      box.showModal();
      showRow(0);
    },
  };
}

import { models, noiseModel, whisperBase, whisperFiles, weights, weightKey } from "./models.js";
import { narrators, narratorAsset } from "./narration.js";
import { duetModels } from "./duet.js";
import { stemNames } from "./stems.js";
import { cacheName, folders } from "./storage.js";
import { icon } from "./visuals.js";

// Each pack uses exactly the assets its tool loads. Search results can match
// a pack's source repository but can never supply an install URL or digest.
const packs = [
  {
    id:"spleeter", name:"Spleeter · 4 stems", category:"Separation", tool:"stems",
    glyph:"layers", detail:"Split vocals, drums, bass and other instruments.",
    files:stemNames.map(name=>models[name]),
  },
  {
    id:"whisper", name:"Whisper Tiny", category:"Transcription", tool:"transcript",
    glyph:"text-cursor", detail:"Multilingual transcription with word timing.",
    files:Object.entries(whisperFiles).map(([name,sha])=>[whisperBase + name,sha]),
  },
  {
    id:"gtcrn", name:"GTCRN", category:"Repair", tool:"studioVoice",
    glyph:"wand-sparkles", detail:"Reduce background noise in Studio Voice.",
    files:[noiseModel],
  },
  {
    id:"openvoice", name:"OpenVoice V2", category:"Voice mapping", tool:"voice",
    glyph:"mic-vocal", detail:"Convert a voice using a reference recording.",
    files:[models.ref,models.voice],
  },
  {
    id:"speakers", name:"Speaker separation", category:"Separation", tool:"speakers",
    glyph:"users-round", detail:"Identify speakers and separate overlapping voices.",
    files:[models.Reverb,models.WeSpeaker,duetModels.ConvTasNet],
  },
  ...Object.entries(narrators).map(([id,name])=>({
    id, narrator:id, name, category:"Narration", tool:"narrate", glyph:"audio-lines",
    detail:"Piper · " + (id === "tr-cem" ? "24" : "22.05") + " kHz · Script to speech",
    files:[narratorAsset(id)],
  })),
];
const repositories = pack => [...new Set(pack.files.map(([url])=>new URL(url).pathname.split("/resolve/")[0].slice(1)))];
const normalize = value => value.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replaceAll("ı","i");
const terms = {
  stems:"vocal isolation instrumental vokal ayırma enstrüman davul bas",
  transcript:"speech to text STT transkript altyazı deşifre",
  studioVoice:"denoise audio repair gürültü temizleme",
  voice:"voice conversion ses dönüştürme ses eşleme",
  speakers:"diarization konuşmacı ayrıştırma",
  narrate:"text to speech TTS seslendirme",
};
export function catalog(query = "", online = []) {
  const keys = normalize(query.trim()).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const related = new Set(online.flatMap(row=>row.matches));
  return packs.filter(pack=>{
    if (related.has(pack.id)) return true;
    const text = normalize([
      pack.id, pack.name, pack.category, pack.detail, terms[pack.tool], ...repositories(pack),
      pack.id.startsWith("tr") ? "Türkçe" : "",
    ].join(" "));
    return keys.every(key=>text.includes(key));
  });
}

export async function searchHub(query, signal) {
  const text = query.trim();
  if (!text || text.length > 100) throw Error("Enter a model name of up to 100 characters.");
  const url = new URL("https://huggingface.co/api/models");
  url.searchParams.set("search",text);
  url.searchParams.set("limit","20");
  const response = await fetch(url, {
    signal, credentials:"omit", referrerPolicy:"no-referrer", redirect:"error",
  });
  if (!response.ok) throw Error("Hugging Face search failed ("+response.status+").");
  const rows = await response.json();
  if (!Array.isArray(rows)) throw Error("Unexpected model search response.");
  const found = new Map();
  for (const row of rows.slice(0,20)) {
    const id = row?.id ?? row?.modelId;
    if (row?.private || typeof id !== "string" || id.includes("..") ||
        !/^[\w-][\w.-]{0,95}\/[\w-][\w.-]{0,95}$/.test(id)) continue;
    const key = id.toLowerCase();
    if (found.has(key)) continue;
    const matches = packs.filter(pack=>repositories(pack).some(repo=>repo.toLowerCase()===key)).map(pack=>pack.id);
    found.set(key,{id,matches});
  }
  return [...found.values()];
}

export async function inventory() {
  const folder = (await folders.storageInfo()).models;
  if (folder && !folder.available)
    throw Error("Reconnect " + folder.name + " in Engine settings.");
  const stored = new Set();
  if (folder) {
    for (const {files} of packs) {
      for (const [,sha] of files)
        if (await folders.modelExists(sha)) stored.add(sha);
    }
  } else {
    if (!globalThis.caches) throw Error("Enable browser storage or select a model folder.");
    const cache = await caches.open(cacheName);
    const keys = new Set((await cache.keys()).map(key=>key.url));
    for (const {files} of packs)
      for (const [,sha] of files)
        if (keys.has(weightKey(sha))) stored.add(sha);
  }
  return { location:folder?.name || "Internal storage", stored };
}

let active = null;
export const marketBusy = () => active !== null;

export async function installPack(id, progress, signal) {
  const pack = packs.find(item=>item.id===id);
  if (!pack) throw Error("Choose a supported studio model.");
  for (const [index,file] of pack.files.entries()) {
    signal?.throwIfAborted();
    const prefix = pack.name + " · " + (index+1) + "/" + pack.files.length + " · ";
    progress?.(prefix+"Checking files…");
    await weights(file[0].split("/").pop(), msg=>progress?.(prefix+msg), file,
      {persist:true,signal});
  }
}

function element(tag, name, text) {
  const el = document.createElement(tag);
  if (name) el.className = name;
  if (text) el.textContent = text;
  return el;
}
function button(label, action, glyph) {
  const b = element("button","",label);
  b.type = "button";
  b.onclick = action;
  if (glyph) b.prepend(icon(glyph));
  return b;
}
function sourceLink(name) {
  const link = element("a","",name);
  link.href = "https://huggingface.co/" + name;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.append(icon("arrow-up-right"));
  return link;
}

export function initMarket({desktop,openProduction,use,engineSettings}) {
  const launch = document.getElementById("aiMarket");
  const dialog = element("dialog");
  dialog.id = "modelMarket";
  dialog.setAttribute("aria-labelledby","marketTitle");
  launch.setAttribute("aria-haspopup","dialog");
  launch.setAttribute("aria-controls",dialog.id);
  document.body.append(dialog);

  const head = element("div","marketHead");
  const heading = element("h2","","AI Market");
  heading.id = "marketTitle";
  const location = button("Model storage",()=>{dialog.close(); engineSettings();});
  const close = button("",()=>dialog.close(),"x");
  close.setAttribute("aria-label","Close AI Market");
  head.append(icon("layers"),heading,location,close);
  const search = element("div","marketSearch");
  const input = element("input");
  input.type = "search";
  input.placeholder = "Find models, languages or tools";
  input.setAttribute("aria-label","Search models");
  input.maxLength = 100;
  const online = button("Search Hugging Face",discover,"arrow-up-right");
  online.disabled = true;
  search.append(input,online);
  const notice = element("p","marketNotice","Filter locally as you type. Search Hugging Face sends only your query. Installs use pinned files checked by SHA-256.");
  const tabs = element("div","marketTabs");
  tabs.setAttribute("role","group");
  tabs.setAttribute("aria-label","Model categories");
  const body = element("div","marketBody");
  const results = element("div","marketResults");
  const list = element("div","marketGrid");
  const task = element("div","marketTask");
  const message = element("span");
  message.setAttribute("role","status");
  const stop = button("Cancel",()=>active?.abort());
  task.append(message,stop);
  const more = element("div","marketDesktop");
  const native = button("",async()=>{
    if (!desktop()) {dialog.close(); engineSettings(); return;}
    try {await openProduction("market"); dialog.close();}
    catch(error) {report(error.message,true);}
  });
  more.append(icon("laptop"),element("span","","Music, AI lyrics, RVC and other desktop models"),native);
  body.append(results,list);
  dialog.append(head,search,notice,tabs,task,body,more);

  let group = "All", store, remote, request, scan = 0, checking = false, fault = "";
  const count = pack => pack.files.filter(([,sha])=>store?.stored.has(sha)).length;
  for (const category of ["All","Installed",...new Set(packs.map(p=>p.category))]) {
    const tab = button(category,()=>{
      group = category;
      body.scrollTop = 0;
      render();
    });
    tab.dataset.category = category;
    tabs.append(tab);
  }
  function report(text, error = false) {
    task.hidden = !text;
    stop.hidden = !active;
    message.classList.toggle("warning",error);
    message.textContent = text;
  }
  function render() {
    for (const b of tabs.children) b.setAttribute("aria-pressed",String(group===b.dataset.category));
    location.disabled = !!active;
    location.textContent = store?.location || (checking ? "Checking storage…" : "Storage settings");
    location.title = location.textContent + " · Engine settings";
    native.textContent = desktop() ? "Desktop AI Market" : "Connect desktop";
    native.disabled = !desktop() && !!active;
    // Keep local matches even when the public API has no results for a
    // translated task name or returns a different ranking.
    const visible = catalog(input.value,remote || []).filter(pack=>{
      if (group==="Installed") return count(pack)===pack.files.length;
      return group==="All" || group===pack.category;
    });
    list.replaceChildren();
    for (const pack of visible) {
      const row = element("article","marketPack");
      row.dataset.model = pack.id;
      const symbol = element("span","marketSymbol");
      symbol.append(icon(pack.glyph));
      const info = element("div","marketInfo");
      const title = element("h3","",pack.name);
      const n = count(pack), total = pack.files.length, installed = n === total;
      const state = element("span","marketState",installed ? "Installed" :
        n ? n + "/" + total + " saved" : total + (total===1 ? " file" : " files"));
      state.classList.toggle("ready",installed);
      const role = element("div","marketRole",pack.category);
      role.append(state);
      info.append(role,title,element("p","",pack.detail));
      const action = installed ? button("Use",()=>{dialog.close(); use(pack);},"arrow-right")
        : button(n ? "Resume" : "Install",()=>install(pack),"download");
      action.dataset[installed ? "use" : "install"] = "";
      action.disabled = !installed && (!!active || checking || !!fault);
      row.append(symbol,info,action);
      list.append(row);
    }
    if (!visible.length) list.append(element("p","marketEmpty",
      checking ? "Checking installed models…" :
      group==="Installed" ? "No installed models match these filters." :
      "No compatible models match these filters."));
    results.replaceChildren();
    if (remote) {
      const reset = button("Back to catalog",()=>{ remote=null; input.value=""; input.oninput(); });
      const heading = element("div","marketMatches");
      heading.append(element("strong","",remote.length + " public results · " + visible.length + " matching catalog packs"),reset);
      results.append(heading);
      if (remote.length) {
        const links = element("details");
        links.append(element("summary","","View source repositories"));
        for (const item of remote) {
          const line = element("div","marketListing");
          line.append(sourceLink(item.id),element("small","",item.matches.length ? "Catalog version available" : "View only"));
          links.append(line);
        }
        results.append(links);
      }
    }
  }

  async function refresh() {
    const current = ++scan;
    checking = true;
    fault = "";
    store = null;
    render();
    try {
      const scanned = await inventory();
      if (current===scan) store = scanned;
    } catch (error) {
      if (current===scan) {
        fault = error.message;
        if (!active) report(fault,true);
      }
    } finally {
      if (current===scan) {checking = false; render();}
    }
  }
  async function install(pack) {
    if (active || checking || fault) return;
    active = new AbortController();
    const {signal} = active;
    launch.classList.add("installing");
    render();
    try {
      await installPack(pack.id,report,signal);
      report(pack.name + " installed. Choose Use to open its tool.");
    } catch (error) {
      report(signal.aborted ? "Installation cancelled. Saved files can be reused." : error.message,!signal.aborted);
    } finally {
      active = null;
      launch.classList.remove("installing");
      stop.hidden = true;
      await refresh();
    }
  }
  function cancelSearch() {
    request?.abort();
    request = null;
    online.disabled = !input.value.trim();
  }
  async function discover() {
    cancelSearch();
    if (!input.value.trim()) return;
    const current = request = new AbortController();
    online.disabled = true;
    results.replaceChildren(element("p","","Searching Hugging Face…"));
    try {
      const data = await searchHub(input.value,current.signal);
      if (request!==current) return;
      remote = data;
      group = "All";
      body.scrollTop = 0;
      render();
    } catch {
      if (request===current) results.replaceChildren(element("p","warning","Online search unavailable. Local models are still available."));
    } finally {
      if (request===current) cancelSearch();
    }
  }
  input.oninput = () => {
    cancelSearch();
    remote = null;
    group = "All";
    body.scrollTop = 0;
    render();
  };
  dialog.addEventListener("keydown",event=>{
    event.stopPropagation();
    if (event.key==="Enter" && event.target===input && !event.isComposing && !online.disabled) {
      event.preventDefault();
      discover();
    }
  });
  dialog.addEventListener("close",cancelSearch);
  launch.onclick = () => {
    if (!active) report("");
    dialog.showModal();
    input.focus();
    refresh();
  };
}

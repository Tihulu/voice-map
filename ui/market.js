"use strict";
// Keep model choices small in the saved session. Only a fixed catalog ID
// is sent to the native runtime, never a download URL or executable code.
let marketSelections = {};
const marketState = {catalog:[],remote:[],filter:"all",message:"",busy:false,external:false};
const marketRoles = {
  compose:"New songs", edit:"Editing & AI Fill", planner:"Lyric planner", shared:"Shared component",
  narrator:"Narration", vocals:"Vocal isolation", speakers:"Speakers", denoise:"Audio repair",
  rvc:"Voice conversion", candidate:"Community",
};
function addNarrator(row) {
  if (row?.role==="narrator" && !narrators.some(([id])=>id===row.id))
    narrators.push([row.id,row.name]);
}
function restoreMarket(saved) {
  for (const role of ["compose","edit","planner","narrator"]) {
    const row = saved?.[role];
    if (row?.role===role && typeof row.name==="string" && typeof row.id==="string") {
      marketSelections[role] = row;
      addNarrator(row);
    }
  }
  for (const row of saved?.voices ?? []) addNarrator(row);
  marketSelections.voices = saved?.voices ?? [];
}
function marketSize(size) {
  if (!size) return "";
  return size>=1e9 ? (size/1e9).toFixed(2)+" GB" :
    size>=1e6 ? (size/1e6).toFixed(1)+" MB" : Math.ceil(size/1e3)+" KB";
}
function marketMusicArgs(mode) {
  const role = mode==="compose" ? "compose" : "edit", args = {};
  if (marketSelections[role]) args.musicModel = marketSelections[role].id;
  if (role==="compose" && marketSelections.planner) args.plannerModel = marketSelections.planner.id;
  return args;
}
function browseMarket(role) {
  marketState.filter=role;
  $("marketQuery").value="";
  marketState.remote=[];
  if (!marketState.busy) marketState.message="";
  go("market");
}
function musicModelControls(mode) {
  const role = mode==="compose"?"compose":"edit";
  const box=el("section",null,"modelSetting");
  box.append(el("small","ACTIVE MODEL"));
  box.append(el("strong",marketSelections[role]?.name ||
    (role==="compose" ? "ACE-Step 1.5 · Turbo · Q4_K_M" : "ACE-Step 1.5 · Base · Q4_K_M")));
  if (role==="compose") box.append(el("span",marketSelections.planner?.name || "Lyric planner · 0.6B · Q8_0"));
  box.append(btn("AI Market",()=>browseMarket(role),"compact"));
  if (marketSelections[role] || (role==="compose" && marketSelections.planner))
    box.append(btn("Restore defaults",()=>{
      delete marketSelections[role];
      if (role==="compose") {
        delete marketSelections.planner;
        productionDrafts.music.stepsTurbo=8;
      } else productionDrafts.music.stepsBase=50;
      drawProduction();
      saveSoon();
    },"compact quiet"));
  return box;
}
function marketChoice(row) {
  const {name,id,role,steps}=row;
  return {name,id,role,steps};
}
function activateModel(row) {
  const {role,id}=row;
  if (row.category==="music" && role!=="shared") {
    const draft = productionDrafts.music ??= {};
    marketSelections[role] = marketChoice(row);
    if (role==="edit") {
      if (!["extend","layer","rework","restyle"].includes(draft.mode)) draft.mode="rework";
      draft.stepsBase=row.steps;
    } else if (role==="planner") {
      if (!["compose","extend","rework","restyle"].includes(draft.mode)) draft.mode="compose";
      draft.writerOpen=true;
    } else {
      draft.mode="compose";
      draft.stepsTurbo=row.steps;
    }
    enterGoal("music");
    guard(async()=>{
      await mountMusic();
      if (goal==="music" && page==="production") {
        showMusicTools(true);
        if (role==="planner") $("lyricTopic")?.focus();
      }
    });
  } else if (role==="narrator") {
    addNarrator(row);
    marketSelections.narrator=marketChoice(row);
    Object.assign(productionDrafts.narrate ??= {}, {mode:"single",language:id});
    enterGoal("narrate");
  } else if (role==="speakers") {
    go("studio"); $("mode").value="split"; modeNote();
  } else if (role==="denoise" || role==="vocals") {
    const key = role==="denoise" ? "restore" : "vocals";
    (productionDrafts[key] ??= {}).mode = role==="denoise" ? "speech" : "stems";
    enterGoal(key);
  }
  saveSoon();
}
function renderMarket() {
  const {catalog,remote,filter,message,busy,external}=marketState;
  const query = $("marketQuery").value.trim().toLowerCase();
  const categories = $("marketCategories"), list = $("marketList");
  for (const tab of categories.children) tab.setAttribute("aria-pressed",String(tab.dataset.filter===filter));
  $("marketRefresh").disabled=busy;
  $("marketSearch").querySelector("button").disabled=busy;
  const normalize=text=>text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu,"").replaceAll("ı","i");
  const tokens=normalize(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const scope = row => filter==="all" || (filter==="installed" && row.installed) ||
    filter===row.category || filter===row.role;
  const matches = row => {
    const hay = normalize([row.id,row.name,row.category,row.role,row.description,row.variant,
      row.keywords,row.source?.split("/tree/")[0],marketRoles[row.role]].join(" "));
    return tokens.every(t=>hay.includes(t));
  };
  const top = {"acestep-v15-sft-Q8_0":-9,"acestep-v15-turbo-Q4_K_M":-8,"acestep-v15-turbo-Q8_0":-7,
    "acestep-v15-base-Q8_0":-6,"acestep-5Hz-lm-1.7B-Q8_0":-5,"tr-cem":-4,"tr-dfki":-3,gtcrn:-2,uvr:-1};
  const items = [...catalog.filter(r=>scope(r)&&matches(r)),...remote.filter(scope)];
  items.sort((a,b)=>(top[a.id]??0)-(top[b.id]??0));
  $("marketInfo").textContent=message || (items.length+" results · "+(external?"Selected model folder":"Internal model folder")+" · Download sizes include missing components.");
  list.replaceChildren();
  if (!items.length && !busy) list.append(el("p","No matches. Try another name, category or online search."));
  for (const row of items) {
    const tile=el("article",null,"marketCard");
    tile.dataset.modelId=row.id;
    const label=el("div",marketRoles[row.role]||row.category,"marketRole");
    const chosen=marketSelections[row.role]?.id===row.id;
    const badge=row.available===false ? "View only" : row.installed ? (chosen?"In use":"Installed") :
      row.id==="acestep-v15-sft-Q8_0" ? "50 steps" : row.default?"Default":"";
    if (badge) label.append(el("span",badge));
    tile.append(label,el("h3",row.name),el("p",row.description));
    const actions=el("div",null,"marketActions");
    if (row.source && /^https:\/\/(github\.com|huggingface\.co)\//.test(row.source))
      actions.append(link("Source",row.source));
    if (row.available===false) {
      if (row.role==="rvc") actions.append(btn("Check RVC files",()=>{
        go("models");
        return launch("detail",{repo:row.repo});
      },"compact"));
    } else if (!row.installed) {
      const size=marketSize(row.downloadBytes);
      const install=btn("Install"+(size?" · "+size:""),()=>marketLoad("install",row),"compact");
      install.dataset.install="";
      install.disabled=busy;
      actions.append(install);
    } else if (row.role!=="shared") {
      const use=btn("Use model",()=>activateModel(row),"primary compact");
      use.dataset.use="";
      use.disabled=busy;
      actions.append(use);
    }
    tile.append(actions);
    list.append(tile);
  }
}
async function marketLoad(mode,row) {
  if (marketState.busy) return;
  const query=$("marketQuery").value.trim();
  if (mode==="search" && !query) return $("marketQuery").focus();
  if (mode==="install" && !confirm("Install "+row.name+"?\n"+(marketSize(row.downloadBytes)||"Download size unavailable")+" · "+(marketState.external?"Selected model folder":"Internal model folder"))) return;
  marketState.busy=true;
  marketState.message=mode==="install"?"Installing "+row.name+" · Track progress or cancel in Activity.":
    mode==="search"?"Checking public model cards…":"Reading installed models…";
  renderMarket();
  try {
    const response=await new Promise((resolve,reject)=>{
      launch("market",{mode,...(mode==="search"?{query}:{}),...(row?{modelId:row.id}:{})},
        {resolve,reject,name:"AI Market · "+(row?.name||query||"Catalog"),ready:"AI Market updated."});
    });
    if (mode==="search") {
      if ($("marketQuery").value.trim()!==query) {
        marketState.message="";
        return;
      }
      marketState.filter="all";
      marketState.remote=response.items.filter(r=>r.available===false);
      const compatible=response.items.filter(r=>r.available!==false);
      const fresh=new Map(compatible.map(r=>[r.id,r]));
      marketState.catalog=marketState.catalog.map(r=>fresh.get(r.id) || r);
      marketState.message=response.warning || (compatible.length+" catalog matches · "+marketState.remote.length+" community results. Only supported models can be installed.");
    } else {
      marketState.catalog=response.items;
      marketState.external=!!response.external;
      marketSelections.voices=response.items.filter(r=>r.role==="narrator" && r.installed).map(marketChoice);
      marketSelections.voices.forEach(addNarrator);
      if (mode==="install") {
        marketState.message=row.name+" installed."+(row.role==="shared" ? " Used automatically by compatible models." : " Select Use model to open the tool.");
        saveSoon();
      } else marketState.message="";
    }
  } catch (e) {
    if (mode==="list") marketState.catalog=[];
    marketState.message=mode==="search" && $("marketQuery").value.trim()!==query ? "" : e.message+" Open Activity for details.";
  } finally {
    marketState.busy=false;
    renderMarket();
  }
}
function openMarket() {
  // Other tools download on first use. Re-read the selected storage before
  // offering another install or activating a model from an earlier visit.
  if (marketState.busy) return renderMarket();
  return marketLoad("list");
}
window.addEventListener("DOMContentLoaded",()=>{
  for (const [key,label] of [["all","All"],["installed","Installed"],["compose","New songs"],["edit","Editing"],["planner","Lyrics"],["narration","Speech"],["separation","Separation"],["repair","Repair"],["community","Online"]]) {
    const tab=btn(label,()=>{marketState.filter=key;renderMarket();},"compact quiet");
    tab.dataset.filter=key;
    $("marketCategories").append(tab);
  }
  $("marketRefresh").onclick=()=>marketLoad("list");
  $("marketSearch").onsubmit=e=>{e.preventDefault();marketLoad("search");};
  $("marketQuery").oninput=()=>{marketState.remote=[];if (!marketState.busy) marketState.message="";renderMarket();};
});
// A repeat should use the original catalog choices even after a restart,
// before the first visit to AI Market has populated the inventory.
function restoreRecipeModels(recipe) {
  function choose(role,id) {
    if (!id) {delete marketSelections[role];return;}
    const cached=marketState.catalog.find(row=>row.id===id && row.role===role);
    const steps=role==="planner"?null:(role==="edit" || id.includes("-sft-") ? 50 : 8);
    marketSelections[role]=cached ? marketChoice(cached) : {role,id,name:id,steps};
  }
  if (recipe.mode==="compose") {
    choose("compose",recipe.musicModel);
    choose("planner",recipe.plannerModel);
    if (recipe.outputMode==="layers") choose("edit",recipe.layerModel);
  } else choose("edit",recipe.musicModel);
}

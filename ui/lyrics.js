"use strict";

// Keep the writer independent of the current take. The topic and unfinished
// suggestions are saved locally, never passed to an audio job.
const writingLyrics = new WeakMap();
function lyricSnapshot(draft) {
  return {text:draft.lyricSuggestion,language:draft.suggestionLanguage,edited:!!draft.previewEdited};
}
function lyricWriter(draft) {
  const panel = el("details",null,"lyricWriter");
  panel.id="lyricWriter";
  panel.append(el("summary","Write lyrics with AI"));
  panel.open=!!draft.writerOpen;
  panel.ontoggle=()=>{
    if (panel.isConnected && draft.writerOpen!==panel.open) {
      draft.writerOpen=panel.open;
      saveSoon();
    }
  };
  function control(label,id,tag,key,initial) {
    const row=el("div",null,"formRow"), input=el(tag), title=el("label",label);
    input.id=id;
    title.htmlFor=id;
    input.value=draft[key] ?? initial;
    input.oninput=()=>{draft[key]=input.value;saveSoon();};
    row.append(title,input);
    panel.append(row);
    return input;
  }
  const topic=control("Story, mood or theme","lyricTopic","textarea","lyricTopic","");
  topic.maxLength=1500;
  topic.rows=3;
  topic.placeholder="A night train home, told by someone returning after ten years";
  const lang=control("Lyrics language","lyricLanguage","select","lyricLanguage","");
  const languages=[["tr","Türkçe"],["en","English"],["de","Deutsch"],["fr","Français"],
    ["es","Español"],["it","Italiano"],["pt","Português"],["nl","Nederlands"],
    ["ar","العربية"],["ru","Русский"],["ja","日本語"],["ko","한국어"],["zh","中文"],
    ["az","Azərbaycanca"],["fa","فارسی"],["el","Ελληνικά"],["hi","हिन्दी"],
    ["pl","Polski"],["sv","Svenska"],["uk","Українська"]];
  const initial=(draft.lyricLanguage || draft.songLanguage || navigator.language || "en").toLowerCase().split(/[-_]/)[0];
  if (/^[a-z]{2,3}$/.test(initial) && !languages.some(([code])=>code===initial)) languages.push([initial,initial.toUpperCase()]);
  for (const [id,label] of languages) lang.add(new Option(label,id));
  lang.value=languages.some(([code])=>code===initial)?initial:"en";
  const variation=control("Writing variation","lyricVariation","select","writingVariation","");
  for (const [id,label] of [["0.55","Focused"],["0.85","Balanced"],["1.1","Exploratory"]])
    variation.add(new Option(label,id));
  variation.value=draft.writingVariation || "0.85";
  const planner=marketSelections.planner;
  const plannerButton=btn("Choose lyric model",()=>browseMarket("planner"),"compact quiet");
  panel.append(el("p",(planner?.name || "Lyric planner · 0.6B · Q8_0")+" · Downloads on first use. Your topic stays on this device.","hint"));
  const message=el("p","","hint");
  message.setAttribute("role","status");
  const write=btn("Generate lyrics",async()=>{
    if (writingLyrics.has(draft)) return;
    if (!topic.value.trim()) {
      message.textContent="Enter a story or theme first.";
      topic.focus();
      return;
    }
    if (draft.previousLyric?.edited && draft.lyricSuggestion?.trim() &&
        !confirm("The new draft will replace your older edited draft. Keep the current one and continue?")) return;
    const args={topic:topic.value.trim(),language:lang.value,temperature:Number(variation.value)};
    if (planner) args.plannerModel=planner.id;
    const pending={args};
    writingLyrics.set(draft,pending);
    refresh();
    try {
      const result=await new Promise((resolve,reject)=>{
        launch("lyrics",args,{resolve,reject,name:"AI lyrics · "+args.language.toUpperCase(),ready:"Lyrics ready for review in Music production."});
      });
      if (draft!==productionDrafts.music) return;
      if (!result?.lyrics?.trim()) throw Error("No lyrics returned. Try a more specific topic.");
      if (draft.lyricSuggestion?.trim()) draft.previousLyric=lyricSnapshot(draft);
      draft.lyricSuggestion=result.lyrics.trim();
      draft.suggestionLanguage=args.language;
      draft.previewEdited=false;
      draft.writerOpen=true;
      draft.lyricError="";
      saveSoon();
    } catch (e) {
      draft.lyricError=e.message;
    } finally {
      writingLyrics.delete(draft);
      $("lyricWriter")?.refresh?.();
    }
  },"compact primary");
  write.id="generateLyrics";
  const controls=el("div",null,"lyricActions");
  controls.append(write,plannerButton);
  panel.append(controls,message);
  const preview=control("Draft · edit before using","lyricPreview","textarea","lyricSuggestion","");
  preview.addEventListener("input",()=>{draft.previewEdited=true;});
  preview.rows=9;
  preview.maxLength=12000;
  preview.dir="auto";
  const actions=el("div",null,"lyricActions");
  function accept(append) {
    const current=$("p_lyrics"), text=preview.value.trim();
    if (!text || !current) return;
    const combined=append && current.value.trim() ? current.value.trimEnd()+"\n\n"+text : text;
    if (combined.length>12000) {
      message.textContent="Shorten the lyrics to 12,000 characters or fewer.";
      return;
    }
    if (!append && current.value.trim() && current.value.trim()!==text && !confirm("Replace the current lyrics with this draft?")) return;
    draft.previewEdited=false;
    current.value=combined;
    current.dispatchEvent(new Event("input",{bubbles:true}));
    const language=$("p_songLanguage");
    language.value=draft.suggestionLanguage || lang.value;
    language.dispatchEvent(new Event("input",{bubbles:true}));
    panel.open=false;
    current.focus();
  }
  const use=btn("Use lyrics",()=>accept(false),"primary compact");
  use.id="useLyrics";
  const append=btn("Append",()=>accept(true),"compact");
  append.id="appendLyrics";
  const previous=btn("Swap drafts",()=>{
    if (writingLyrics.has(draft) || !draft.previousLyric?.text) return;
    const other=draft.previousLyric;
    draft.previousLyric=lyricSnapshot(draft);
    draft.lyricSuggestion=other.text;
    draft.suggestionLanguage=other.language;
    draft.previewEdited=other.edited;
    draft.lyricError="";
    refresh();
    saveSoon();
  },"compact quiet");
  previous.id="swapLyrics";
  previous.title="Switch between this draft and the previous one, keeping edits to both.";
  const saveText=btn("Save lyrics (.txt)",async()=>{
    if (writingLyrics.has(draft) || saveText.disabled) return;
    if (!preview.value.trim()) {
      message.textContent="Enter a draft before saving.";
      return;
    }
    saveText.disabled=true;
    try {
      const file=await saveMusic(new Blob([preview.value],{type:"text/plain;charset=utf-8"}),"Lyrics.txt");
      message.textContent="Saved · "+file;
    } catch (e) {
      message.textContent=e.message;
    } finally {
      saveText.disabled=writingLyrics.has(draft);
    }
  },"compact quiet");
  saveText.id="saveLyricText";
  saveText.title="Save this draft to the current Production folder. Existing files are kept.";
  actions.append(use,append,previous,saveText);
  panel.append(actions);
  function refresh() {
    const busy=writingLyrics.has(draft);
    preview.value=draft.lyricSuggestion || "";
    previous.hidden=!draft.previousLyric?.text;
    preview.parentElement.hidden=actions.hidden=!preview.value && previous.hidden;
    preview.readOnly=busy;
    write.disabled=topic.disabled=lang.disabled=variation.disabled=plannerButton.disabled=
      use.disabled=append.disabled=previous.disabled=saveText.disabled=busy;
    write.textContent=busy ? "Writing…" : preview.value ? "Generate another draft" : "Generate lyrics";
    message.textContent=busy ? "You can keep editing. Check Activity for progress." :
      draft.lyricError || (preview.value ? "Requested language · "+(draft.suggestionLanguage||lang.value).toUpperCase()+" · Your current lyrics stay unchanged until you apply this draft." : "");
  }
  panel.refresh=refresh;
  refresh();
  return panel;
}

// Activity keeps finished suggestions available across tool switches,
// including a job reattached when Production Studio reopens.
async function reviewLyrics(result) {
  const d=productionDrafts.music ??= {};
  if (writingLyrics.has(d)) throw Error("Wait for the current draft or cancel it in Activity.");
  if (d.lyricSuggestion?.trim() && d.lyricSuggestion!==result.lyrics) {
    if (d.previousLyric?.edited && d.previousLyric.text!==result.lyrics &&
        !confirm("Replace your older edited draft with this suggestion?")) return;
    d.previousLyric=lyricSnapshot(d);
  }
  if (["layer","master"].includes(d.mode)) d.mode="compose";
  Object.assign(d,{writerOpen:true,lyricSuggestion:result.lyrics,suggestionLanguage:result.language,
    previewEdited:false,lyricError:""});
  $("jobs").hidden=true;
  enterGoal("music");
  await mountMusic();
  if (page==="production" && goal==="music") {
    showMusicTools(true);
    $("lyricPreview").focus();
  }
  saveSoon();
}

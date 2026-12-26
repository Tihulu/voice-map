import { captions, sections, subtitles, timecode } from "./words.js";
import { recognize } from "./recognize.js";
import { duration } from "./media.js";
import { portable } from "./storage.js";

let language="auto", engine=portable?"browser":"auto", autoPlay=true;
// Market activation also applies when the user has yet to import audio.
export function useBrowserWhisper() { engine="browser"; }
let highlight;
export function followTranscript(position){ highlight?.(position); }
export function closeTranscript() {
  highlight=null;
  const dock=document.getElementById("scriptDock");
  dock.hidden=true;
  dock.replaceChildren();
}
export function transcriptPanel(panel,track,ui) {
  const {node,button,check,select,textLine,group,work,updateJob,validateCommit,mark,transport,
    currentRange,desktop,download,inspector,report,locked}=ui;
  const dock=document.getElementById("scriptDock");
  dock.hidden=false;
  const meta=track.transcript;
  const words=meta?.words || [];
  const {start:clipStart}=track;
  const limit=duration(track);
  const title=node("h3","Transcript");
  const heading=node("div",null,"scriptHeading");
  heading.append(title,node("small",words.length ? words.length.toLocaleString("en")+" words" : "On this device"));
  dock.append(heading);
  const languageField=select("Spoken language",[
    ["auto","Detect language"],["tr","Turkish"],["en","English"],["de","German"],["fr","French"],["es","Spanish"],["it","Italian"],["ar","Arabic"],["ru","Russian"],["pt","Portuguese"],["ja","Japanese"],["zh","Chinese"]
  ],language,v=>language=v);
  const info=textLine("");
  const inspect=async(selected=engine)=>{
    if(selected==="browser" || !desktop?.hexStatus) return null;
    return desktop.hexStatus().catch(()=>null);
  };
  async function describe(){
    const state=await inspect();
    info.textContent=state?.available ?
      "Hex Helper · "+state.engine+" · "+state.model :
      engine==="hex" ? "Install Hex Helper with a multilingual model and connect the desktop engine." :
      "Local Whisper Tiny · 44 MB on first use. Your audio stays on this device.";
  }
  describe();
  const engineField=select("Recognition engine",portable ? [["browser","Whisper Tiny · WASM"]] : [
      ["auto","Automatic · prefer Hex Helper"],
      ["hex","Hex Helper · local install"],
      ["browser","Whisper Tiny · WASM"]
  ],engine,v=>{engine=v;describe()});
  const apply=(data,signal,partial=false)=>{
    if (!partial) validateCommit(signal);
    track.transcript=data;
    mark();
    if (heading.isConnected || ui.active()) inspector();
  };
  const run=button(transport.range?"Transcribe selection":words.length?"Transcribe again":"Transcribe track",()=>
    work("Preparing local speech recognition…",async (signal,{settings:{language,engine}})=>{
      const state=await inspect(engine);
      if(engine==="hex"&&!state?.available)throw Error("Hex Helper was not detected. Connect the desktop app or choose Whisper Tiny.");
      const span=currentRange(track,signal),from=span.first/track.meta.rate,to=span.last/track.meta.rate;
      const local=state?.available?desktop:null;
      const before=words.filter(w=>w.end<=from);
      let last,until=from;
      const merge=()=>({
        words:[...before,...last.words,...words.filter(w=>w.start>=until)].sort((a,b)=>a.start-b.start),
        approximate:!!last.approximate || !!meta?.approximate&&(from>0 || until<limit-.0001)
      });
      const status=(msg,n)=>updateJob(signal,msg,n);
      try {
        await recognize(track,from,to,language,local,signal,status,(data,end)=>{
          last=data;until=end;
          heading.lastChild.textContent=data.words.length.toLocaleString("en")+" words · "+timecode(end).slice(0,8);
        });
      } catch(e) {
        if(last?.words.length) {
          apply(merge(),signal,true);
          if(signal.aborted)throw Error("Stopped. Completed transcript kept through "+timecode(until+clipStart)+".");
        } else if (ui.active()) inspector();
        throw e;
      }
      if(!last?.words.length) {if (ui.active()) inspector();throw Error("No speech detected. Check the selection or choose the spoken language.");}
      apply(merge(),signal);
      return (local?"Hex Helper":"Whisper")+" · "+last.words.length+" words. Click a word to listen.";
    },{targets:[track],settings:{language,engine},resources:engine!=="browser" && desktop ? ["hex"] : []}),"primary");
  const input=node("input");
  input.type="file";
  input.accept=".json,.srt,.vtt";
  input.hidden=true;
  input.onchange=()=>{
    const file=input.files[0];
    if(!file)return;
    input.value="";
    work("Reading captions…",async (signal)=>{
      if(file.size>32e6)throw Error("Choose a caption file smaller than 32 MB.");
      const data=captions(await file.text(),limit);
      signal.throwIfAborted();apply(data,signal);
      return "Captions linked to "+track.name+".";
    },{targets:[track],lane:"file"});
  };
  panel.append(node("h3","Speech to text"),languageField,engineField,info,run,
    check("Play when I click a word",autoPlay,v=>autoPlay=v),
    input,button("Import Hex JSON, SRT or VTT",()=>input.click(),"loadCaptions"));
  if(!words.length) {
    dock.append(textLine("Transcribe the selected track or import timed captions. Click any word here to move the playhead."));
    return;
  }
  const exportFile=(value,ext)=>download(new Blob([value],{type:"text/plain;charset=utf-8"}),track.name+"."+ext);
  panel.append(group(
    button("TXT",()=>exportFile(words.map(w=>w.text).join(" "),"txt")),
    button("SRT",()=>exportFile(subtitles(words,clipStart),"srt")),
    button("JSON",()=>exportFile(JSON.stringify(meta),"json"))
  ),textLine("SRT uses session time. JSON follows the clip. "+(meta.approximate?
    "Word positions are estimated within caption lines.":"Word times are estimated by the speech model.")));
  const list=node("div",null,"scriptCues");
  const search=node("input");
  search.type="search";
  search.placeholder="Find words";
  search.setAttribute("aria-label","Find words in transcript");
  search.spellcheck=false;
  search.autocomplete="off";
  search.setAttribute("autocorrect","off");
  let follow=true;
  const followBox=check("Follow",true,v=>{
    follow=v;
    if(v){search.value="";search.oninput();highlight?.(transport.position);}
  });
  const bar=node("div",null,"scriptSearch");
  bar.append(search,followBox);
  const cues=sections(words);
  const pages=node("div",null,"scriptPages"),counter=node("span");
  let results=cues, pageNo=0,active=-1;
  const pageSize=14;
  const prev=button("Previous",()=>{follow=false;followBox.querySelector("input").checked=false;draw(pageNo-1)});
  const next=button("Next",()=>{follow=false;followBox.querySelector("input").checked=false;draw(pageNo+1)});
  pages.append(prev,counter,next);
  dock.append(bar,list,pages);
  const seek=async rel=>{
    if(locked()) return;
    const time=clipStart+rel;
    if(transport.range && (time<transport.range.from || time>=transport.range.to)){
      transport.range=null;
      ui.refreshRange();
    }
    await transport.seek(time);
    const scroller=document.getElementById("timeline"), ruler=document.getElementById("ruler");
    const cursor=document.getElementById("playhead").offsetLeft;
    const visible=scroller.clientWidth-ruler.offsetLeft;
    if(visible>0 && (cursor<scroller.scrollLeft+ruler.offsetLeft || cursor>scroller.scrollLeft+scroller.clientWidth-16))
      scroller.scrollLeft=Math.max(0,cursor-ruler.offsetLeft-visible*.33);
    if(autoPlay && !transport.playing)await transport.play();
  };
  const fold=s=>s.toLocaleLowerCase(language==="tr"?"tr":"en");
  const draw=page=>{
    const total=Math.ceil(results.length/pageSize);
    pageNo=Math.max(0,Math.min(page,total-1));
    active=-1;
    prev.disabled=pageNo===0;
    next.disabled=pageNo+1>=total;
    counter.textContent=total? (pageNo+1)+" / "+total:"No matches";
    list.replaceChildren();
    const q=fold(search.value.trim());
    for(const cue of results.slice(pageNo*pageSize,(pageNo+1)*pageSize)) {
      const row=node("div",null,"scriptLine");
      const time=button(timecode(cue.start+clipStart).slice(0,8),()=>seek(cue.start),"scriptStamp");
      const body=node("div");
      body.dir="auto";
      for(let i=cue.first;i<=cue.last;i++) {
        const word=words[i];
        const b=button(word.text,()=>seek(word.start),"scriptWord");
        b.dataset.word=i;
        b.title=timecode(word.start+clipStart);
        if(q&&fold(word.text).includes(q)) b.classList.add("found");
        body.append(b," ");
      }
      row.append(time,body);
      list.append(row);
    }
    list.scrollTop=0;
  };
  search.oninput=()=>{
    const q=fold(search.value.trim());
    results=q?cues.filter(s=>fold(s.text).includes(q)):cues;
    if(q){follow=false;followBox.querySelector("input").checked=false;}
    draw(0);
  };
  highlight=position=>{
    const t=position-track.start;
    let lo=0,hi=words.length;
    while(lo<hi){const m=(lo+hi)>>1;if(words[m].start<=t)lo=m+1;else hi=m;}
    const idx=lo>0 && t<words[lo-1].end?lo-1:-1;
    if(idx===active) return;
    if(follow&&idx>=0){
      let a=0,b=cues.length;
      while(a<b){const m=(a+b)>>1;if(cues[m].last<idx)a=m+1;else b=m;}
      const page=Math.floor(a/pageSize);
      if(pageNo!==page)draw(page);
    }
    active=idx;
    list.querySelector('[aria-current]')?.removeAttribute("aria-current");
    const b=list.querySelector('[data-word="'+idx+'"]');
    if(!b)return;
    b.setAttribute("aria-current","true");
    if(follow){
      const box=b.getBoundingClientRect(),outer=list.getBoundingClientRect();
      if(box.bottom>outer.bottom || box.top<outer.top)
        list.scrollTop+=box.top-outer.top-list.clientHeight*.35;
    }
  };
  draw(0);
  highlight(transport.position);
}

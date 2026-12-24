// Track-relative times survive clip moves. No HTML is accepted from a caption file.
const seconds = s => s.replace(",",".").split(":").reduce((n,x)=>n*60+Number(x),0);
export const timecode = t => {
  const ms = Math.round(Math.max(0,t)*1000);
  return [Math.floor(ms/3600000), Math.floor(ms/60000)%60, Math.floor(ms/1000)%60]
    .map(x=>String(x).padStart(2,"0")).join(":")+"."+String(ms%1000).padStart(3,"0");
};
export function cleanWords(rows, length) {
  if (!Array.isArray(rows) || rows.length>300000) throw Error("Invalid transcript length.");
  const output=[];
  for(const row of rows) {
    if(!row || typeof row.text!=="string") continue;
    const {start,end}=row;
    const text=row.text.replace(/\s+/g," ").trim().slice(0,512);
    if(!text || !Number.isFinite(start) || !Number.isFinite(end) ||
        start < 0 || start>=length || end<start) continue;
    output.push({start,end:Math.min(length,Math.max(start+.01,end)),text});
  }
  return output.sort((a,b)=>a.start-b.start);
}
export function normalize(result,length) {
  let words=cleanWords(result.words || [],length);
  if(words.length) return {words, approximate:!!result.approximate};
  const cues=result.segments?.length ? result.segments : [{start:0,end:length,text:result.text}];
  for(const s of cues) {
    if(!s || !Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start<0||
       s.start>=length || s.end<=s.start || typeof s.text!=="string") continue;
    const tokens=s.text.trim().split(/\s+/).filter(Boolean);
    const step=(Math.min(length,s.end)-s.start)/tokens.length;
    for(let i=0;i<tokens.length;i++)
      words.push({text:tokens[i],start:s.start+i*step,end:s.start+(i+1)*step});
  }
  return {words:cleanWords(words,length),approximate:true};
}
export function captions(text,length) {
  text=text.replace(/^\uFEFF/,"").trim();
  let result;
  if(text.startsWith("{")) {
    const data=JSON.parse(text);
    const entries=data.entries || data.items;
    if(Array.isArray(entries)) {
      result={segments:entries.filter(x=>x && x.kind!=="mark" &&
        Number.isFinite(x.start)&&Number.isFinite(x.end)).map(
        x=>({start:x.start/1000,end:x.end/1000,text:x.text}))};
    } else if(Array.isArray(data.transcription)) {
      result={segments:data.transcription.filter(x=>x?.offsets).map(x=>({
        start:x.offsets.from/1000, end:x.offsets.to/1000,text:x.text}))};
    } else result={words:data.words,segments:data.segments,approximate:data.approximate};
  } else {
    const segments=[];
    for(const cue of text.replace(/\r/g,"").split(/\n\s*\n/)) {
      const match=cue.match(/(?:^|\n)((?:\d+:)?\d{2}:\d{2}[.,]\d{1,3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{1,3})[^\n]*\n([\s\S]+)/);
      if(!match) continue;
      segments.push({start:seconds(match[1]),end:seconds(match[2]),text:match[3].replace(/<[^>]*>/g,"")});
    }
    result={segments};
  }
  const normalized=normalize(result,length);
  if(!normalized.words.length)throw Error("No timed speech matches this clip. Import a Hex Helper JSON, SRT or WebVTT file.");
  return normalized;
}
export function sections(words) {
  const cues=[];
  words.forEach((word,index)=>{
    const prev=cues.at(-1);
    if(!prev || word.start-prev.end>1 || word.end-prev.start>6 ||
        prev.text.length+word.text.length>82 || /[.!?。؟]$/.test(prev.text)) {
      cues.push({...word,first:index,last:index});
    } else {
      prev.last=index;
      prev.end=Math.max(prev.end,word.end);
      prev.text+=" "+word.text;
    }
  });
  return cues;
}
export function subtitles(words, offset=0) {
  return sections(words).map((s,i)=>[i+1,timecode(offset+s.start).replace(".",",")+
    " --> "+timecode(offset+s.end).replace(".",","),s.text,""].join("\n")).join("\n");
}
export function cutTranscript(data,from,to) {
  if(!data) return;
  const words=data.words.filter(w=>w.start<to && w.end>from).map(w=>({
    text:w.text,start:Math.max(0,w.start-from),end:Math.min(to,w.end)-from}));
  if(words.length) return {words,approximate:data.approximate};
}
export function restoreTranscript(data, length) {
  if(!data) return;
  if(!Array.isArray(data.w)||data.w.length>300000) throw Error("Invalid saved transcript.");
  const words=cleanWords(data.w.map(w=>({
    start:w?.[0]/1000,end:w?.[1]/1000,text:w?.[2]})),length);
  if(words.length) return {words,approximate:!!data.approximate};
}
export function storeTranscript(data) {
  if(data?.words?.length) return {
    approximate:!!data.approximate,
    w:data.words.map(w=>[Math.round(w.start*1000),Math.round(w.end*1000),w.text])
  };
}

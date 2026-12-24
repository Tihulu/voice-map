import {atRate,pcmHeader} from "./media.js";
import {normalize} from "./words.js";
import {connectModelStore} from "./storage.js";

const rate = 16000;
function encode(pcm) {
  const b=new Uint8Array(44+pcm.length*2), dv=new DataView(b.buffer);
  b.set(new Uint8Array(pcmHeader(rate,1,pcm.length,16)));
  for(let i=0;i<pcm.length;i++)
    dv.setInt16(44+2*i,Math.min(32767,Math.max(-32768,Math.round(pcm[i]*32768))),true);
  return b;
}
function inBrowser(worker,pcm,language,status,signal) {
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason);
    signal.addEventListener("abort",cancel,{once:true});
    const finish=()=>signal.removeEventListener("abort",cancel);
    worker.onerror=e=>{
      finish();
      reject(Error(e.message || "Whisper could not start. Reload the studio and try again."));
    };
    worker.onmessage=({data})=>{
      if(data.type==="progress")return status(data.message);
      finish();
      if(data.type==="done") resolve(data);
      else reject(Error(data.message || "Unable to transcribe this clip."));
    };
    worker.postMessage({language,pcm},[pcm.buffer]);
  });
}
// Read at most 26 seconds. Overlap gives Whisper context at each boundary.
// Each word is owned by the interval containing its midpoint.
export async function recognize(track,from,to,language,local,signal,status,partial) {
  const words=[];
  const total=Math.round(to*rate), begin=Math.round(from*rate);
  const worker=local?null:new Worker(new URL("./whisper-worker.js",import.meta.url),{type:"module"});
  const disconnectStore=worker && connectModelStore(worker);
  let approximate=false;
  const cancel=()=>{if(local)local.cancelHex().catch(()=>{});else worker.terminate()};
  signal.addEventListener("abort",cancel,{once:true});
  try {
    for(let i=begin;i<total;) {
      signal.throwIfAborted();
      const cut=total-i<=26*rate ? total : i+24*rate;
      const a=Math.max(begin,i-rate),b=Math.min(total,cut+rate);
      const x=await atRate(track.blob,track.meta,a,b-a,rate);
      const pcm=x[0];
      let energy=0;
      for(let j=0;j<pcm.length;j++){
        if(x.length===2) pcm[j]=(pcm[j]+x[1][j])/2;
        energy+=pcm[j]*pcm[j];
      }
      signal.throwIfAborted();
      status((local?"Hex Helper":"Whisper")+" · "+Math.floor((i-begin)/rate)+" / "+Math.ceil((total-begin)/rate)+" s",(i-begin)/(total-begin));
      if(energy > pcm.length*1e-9) {
        const res=local? await local.hexTranscribe(encode(pcm),language)
          : await inBrowser(worker,pcm,language,status,signal);
        signal.throwIfAborted();
        const segment=normalize(res,(b-a)/rate);
        if(segment.words.length) approximate ||= segment.approximate;
        for(const word of segment.words){
          const mid=(word.start+word.end)*rate/2+a;
          if(mid<i || mid>=cut) continue;
          const start=word.start+a/rate;
          const end=word.end+a/rate;
          const prev=words.at(-1);
          if(prev && prev.text===word.text && start<prev.end-.05)continue;
          words.push({text:word.text,start,end});
        }
      }
      i=cut;
      partial({words,approximate},cut/rate);
    }
    return {words,approximate};
  } finally {
    signal.removeEventListener("abort",cancel);
    disconnectStore?.();
    worker?.terminate();
  }
}

import { clamp, WaveWriter } from "./media.js";
import {
  dot, normalized, recording, speechPlan, speakerName, exportSpeakers,
} from "./speakers.js";
import { crossfade, retainSolo, separateDuet, withSeparator } from "./duet.js";

const rate = 16000, size = 3 * rate, hop = 2.25 * rate;

function correlation(x, y) {
  return dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y) + 1e-14);
}

// A binary separator leaves a little energy on its second output even for
// solo speech. Test relative energy and independence before opening a branch.
function evidence([a, b]) {
  const x = dot(a, a), y = dot(b, b);
  const balance = Math.min(x,y) / (Math.max(x,y) + 1e-12);
  return balance * (1 - Math.abs(correlation(a,b)));
}

async function describe(samples, encode) {
  const power = dot(samples,samples);
  const threshold = 0.1 * Math.sqrt(power / samples.length);
  let a = 0, b = samples.length;
  while (a < b && Math.abs(samples[a]) <= threshold) a++;
  while (a < b && Math.abs(samples[b-1]) <= threshold) b--;
  const voice = b-a >= 0.35*rate ? await encode(samples.subarray(a,b)) : null;
  return { samples, power, voice };
}

// A second pass on either branch can resolve a quieter pair. Evaluate both
// branches before choosing which one to keep when there are only three seats.
// Never create an output from a copy of its sibling or a residual noise floor.
export async function cascade(x, limit, split, encode, retention, refine=false, blind=false) {
  if (limit === 1) return [await describe(x,encode)];
  const pair = await split(x, limit===2 ? retention : 0);
  if (evidence(pair) < 0.009) return [await describe(x,encode)];
  const roots = [];
  for (const source of pair) roots.push(await describe(source,encode));
  if (limit === 2) return roots;

  async function candidate(root, threshold) {
    const children = await split(root.samples);
    const balance = evidence(children);
    if (balance < threshold) return null;
    const left = await describe(children[0],encode);
    const right = await describe(children[1],encode);
    if (!left.voice || !right.voice) return null;
    const similarity = dot(left.voice,right.voice);
    if (similarity > (blind ? 0.55 : 0.69)) return null;
    return {root, children:[left,right], score:balance*(1-similarity)};
  }
  const choices = [];
  for (const root of roots) {
    const choice = await candidate(root,blind ? 0.12 : 0.035);
    if (choice) choices.push(choice);
  }
  choices.sort((a,b)=>b.score-a.score);
  const result = roots.slice();
  for (const {root,children} of choices) {
    if (result.length >= limit) break;
    if (blind && children.some(child=>result.some(other=>other!==root &&
        (Math.abs(correlation(child.samples,other.samples)) > 0.65 ||
          (other.voice && dot(child.voice,other.voice)>0.60))))) continue;
    result.splice(result.indexOf(root),1,...children);
  }
  // A 1 + 3 first split needs one more level on the crowded side. Require
  // stronger evidence here to avoid treating fragments as a fourth person.
  if (refine && limit===4 && choices.length===1 && result.length===3) {
    let best;
    for (const source of choices[0].children) {
      const choice = await candidate(source,blind ? 0.15 : 0.08);
      if (!choice || choice.score <= (best?.score ?? 0)) continue;
      const others = result.filter(s=>s!==source);
      const repeated = choice.children.some(child=>others.some(other=>
        Math.abs(correlation(child.samples,other.samples)) > 0.8 ||
        (other.voice && dot(child.voice,other.voice)>0.69)));
      if (!repeated) best=choice;
    }
    if (best) result.splice(result.indexOf(best.root),1,...best.children);
  }
  return result;
}

// When a binary split placed some of a speaker in the opposite branch,
// give the two-source model a different pairing. A well-matched, distinct
// pair can refine its estimates. Ignore collapsed or ambiguous re-splits.
export async function refinePairs(sources, split, encode) {
  if (sources.length < 3) return sources;
  const result = sources.slice();
  const pairs = result.length === 4 ? [[0,2],[1,3]] : [[0,2],[1,2],[0,1]];
  for (const [i,j] of pairs) {
    const a=result[i].samples, b=result[j].samples;
    if (evidence([a,b]) < 0.03) continue;
    const pair=await split(a.map((v,k)=>v+b[k]));
    if (evidence(pair) < 0.03) continue;
    const score=(x,y)=>correlation(x,a)+correlation(y,b);
    if (score(pair[1],pair[0])>score(pair[0],pair[1])) pair.reverse();
    const [x,y]=pair;
    if (score(x,y)-score(y,x)<0.48 || Math.min(correlation(x,a),correlation(y,b))<0.38)
      continue;
    const blend=(before,after)=>before.map((v,k)=>v+0.62*(after[k]-v));
    const nextA=await describe(blend(a,x),encode), nextB=await describe(blend(b,y),encode);
    if (nextA.voice && nextB.voice && dot(nextA.voice,nextB.voice)<0.62) {
      result[i]=nextA;
      result[j]=nextB;
    }
  }
  return result;
}

// A one-to-one assignment prevents competing voices from being routed to the
// same lane. Four simultaneous sources and eight profiles need at most 1680
// permutations. A greedy assignment can use up the best match too early.
export function matchVoices(scores) {
  let best = -Infinity, assignment = [];
  const path = [];
  function visit(row, used, score) {
    if (row === scores.length) {
      if (score > best) { best = score; assignment = path.slice(); }
      return;
    }
    for (let lane=0; lane<scores[row].length; lane++) {
      if (used & (1 << lane)) continue;
      path[row]=lane;
      visit(row+1,used | (1 << lane),score+scores[row][lane]);
    }
  }
  visit(0,0,0);
  return assignment;
}

function route(sources, profiles, previous, baseline, limit) {
  // Profiles are learned in the first pass from solo speech where possible.
  // Continuous crosstalk can reveal additional people without a solo turn.
  if (profiles.length >= sources.length && profiles.length < limit && profiles.every(Boolean)) {
    const novel=sources.filter(({voice,samples})=>voice && profiles.every((ref,i)=>{
      const old=previous?.[i];
      const link=old ? correlation(old,samples.subarray(0,old.length)) : 0;
      return dot(voice,ref)<0.2 && link<0.35;
    }));
    for (let i=0;i<novel.length && profiles.length<limit;i++) profiles.push(null);
  }
  while (profiles.length < sources.length) profiles.push(null);
  const scores = sources.map(({samples,voice})=>profiles.map((ref,i)=>{
    const identity = voice && ref ? dot(voice,ref) : ref ? 0 : 0.25;
    const old = previous?.[i];
    const link = old ? correlation(old,samples.subarray(0,old.length)) : 0;
    const solo = baseline[i] ? correlation(baseline[i],samples) : 0;
    return identity + 0.44 * link + 0.12 * solo;
  }));
  const lanes = matchVoices(scores);
  for (let i=0;i<lanes.length;i++) {
    const lane=lanes[i], ref=profiles[lane], voice=sources[i].voice;
    if (!voice) continue;
    if (!ref) profiles[lane]=voice;
    else if (dot(ref,voice)>0.42) {
      for (let k=0;k<ref.length;k++) ref[k]=0.92*ref[k]+0.08*voice[k];
      normalized(ref);
    }
  }
  return lanes;
}

// Reuse a single immutable block for silent stretches. The output grows with
// active speech rather than storing eight full PCM copies of long pauses.
function writerBank(limit) {
  const silence = new Blob([new Uint8Array(size*3)]);
  const writers = Array.from({length:limit},()=>new WaveWriter(rate,1));
  const energies = new Float64Array(limit);
  return {
    add(channels,n) {
      for (let i=0; i<limit; i++) {
        const writer=writers[i], x=channels[i]?.subarray(0,n);
        const energy=x ? dot(x,x) : 0;
        if (energy>0) {
          writer.write([x]);
          energies[i]+=energy;
        } else {
          writer.pieces.push(silence.slice(0,n*3));
          writer.frames+=n;
        }
      }
    },
    finish() {
      const used=writers.filter((_,i)=>energies[i]>1e-8);
      if (!used.length) throw Error("No audible speech found. Check the recording.");
      return used.map((w,i)=>({name:speakerName(i,used.length),blob:w.finish()}));
    },
  };
}

function sections(intervals) {
  let cursor=0;
  return (start,end)=>{
    while (cursor<intervals.length && intervals[cursor].end<=start) cursor++;
    const active=[];
    for (let i=cursor;i<intervals.length && intervals[i].start<end;i++)
      active.push(intervals[i]);
    return active;
  };
}

// At a direct handoff, fade between the two lanes with complementary
// gains. Evaluate from absolute turn edges, even across analysis windows.
const fade = rate / 200;
export function routeTurns(channels, x, start, turns) {
  function shared(left, right) {
    if (!left || !right || left.end !== right.start) return 0;
    return Math.floor(Math.min(fade, left.end-left.start, right.end-right.start)/2);
  }
  for (let k=0; k<turns.length; k++) {
    const turn=turns[k];
    if (turn.channel==null) continue;
    const left=shared(turns[k-1],turn), right=shared(turn,turns[k+1]);
    const a=turn.start-start-left, b=turn.end-start+right;
    const attack=left*2||fade, release=right*2||fade;
    const out=channels[turn.channel];
    for (let i=Math.max(0,a); i<Math.min(x.length,b); i++)
      out[i]=x[i]*Math.min(1,(i-a+0.5)/attack,(b-i-0.5)/release);
  }
}

// Reverb predicts at most a pair. It may miss dense crosstalk entirely.
// Confirm with a separate waveform estimate. Opposite sides of a quick
// speaker handoff do not qualify unless they also have concurrent energy.
export async function crowded(pair,encode,start) {
  if(evidence(pair)<0.075) return [];
  let active=0, both=0;
  const runs=[];
  for(let i=0;i<pair[0].length;i+=1600) {
    const cell=pair.map(x=>x.subarray(i,i+1600));
    if(dot(cell[0],cell[0])+dot(cell[1],cell[1])<1e-5)continue;
    active++;
    if(evidence(cell)<=.08)continue;
    both++;
    const previous=runs.at(-1), end=start+i+cell[0].length;
    if(previous?.end===start+i) previous.end=end;
    else runs.push({start:start+i,end});
  }
  if(both<3 || both<.2*active)return [];
  const left=await describe(pair[0],encode),right=await describe(pair[1],encode);
  return left.voice && right.voice && dot(left.voice,right.voice)<0.5 ? runs : [];
}
async function render(track, plan, retention, progress, checkpoint, split, encode, gpu) {
  const { length, requested, continuous=false }=plan;
  const profiles=plan.profiles.map(v=>v.slice());
  const limit=requested || 8;
  // A second split without any identity anchors often produces fragments
  // of the same two voices. Respect a confident count or a manual override.
  const simultaneous=Math.min(4,requested || Math.max(2,plan.profiles.length));
  const bank=writerBank(limit);
  const speech=sections(plan.turns), overlap=sections(plan.overlaps);
  const count=1+Math.ceil(Math.max(0,length-size)/hop);
  const position=i=>count===1 ? 0 : 16*Math.ceil(i*(length-size)/(16*(count-1)));
  let pending=null, elapsed=0;
  const missing=!profiles.length || (requested>profiles.length && !plan.overlaps.length && (!plan.scan || length<=size*2));
  const ceiling=requested || Math.max(simultaneous,profiles.length);
  for (let w=0;w<count;w++) {
    const fraction=continuous ? w/count : 0.36+0.64*w/count;
    await checkpoint?.(fraction);
    const now=performance.now(), start=position(w);
    const remaining=w>1 ? elapsed*(count-w)/w : 0;
    const eta=remaining>=60000 ? " · ~"+Math.ceil(remaining/60000)+" min left" : "";
    const job=continuous ? "separating up to "+requested+" voices" : "matching voices";
    progress((gpu?"WebGPU / WASM":"WASM")+" · "+job+" · "+(w+1)+" / "+count+eta,fraction);
    const x=await recording(track,start,size);
    const turns=speech(start-fade,start+size+fade), mixed=overlap(start,start+size);
    const channels=Array.from({length:limit},()=>new Float32Array(size));
    routeTurns(channels,x,start,turns);
    const audible=dot(x,x)>1e-8;
    let firstPass;
    if(audible && !mixed.length && !missing && plan.scan) {
      firstPass=await split(x);
      // Keep the original solo turns outside the detected crosstalk.
      mixed.push(...await crowded(firstPass,encode,start));
    }
    if (continuous && audible) {
      let sources=await cascade(x,simultaneous,split,encode,0,true);
      if (plan.refine) sources=await refinePairs(sources,split,encode);
      const lanes=route(sources,profiles,pending,[],ceiling);
      for (let j=0;j<sources.length;j++) channels[lanes[j]].set(sources[j].samples);
    } else if ((mixed.length || missing) && audible) {
      const reuse=(input,amount)=>{
        if (!firstPass || input!==x) return split(input,amount);
        if (amount) retainSolo(input,firstPass,amount);
        return firstPass;
      };
      // When no clear solo turns exist the diarizer cannot count people.
      // Probe both branches of a dense mixture, with stricter energy and
      // identity checks than when the user supplies a count.
      const occupied=mixed.reduce((n,r)=>n+Math.max(0,
        Math.min(start+size,r.end)-Math.max(start,r.start)),0);
      const blind=!requested && plan.scan && simultaneous===2 &&
        (missing || occupied>=0.35*Math.min(size,length-start));
      const sources=await cascade(x,blind?4:simultaneous,reuse,encode,retention,blind,blind);
      // Preserve clean solo turns. Feather the transition into the acoustic
      // separation, with a small margin around uncertain speech boundaries.
      const gate=new Float32Array(size);
      if (missing) gate.fill(1);
      else for(const run of mixed) {
        const a=run.start-start, b=run.end-start, fade=0.10*rate;
        for(let i=Math.max(0,a-fade);i<Math.min(size,b+fade);i++)
          gate[i]=Math.max(gate[i],Math.min(1,1+(i-a)/fade,1+(b-i)/fade));
      }
      for(const lane of channels)
        for(let i=0;i<size;i++) lane[i]*=1-gate[i];
      const lanes=route(sources,profiles,pending,channels,ceiling);
      for(let j=0;j<sources.length;j++) {
        const out=channels[lanes[j]], samples=sources[j].samples;
        for(let i=0;i<size;i++) out[i]+=gate[i]*samples[i];
      }
    }
    if(pending) crossfade(pending,channels);
    const emit=(w+1===count ? length : position(w+1))-start;
    bank.add(channels,emit);
    pending=channels.map(x=>x.subarray(emit));
    elapsed+=performance.now()-now;
  }
  return bank.finish();
}

// A shared mic may contain no solo turns. In this mode every audible window
// is separated directly, without the diarization pass or its overlap gate.
export async function separateOverlap(track,settings,progress,weights,checkpoint,separator=withSeparator) {
  const requested=Number(settings?.count);
  if (![2,3,4].includes(requested)) throw Error("Choose 2, 3 or 4 overlapping voices.");
  if (requested===2) return separateDuet(track,settings,progress,weights,checkpoint);
  const length=Math.round(track.meta.frames*rate/track.meta.rate);
  if (length<0.4*rate) throw Error("Choose at least 0.4 seconds of speech.");
  const plan={length,requested,continuous:true,refine:settings?.refine!==false,profiles:[],turns:[],overlaps:[]};
  return separator(settings,progress,weights,(split,encode,gpu)=>
    render(track,plan,0,progress,checkpoint,split,encode,gpu));
}

export async function separateGroup(track,settings,progress,weights,checkpoint) {
  const retention=clamp(settings?.soloRetention??0.75,0,1);
  if (!Number.isFinite(retention)) throw Error("Choose a valid solo retention.");
  const plan=await speechPlan(
    track,settings?.count,
    (msg,f)=>progress(msg,f==null?undefined:f*0.48),
    weights,checkpoint && (f=>checkpoint(f*0.48)),true,
  );
  plan.scan=settings?.scan!==false;
  if(plan.profiles.length && (plan.requested===1 ||
     (!plan.scan && !plan.overlaps.length && plan.requested<=plan.profiles.length)))
      return exportSpeakers(track,plan.profiles.length,plan.turns,plan.length,progress,checkpoint);
  return withSeparator(settings,progress,weights,async(split,encode,gpu)=>{
    return render(track,plan,retention,progress,checkpoint,split,encode,gpu);
  });
}

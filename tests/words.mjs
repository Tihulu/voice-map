// Pass target/web (the shared browser and desktop build).
import assert from "node:assert/strict";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
const load=file=>import(pathToFileURL(join(process.argv[2]||"web",file)));
const {captions,subtitles,cutTranscript,storeTranscript,restoreTranscript,timecode}=await load("words.js");
const {formatTime}=await load("media.js");
const hex=captions(JSON.stringify({entries:[
  {start:100,end:200,kind:"mark",text:"Bookmark"},
  {start:3400,end:5800,text:"Merhaba dünya"},
  {start:99900,end:100000,text:"Outside"}
]}),10);
assert.equal(hex.words.length,2);
assert.equal(formatTime(hex.words[1].start),"0:04.6");
assert.equal(hex.approximate,true);
assert.equal(timecode(12056.1),"03:20:56.100");
assert.match(subtitles(hex.words,7200),/02:00:03,400 --> 02:00:05,800/);
assert.equal(captions(subtitles(hex.words),10).words.length,2);
assert.equal(captions("WEBVTT\n\n01:02.500 --> 01:04.500\nHello again",70).words[0].start,62.5);
const clip=cutTranscript(hex,3,5);
assert.equal(clip.words.at(-1).end,2);
assert.equal(restoreTranscript(storeTranscript(clip),2).words[1].text,"dünya");
assert.throws(()=>captions("no times",60),/No timed speech/);
console.log("PASS · Hex, SRT, WebVTT, clip offsets and long transcript clocks");

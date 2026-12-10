import test from "node:test";
import assert from "node:assert/strict";
import { melodyFromModel, normalizeBasicPitchNotes, resampleForBasicPitch, transcribeWithBasicPitch, detectVocalTargets, slowBackendNote, BASIC_PITCH_SAMPLE_RATE, PROJECT_MELODY_LIMITS, VOCAL_TARGET_LIMITS } from "../transcription.js";
import { frameTime } from "../contour.js";
test("sorts and converts Basic Pitch notes into portable project schema",()=>{
  assert.deepEqual(normalizeBasicPitchNotes([
    {pitchMidi:72,startTimeSeconds:1.25,durationSeconds:.4},
    {pitchMidi:60,startTimeSeconds:0,durationSeconds:.7}
  ]), [{m:60,t:0,d:.7},{m:72,t:1.25,d:.4}]);
});
test("rejects invalid notes and clamps durations to recording length",()=>{
  assert.deepEqual(normalizeBasicPitchNotes([
    {pitchMidi:60,startTimeSeconds:59.8,durationSeconds:2},
    {pitchMidi:100,startTimeSeconds:0,durationSeconds:.5},
    {pitchMidi:63,startTimeSeconds:-2,durationSeconds:.5},
    {pitchMidi:60,startTimeSeconds:2,durationSeconds:0}
  ]),[{m:60,t:59.8,d:.2}]);
});
test("does not mutate provider events",()=>{
  const events=[{pitchMidi:66,startTimeSeconds:.5,durationSeconds:.3}];
  const before=JSON.stringify(events);
  normalizeBasicPitchNotes(events);
  assert.equal(JSON.stringify(events),before);
});

test("resamples 48 kHz microphone recordings to Basic Pitch's 22,050 Hz", async ()=>{
  const input = {sampleRate:48000,duration:1, getChannelData:()=>new Float32Array(48000)};
  const calls=[];
  class FakeOfflineContext {
    constructor(channels, length, rate){calls.push([channels,length,rate]);this.destination={};}
    createBufferSource(){return {connect:()=>{},start:()=>{},set buffer(value){calls.push(value.sampleRate)}}}
    async startRendering(){return {sampleRate:22050,duration:1,getChannelData:()=>new Float32Array(22050)}}
  }
  const out=await resampleForBasicPitch(input,FakeOfflineContext);
  assert.equal(out.sampleRate,BASIC_PITCH_SAMPLE_RATE);
  assert.deepEqual(calls,[[1,22050,22050],48000]);
});
test("keeps native 22,050 Hz recordings unchanged",async ()=>{
  const input={sampleRate:22050,duration:1,getChannelData:()=>new Float32Array(22050)};
  assert.strictEqual(await resampleForBasicPitch(input),input);
});
test("rejects an empty input rather than attempting to transcribe",async ()=>{
  const input={sampleRate:48000,duration:0,getChannelData:()=>new Float32Array(0)};
  class FakeOfflineContext {constructor(){}}
  await assert.rejects(resampleForBasicPitch(input,FakeOfflineContext),/empty/);
});

// PERF.3: vocal note targets cover the whole recording; project melody keeps the 60 s / 128-note cap.
const manyEvents=(seconds,every)=>Array.from({length:Math.floor(seconds/every)},(_,i)=>({pitchMidi:60+(i%12),startTimeSeconds:i*every,durationSeconds:every*.8}));
test("project melody limits keep the first 60 s and at most 128 notes",()=>{
  const out=normalizeBasicPitchNotes(manyEvents(180,.25),PROJECT_MELODY_LIMITS);
  assert.equal(out.length,128);
  assert.ok(out.every(n=>n.t+n.d<=60));
});
test("vocal target limits keep notes across a 3-minute recording",()=>{
  const out=normalizeBasicPitchNotes(manyEvents(180,.25),{...VOCAL_TARGET_LIMITS,maxSeconds:180});
  assert.equal(out.length,720);
  assert.equal(out.at(-1).t,179.75);
});
test("vocal target limits clip the last note to the recording length",()=>{
  assert.deepEqual(normalizeBasicPitchNotes([{pitchMidi:60,startTimeSeconds:179.8,durationSeconds:2}],{...VOCAL_TARGET_LIMITS,maxSeconds:180}),[{m:60,t:179.8,d:.2}]);
});

// TensorFlow.js's flags, which the stand-ins accept and ignore.
const noEnv=()=>({set(){}});
// A stand-in for the Basic Pitch module whose model hears `pitchAt(t)` (MIDI, NaN when nothing is sung):
// each frame's contour peaks at that pitch and its note activation is high there (TRANS.2 reads both).
function sungModel(seconds,pitchAt,calls=[],backend){
  const contours=[],frames=[];
  for(let r=0;frameTime(r)<seconds;r++){
    const m=pitchAt(frameTime(r)),c=new Array(264).fill(0),f=new Array(88).fill(0);
    if(Number.isFinite(m)){c[Math.round((m-21)*3+1)]=.9;f[Math.round(m)-21]=.7}
    contours.push(c);frames.push(f);
  }
  return async()=>({
    BasicPitch:class{constructor(url){calls.push(url)}async evaluateModel(buffer,onFrames,onProgress){onFrames(frames,frames.map(()=>new Array(88).fill(0)),contours);onProgress(1)}},
    outputToNotesPoly:()=>[],addPitchBendsToNoteEvents:(_c,raw)=>raw,noteFramesToTime:()=>[],env:noEnv,
    ...(backend?{getBackend:()=>backend}:{}),
  });
}
// One sung note per `every` seconds, sung for its first half, alternating between E4 and G4.
const notesEvery=(every,t)=>(t%every)<every/2?[64,67][Math.floor(t/every)%2]:NaN;
const buffer22k=seconds=>({sampleRate:22050,duration:seconds,length:seconds*22050,getChannelData:()=>new Float32Array(1)});
test("transcription refuses recordings over 60 s by default (project melody)",async()=>{
  await assert.rejects(transcribeWithBasicPitch(buffer22k(61),()=>{},{loadModule:sungModel(1,()=>NaN)}),/under 60 seconds/);
});
test("melody transcription with the vocal limits accepts a 3-minute recording and returns notes across it",async()=>{
  const calls=[],progress=[];
  const notes=await transcribeWithBasicPitch(buffer22k(180),p=>progress.push(p),{...VOCAL_TARGET_LIMITS,loadModule:sungModel(180,t=>notesEvery(1,t),calls)});
  assert.equal(notes.length,180);
  assert.ok(Math.abs(notes.at(-1).t-179)<.02);
  assert.deepEqual(notes.slice(0,2).map(n=>n.m),[64,67]);
  assert.deepEqual(progress,[100]);
  assert.equal(calls.length,1);
});
test("project melody transcription (the default) caps notes at 128",async()=>{
  const notes=await transcribeWithBasicPitch(buffer22k(59),()=>{},{loadModule:sungModel(59,t=>notesEvery(.25,t))});
  assert.equal(notes.length,128);
});
test("a note sung to the end of the recording ends with it",async()=>{
  const notes=await transcribeWithBasicPitch(buffer22k(3),()=>{},{loadModule:sungModel(3.5,t=>t>=2.5?67:NaN)});
  assert.equal(notes.length,1);
  assert.equal(notes[0].m,67);
  assert.ok(Math.abs(notes[0].t-2.5)<.02);
  assert.ok(notes[0].t+notes[0].d<=3+1e-9 && notes[0].t+notes[0].d>2.97);
});

test("melody transcription follows the sung line: held notes sustain, slides settle, breaths separate (TRANS.2)",async()=>{
  // C4 held with vibrato and a 120 ms dropout inside it, a 250 ms breath, C4 again, then a 150 ms slide up to E4.
  const pitchAt=t=>t<1.2?(t>=.6&&t<.72?NaN:60+.4*Math.sin(2*Math.PI*5.5*t)):t<1.45?NaN:t<1.95?60:t<2.1?60+4*(t-1.95)/.15:t<2.6?64:NaN;
  const notes=await transcribeWithBasicPitch(buffer22k(2.8),()=>{},{loadModule:sungModel(2.8,pitchAt)});
  assert.deepEqual(notes.map(n=>n.m),[60,60,64]);
  assert.ok(Math.abs(notes[0].t)<.02 && Math.abs(notes[0].d-1.2)<.03,`held through the dropout: ${JSON.stringify(notes[0])}`);
  assert.ok(Math.abs(notes[1].t-1.45)<.02,`the breath separates the repeat: ${JSON.stringify(notes[1])}`);
  assert.ok(notes[2].t<2.03 && Math.abs(notes[2].t+notes[2].d-2.6)<.03,`the slide belongs to E4: ${JSON.stringify(notes[2])}`);
});

test("vocal targets can carry a 0..1 confidence from the note's mean activation; project notes never do",()=>{
  const events=[{pitchMidi:60,startTimeSeconds:0,durationSeconds:.5,amplitude:.734},{pitchMidi:62,startTimeSeconds:.5,durationSeconds:.5,amplitude:1.3},{pitchMidi:64,startTimeSeconds:1,durationSeconds:.5}];
  assert.deepEqual(normalizeBasicPitchNotes(events,{...VOCAL_TARGET_LIMITS,confidence:true}).map(n=>n.c),[.73,1,0]);
  assert.ok(normalizeBasicPitchNotes(events).every(n=>!("c" in n)),"the project schema forbids extra keys");
});
test("detectVocalTargets returns confident notes and the sung pitch contour across the recording",async()=>{
  // Two frames peaking at A4 (MIDI 69, contour bin 145), then a silent frame.
  const peak=Array.from({length:264},(_,b)=>b===145?.9:0),silent=new Array(264).fill(0);
  const load=async()=>({
    BasicPitch:class{async evaluateModel(_b,onFrames,onProgress){onFrames([[0],[0],[0]],[[0],[0],[0]],[peak,peak,silent]);onProgress(1)}},
    outputToNotesPoly:()=>[],addPitchBendsToNoteEvents:(_c,raw)=>raw,
    noteFramesToTime:()=>[{pitchMidi:69,startTimeSeconds:0,durationSeconds:.2,amplitude:.5}],env:noEnv,
  });
  const {notes,contour}=await detectVocalTargets(buffer22k(180),()=>{},{loadModule:load});
  assert.deepEqual(notes,[{m:69,t:0,d:.2,c:.5}]);
  assert.equal(contour.m.length,3);
  assert.ok(Math.abs(contour.m[0]-69)<1e-6 && Math.abs(contour.m[1]-69)<1e-6);
  assert.ok(Number.isNaN(contour.m[2]));
});

test("the page gets a task between the model's windows, so it can draw the progress (REC.1)",async()=>{
  // Like Basic Pitch 1.0.1: evaluateModel reports progress, then awaits evaluateSingleFrame, per window.
  // Each window here resolves at once, so without a task between them nothing else could run until the end.
  const seen=[];let ticks=0;
  const load=async()=>({
    BasicPitch:class{
      async evaluateSingleFrame(){return [[0]]}
      async evaluateModel(_b,onFrames,onProgress){
        for(let i=0;i<4;i++){onProgress(i/4);seen.push(ticks);await this.evaluateSingleFrame();onFrames([[0]],[[0]],[[0]])}
        onProgress(1);
      }
    },
    outputToNotesPoly:()=>[],addPitchBendsToNoteEvents:(_c,raw)=>raw,noteFramesToTime:()=>[],env:noEnv,
  });
  const timer=setInterval(()=>ticks++,0);
  try{await transcribeWithBasicPitch(buffer22k(4),()=>{},{loadModule:load})}finally{clearInterval(timer)}
  assert.ok(seen.at(-1)>seen[0], `timer ticks seen at each window: ${seen}`);
});

// FIX.2: on the Mali GPUs of Pixel phones (Mali-G710 in the Pixel 7, checked on the device), TensorFlow.js's
// packed WebGL kernels give Basic Pitch wrong numbers: a sung phrase of eight notes came back as four notes
// of 0.17 s. Unpacked kernels give the right notes there and are faster on Mali and on an Apple M5, so
// packing is turned off before the model is built, for the melody and for the vocal targets alike.
test("WebGL packing is turned off before Basic Pitch's model is built",async()=>{
  for(const run of [load=>transcribeWithBasicPitch(buffer22k(3),()=>{},{loadModule:load}),load=>detectVocalTargets(buffer22k(3),()=>{},{loadModule:load})]){
    const log=[],model=sungModel(3,()=>64,log);
    const load=async()=>{const m=await model();return {...m,env:()=>({set:(k,v)=>log.push(['set',k,v])})}};
    await run(load);
    assert.deepEqual(log.slice(0,2),[['set','WEBGL_PACK',false],'/vendor/basic-pitch-1.0.1-2/model/model.json']);
  }
});

// FIX.1 (#18): without WebGL, TensorFlow.js runs Basic Pitch on its slow "cpu" backend; progress says which.
test("each progress step names TensorFlow.js's backend, and only the cpu backend is called slow",async()=>{
  const seen=[];
  await transcribeWithBasicPitch(buffer22k(3),(p,b)=>seen.push([p,b]),{loadModule:sungModel(3,()=>64,[],"cpu")});
  assert.deepEqual(seen,[[100,"cpu"]]);
  const fast=[];
  await detectVocalTargets(buffer22k(3),(p,b)=>fast.push(b),{loadModule:sungModel(3,()=>64,[],"webgl")});
  assert.deepEqual(fast,["webgl"]);
  assert.match(slowBackendNote("cpu"),/no WebGL graphics acceleration/);
  assert.doesNotMatch(slowBackendNote("cpu"),/server/);
  assert.match(slowBackendNote("cpu",{server:true}),/server listener is quicker/);
  assert.equal(slowBackendNote("webgl",{server:true}),"");
  assert.equal(slowBackendNote(null),"");
});

// HUM.3: what the model hears of a tune sung `centsAt(t)` cents from concert pitch: the contour's peak split between
// two bins so the pitch between them is kept, the note activation at the nearest key.
const HUM_TUNE=[60,62,64,65,67,65,64,62,60,64,67,72,67,64,62,60,62,64,65,67,69,67,65,64,62,60,59,60,64,62];
function hummed(centsAt,pad=0){
  const contours=[],frames=[],seconds=pad+HUM_TUNE.length*.5+.3;
  for(let r=0;frameTime(r)<seconds;r++){
    const t=frameTime(r)-pad,c=new Array(264).fill(0),f=new Array(88).fill(0);
    if(t>=0&&t%.5<.44&&t/.5<HUM_TUNE.length){
      const m=HUM_TUNE[Math.floor(t/.5)]+centsAt(t)/100,bin=(m-21)*3+1,lo=Math.floor(bin);
      c[lo]=.9*(1-(bin-lo));c[lo+1]=.9*(bin-lo);f[Math.round(m)-21]=.7;
    }
    contours.push(c);frames.push(f);
  }
  return {contours,frames,seconds};
}
test("a take sung flat, or sinking as it goes, is read against its own pitch (HUM.3)",()=>{
  // Flat by 40 cents with every fifth note at 57: against concert pitch those notes round to the key below, so
  // this passes only when the take's fixed offset is taken out, not just its drift.
  const flat=t=>Math.floor(t/.5)%5===4?-57:-40;
  for(const centsAt of [flat,()=>-45,t=>-70*t/15,t=>40-80*t/15]){
    const {contours,frames,seconds}=hummed(centsAt);
    assert.deepEqual(melodyFromModel({contours,frames},seconds).map(n=>n.m),HUM_TUNE);
  }
  // Against concert pitch the flat take's lowest notes and the sinking take's later notes come out a semitone low.
  for(const centsAt of [flat,t=>-70*t/15]){
    const {contours,frames,seconds}=hummed(centsAt);
    assert.notDeepEqual(melodyFromModel({contours,frames},seconds,{tuning:null}).map(n=>n.m),HUM_TUNE);
  }
});
test("requesting the tuned sung line keeps the same notes and clips the line",()=>{
  const {contours,frames,seconds}=hummed(()=>-40);
  const options={maxSeconds:2.5,maxNotes:5};
  const {notes,line}=melodyFromModel({contours,frames},seconds,{...options,withLine:true});
  assert.deepEqual(notes,melodyFromModel({contours,frames},seconds,options));
  assert.deepEqual(notes.map(n=>n.m),HUM_TUNE.slice(0,5));
  assert.equal(line.t.length,line.m.length);
  assert.ok(line.t.at(-1)>2.48&&line.t.at(-1)<=2.5);
  assert.ok(Math.abs(line.m[10]-60)<0.05);
  assert.ok(line.m.some(Number.isNaN));
});
test("the sung line stops at the last kept note when the note cap cuts the melody",()=>{
  const {contours,frames,seconds}=hummed(()=>-40);
  const model={contours,frames}, options={maxSeconds:2.5,withLine:true};
  const full=melodyFromModel(model,seconds,{...options,maxNotes:Infinity});
  const capped=melodyFromModel(model,seconds,{...options,maxNotes:3});
  assert.equal(full.notes.length,5);
  assert.ok(full.line.t.at(-1)>2.48&&full.line.t.at(-1)<=2.5);
  assert.deepEqual(capped.notes,full.notes.slice(0,3));
  const {t,d}=capped.notes.at(-1), end=t+d;
  assert.ok(capped.line.t.at(-1)<=end);
  assert.ok(end-capped.line.t.at(-1)<frameTime(1));
  assert.deepEqual(capped.line.t,full.line.t.slice(0,capped.line.t.length));
  assert.deepEqual(capped.line.m,full.line.m.slice(0,capped.line.t.length));
});
test("silence before a sinking take does not transpose it (HUM.3)",()=>{
  for(const pad of [0,7.3,20]){
    const {contours,frames,seconds}=hummed(t=>-70*t/15,pad);
    assert.deepEqual(melodyFromModel({contours,frames},seconds).map(n=>n.m),HUM_TUNE,`${pad} s of silence first`);
  }
});
test("a take at concert pitch is read exactly as before (HUM.3)",()=>{
  const {contours,frames,seconds}=hummed(()=>0);
  assert.deepEqual(melodyFromModel({contours,frames},seconds),melodyFromModel({contours,frames},seconds,{tuning:null}));
});
test("Transcribe reads the model's onsets: a note struck again at its pitch is two notes, a held one is one (HUM.1)",async()=>{
  // C4 for 1.2 s. Struck again at 0.6 s: the pitch's salience dips just before and the model's onset output peaks there.
  const model=struck=>{
    const contours=[],frames=[],onsets=[];
    for(let r=0;frameTime(r)<1.4;r++){
      const t=frameTime(r),c=new Array(264).fill(0),f=new Array(88).fill(0),o=new Array(88).fill(0);
      if(t<1.2){c[(60-21)*3+1]=struck&&t>=.54&&t<.6?.2:.9;f[60-21]=.7}
      contours.push(c);frames.push(f);onsets.push(o);
    }
    if(struck)onsets[contours.findIndex((_,r)=>frameTime(r)>=.6)][60-21]=.9;
    return async()=>({
      BasicPitch:class{async evaluateModel(buffer,onFrames,onProgress){onFrames(frames,onsets,contours);onProgress(1)}},
      outputToNotesPoly:()=>[],addPitchBendsToNoteEvents:(_c,raw)=>raw,noteFramesToTime:()=>[],env:noEnv,
    });
  };
  const again=await transcribeWithBasicPitch(buffer22k(1.4),()=>{},{loadModule:model(true)});
  assert.deepEqual(again.map(n=>n.m),[60,60]);
  assert.ok(Math.abs(again[1].t-.6)<.05,`the second note starts where it is struck: ${JSON.stringify(again)}`);
  const held=await transcribeWithBasicPitch(buffer22k(1.4),()=>{},{loadModule:model(false)});
  assert.deepEqual(held.map(n=>n.m),[60]);
});

import assert from 'node:assert/strict';
import { build } from 'esbuild';
const { outputFiles } = await build({ entryPoints:['src/ui/components/voice-command-panel.ts'], bundle:true, define:{'import.meta.url':JSON.stringify('file:///test/panel.js')}, platform:'node', format:'esm', write:false, plugins:[{name:'fake-recorder',setup(b){b.onResolve({filter:/native-speech$/},()=>({path:'native',namespace:'native'}));b.onLoad({filter:/.*/,namespace:'native'},()=>({contents:'export async function nativeSpeechSupported(){return globalThis.nativeSupport||false} export class NativeSpeechSession {constructor(text,error,final){this.text=text;this.error=error;this.final=final;globalThis.nativeSession=this;}async start(){}push(){}async pushRecording(samples){globalThis.batchSamples=samples.length;}async finish(){if(globalThis.nativeFailure)throw new Error(globalThis.nativeFailure);globalThis.nativeFinishCalls=(globalThis.nativeFinishCalls||0)+1;return globalThis.nativeText||"hello robot";}cancel(){this.cancelled=true;}}',loader:'js'}));b.onResolve({filter:/audio-recorder$/},()=>({path:'recorder',namespace:'fake'}));b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:`export class AudioRecorder { async start() {} takeSignificantSound(){ const x=!this.heard; this.heard=true; return x; } async stop(){ return globalThis.shortRecording?null:new ArrayBuffer(32044); } destroy(){} }`,loader:'js'}));}}] });
const {openVoiceCommandPanel,recordTimedWords}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
let now=0, id=0; const timers=new Map();
globalThis.setTimeout=(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id};
globalThis.clearTimeout=id=>timers.delete(id); Date.now=()=>now;
globalThis.setInterval=(fn,ms)=>{timers.set(++id,{fn,at:now+ms,interval:ms});return id};globalThis.clearInterval=id=>timers.delete(id);
const flush=async()=>{for(let i=0;i<15;i++)await Promise.resolve()};
async function tick(ms){const end=now+ms;for(;;){const e=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!e)break;now=e[1].at;if(e[1].interval)e[1].at+=e[1].interval;else timers.delete(e[0]);e[1].fn();await flush()}now=end;await flush()}
let dialog, worker;
class Element { checked=false; disabled=false; textContent=''; children=new Map(); setAttribute(){} querySelector(s){if(!this.children.has(s))this.children.set(s,new Element());return this.children.get(s)} showModal(){} close(){} remove(){} }
globalThis.document={hidden:false,createElement(){dialog=new Element();return dialog},body:{appendChild(){}},addEventListener(){},removeEventListener(){}};
globalThis.window={addEventListener(){},removeEventListener(){}};
globalThis.Worker=class { constructor(){worker=this} postMessage(msg){this.last=msg} terminate(){this.terminated=true} reply(data){this.onmessage({data})} };
async function fixture(useNative=false, enableMotion=false, standing=true, timed=false){globalThis.nativeSupport=useNative;let available=true, standRequests=0;const sent=[];const close=openVoiceCommandPanel({timed,stream:()=>({getAudioTracks:()=>[{readyState:'live',enabled:true}]}),available:()=>available,standing:()=>standing&&available,motion:enableMotion?async text=>{sent.push(text);return "sit requested";}:undefined,cancelMotion:()=>{},stand:()=>{standRequests++;}});const el=q=>dialog.querySelector(q);await flush();if(!useNative){assert.equal(worker.last.type,'load');worker.reply({type:'ready'});}return {sent,close,el,get standRequests(){return standRequests;},disconnect(){available=false},sit(){standing=false},stand(){standing=true}}}
async function capture(f){const previous=worker.last;const pending=f.el('[data-listen]').onclick();await flush();await tick(2500);assert.equal(f.el('[data-listen]').textContent,'Stop recording');assert.equal(worker.last,previous,'silence does not stop recording');await f.el('[data-listen]').onclick();await flush();assert.equal(worker.last.type,'transcribe');return {pending}}
let f=await fixture();let c=await capture(f);worker.reply({type:'text',text:'sit'});await c.pending;assert.equal(f.el('[data-text]').textContent,'sit');assert.deepEqual(f.sent,[]);assert.equal(f.el('[data-listen]').disabled,false);
c=await capture(f);worker.reply({type:'text',text:'This is a full sentence.'});await c.pending;assert.equal(f.el('[data-text]').textContent,'This is a full sentence.');assert.deepEqual(f.sent,[]);f.close();
f=await fixture();c=await capture(f);worker.reply({type:'text',text:'Go2 dance'});await c.pending;assert.equal(f.el('[data-text]').textContent,'Go2 dance');assert.deepEqual(f.sent,[]);f.close();
f=await fixture();c=await capture(f);f.disconnect();worker.reply({type:'text',text:'stand'});await c.pending;assert.equal(f.el('[data-text]').textContent,'—');assert.deepEqual(f.sent,[]);f.close();
f=await fixture();c=await capture(f);const old=worker;f.close();old.reply({type:'text',text:'shake'});await c.pending;assert.equal(f.el('[data-text]').textContent,'—');assert.ok(old.terminated);
f=await fixture();c=await capture(f);await tick(61000);await c.pending;assert.ok(worker.terminated);assert.match(f.el('[aria-live=polite][role=status]').textContent,/timed out/);f.close();
console.log('PASS: automatic model preparation, manual Start/Stop recording, sentences and arbitrary text, repeated recordings, no robot actions, disconnect/close cancellation and timeout');

f=await fixture(true);let recording=f.el('[data-listen]').onclick();await flush();await tick(1000);globalThis.nativeSession.text('hello');assert.equal(f.el('[data-text]').textContent,'hello');assert.equal(f.el('[data-listen]').textContent,'Stop recording');await f.el('[data-listen]').onclick();await recording;assert.equal(f.el('[data-text]').textContent,'hello robot');assert.deepEqual(f.sent,[]);assert.ok(globalThis.nativeSession.cancelled);f.close();
f=await fixture(true);recording=f.el('[data-listen]').onclick();await flush();f.close();await recording;assert.ok(globalThis.nativeSession.cancelled);assert.deepEqual(f.sent,[]);
console.log('PASS: native panel partial text during recording, manual Stop final text, zero robot actions and close cancellation');

globalThis.nativeText='sit';
f=await fixture(true,true);globalThis.nativeFinishCalls=0;recording=f.el('[data-listen]').onclick();await flush();await tick(1000);const live=globalThis.nativeSession;live.text('sit');live.text('sit');await recording;assert.deepEqual(f.sent,['sit'],'live sit runs once without pressing Stop recording');assert.equal(globalThis.nativeFinishCalls,0,'live command does not wait for final recognition');assert.ok(live.cancelled);f.close();
globalThis.shortRecording=true;f=await fixture(true,true);recording=f.el('[data-listen]').onclick();await flush();globalThis.nativeSession.text('sit');await recording;assert.deepEqual(f.sent,['sit'],'recognized short word is not rejected by WAV minimum duration');f.close();globalThis.shortRecording=false;
f=await fixture(true,true);recording=f.el('[data-listen]').onclick();await flush();await tick(500);const beforeStand=globalThis.nativeSession;f.el('[data-stand]').onclick();beforeStand.text('sit');await recording;assert.equal(f.standRequests,1);assert.deepEqual(f.sent,[]);assert.ok(beforeStand.cancelled);f.close();
f=await fixture(true,true,false);assert.equal(f.el('[data-standing]').hidden,false);assert.equal(f.el('[data-listen]').disabled,true);await f.el('[data-listen]').onclick();assert.deepEqual(f.sent,[]);f.stand();await tick(200);assert.equal(f.el('[data-standing]').hidden,true);assert.equal(f.el('[data-listen]').disabled,false);f.close();
f=await fixture(true,true);recording=f.el('[data-listen]').onclick();await flush();await tick(500);f.sit();await tick(200);await recording;assert.ok(globalThis.nativeSession.cancelled);assert.deepEqual(f.sent,[]);assert.equal(f.el('[data-listen]').disabled,true);f.close();
f=await fixture(false,true);c=await capture(f);const pendingWorker=worker;f.sit();await tick(200);pendingWorker.reply({type:'text',text:'sit'});await c.pending;assert.deepEqual(f.sent,[]);f.close();
assert.equal(timers.size,0);
console.log('PASS: live command runs once without final wait; Stand button cancels recording; red standing gate; recording blocked until standing; posture loss cancels recording and pending transcription');

// Timed recording never acts on a partial result and does not end early.
globalThis.nativeText='please SIT down';
f=await fixture(true,true,true,true);
assert.equal(f.el('[data-duration]').value,'3');
recording=f.el('[data-listen]').onclick();await flush();
assert.equal(f.el('[data-duration]').disabled,true);
await tick(2999);assert.deepEqual(f.sent,[]);assert.equal(f.el('[data-listen]').textContent,'Cancel recording');
await tick(1);await recording;
assert.deepEqual(f.sent,['please SIT down']);assert.ok(globalThis.batchSamples>0);
assert.equal(f.el('[data-duration]').disabled,false);f.close();

f=await fixture(false,true,true,true);f.el('[data-duration]').value='5';
recording=f.el('[data-listen]').onclick();await flush();await tick(4900);
assert.equal(worker.last.type,'load');assert.deepEqual(f.sent,[]);
await tick(100);assert.equal(worker.last.type,'transcribe');
worker.reply({type:'text',text:'situation'});await recording;assert.deepEqual(f.sent,['situation']);
worker.reply({type:'text',text:'sit'});assert.deepEqual(f.sent,['situation'],'no duplicate motion');f.close();

for(const value of ['0','61','-1','NaN','1.5','']) {
  f=await fixture(true,true,true,true);f.el('[data-duration]').value=value;
  await f.el('[data-listen]').onclick();assert.deepEqual(f.sent,[]);
  assert.match(f.el('[aria-live=polite][role=status]').textContent,/1 to 60/);f.close();
}
f=await fixture(true,true,true,true);recording=f.el('[data-listen]').onclick();await flush();await tick(500);
await f.el('[data-listen]').onclick();await recording;await tick(4000);assert.deepEqual(f.sent,[]);f.close();
f=await fixture(true,true,true,true);recording=f.el('[data-listen]').onclick();await flush();await tick(500);
f.el('[data-stop]').onclick();await recording;await tick(4000);assert.deepEqual(f.sent,[]);f.close();
f=await fixture(true,true,true,true);recording=f.el('[data-listen]').onclick();await flush();f.sit();await tick(200);await recording;assert.deepEqual(f.sent,[]);f.close();
assert.equal(timers.size,0);
console.log('PASS: timed recording defaults to 3 seconds; custom durations; full-clip native and worker transcription; no early/duplicate motion; invalid times and Stop/Cancel/posture cancellation');

globalThis.nativeSupport=true;globalThis.nativeText='please sit';let automaticMotion=0;
let timedCapture=recordTimedWords({stream:()=>({getAudioTracks:()=>[{readyState:'live',enabled:true}]}),available:()=>true,standing:()=>true,motion:async()=>{automaticMotion++;return 'bad';}},3);
assert.equal(dialog.className,'program-listen-status');
assert.match(dialog.innerHTML, /<div hidden>/);
await flush();await tick(2999);assert.equal(automaticMotion,0);await tick(1);
assert.equal(await timedCapture.result,'please sit');assert.equal(automaticMotion,0,'notebook capture returns words; student code chooses motion');
timedCapture=recordTimedWords({stream:()=>({getAudioTracks:()=>[{readyState:'live',enabled:true}]}),available:()=>true,standing:()=>true},3);
const cancelledCapture=assert.rejects(timedCapture.result,/cancelled/);await flush();timedCapture.close();await cancelledCapture;assert.equal(timers.size,0);
console.log('PASS: notebook timed recorder returns text without automatic motion and rejects cancelled captures');

// Program listening has no second modal, duration choice, or Record click.
globalThis.nativeSupport=false;
timedCapture=recordTimedWords({stream:()=>({getAudioTracks:()=>[{readyState:'live',enabled:true}]}),available:()=>true,standing:()=>true},3);
const speechFailure=assert.rejects(timedCapture.result,/Model not cached/);
await flush();worker.reply({type:'error',message:'Model not cached; offline'});
await speechFailure;await flush();assert.equal(timers.size,0);
console.log('PASS: program speech failure preserves its actual cause instead of asking for another Record click.');

// Standing can change while native speech support is being prepared.
globalThis.nativeSupport=true;let standingNow=true;
timedCapture=recordTimedWords({stream:()=>({getAudioTracks:()=>[{readyState:'live',enabled:true}]}),available:()=>true,standing:()=>standingNow},5);
standingNow=false;await flush();await tick(200);
assert.match(dialog.querySelector('[aria-live=polite][role=status]').textContent,/Waiting for Go2/);
standingNow=true;await tick(200);await tick(4999);
assert.equal(dialog.querySelector('[data-listen]').textContent,'Cancel recording');
await tick(1);assert.equal(await timedCapture.result,'please sit');
assert.equal(timers.size,0);
console.log('PASS: automatic recording resumes after standing confirmation and captures the requested 5 seconds.');

for (const message of ['No speech detected','No speech recognized.','Microphone permission denied']) {
 globalThis.nativeFailure=message;
 timedCapture=recordTimedWords({stream:()=>({getAudioTracks:()=>[{readyState:'live',enabled:true}]}),available:()=>true,standing:()=>true},3);
 const result=message.startsWith('No speech') ? timedCapture.result.then(text=>assert.equal(text,'')) : assert.rejects(timedCapture.result,/permission denied/);
 await flush();await tick(3000);await result;await flush();
 assert.equal(timers.size,0);
}
globalThis.nativeFailure=null;
console.log('PASS: silence returns empty words; real speech failures still reject.');

import assert from 'node:assert/strict';
import {build} from 'esbuild';
async function load(path) {
  const {outputFiles} = await build({entryPoints:[path],bundle:true,platform:'node',format:'esm',write:false,define:{'import.meta.url':JSON.stringify('file:///test/panel.js')}});
  return import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
}
const {PersonPresence} = await load('src/ui/person-presence.ts');
const gate = new PersonPresence();
assert.equal(gate.update(true,true,0),false);
assert.equal(gate.update(true,true,600),false);
assert.equal(gate.update(true,true,1200),true);
assert.equal(gate.update(true,true,2400),false);
assert.equal(gate.update(false,true,2700),false);
assert.equal(gate.update(false,true,3700),false);
assert.equal(gate.update(false,true,4800),false);
assert.equal(gate.update(true,true,5100),false);
assert.equal(gate.update(true,true,6200),true);
gate.reset();
assert.equal(gate.update(true,true,0),false);
assert.equal(gate.update(true,true,2000),false,'missing frames do not prove sustained presence');
assert.equal(gate.update(true,false,2300),false,'sitting/connection gate resets');
assert.equal(gate.update(true,true,2600),false);
assert.equal(gate.update(true,true,3700),true);
console.log('PASS: sustained person detection, no repeated greeting, clear-view rearm, frame gaps and sitting gate');

const {openPersonDetectionPanel} = await load('src/ui/components/person-detection-panel.ts');
let now=0, next=0, worker, dialog;
const intervals = new Map(), timeouts = new Map(), listeners = new Map();
globalThis.performance={now:()=>now};
globalThis.setInterval=fn=>{intervals.set(++next,fn);return next;};
globalThis.clearInterval=id=>intervals.delete(id);
globalThis.setTimeout=fn=>{timeouts.set(++next,fn);return next;};
globalThis.clearTimeout=id=>timeouts.delete(id);
class Element {
  children=new Map(); textContent=''; disabled=false; readyState=2; currentTime=0; videoWidth=640; videoHeight=480;
  setAttribute(){} showModal(){} close(){} remove(){this.removed=true;} pause(){} async play(){}
  querySelector(q){if(!this.children.has(q))this.children.set(q,new Element());return this.children.get(q);}
}
globalThis.document={hidden:false,baseURI:'http://localhost/',createElement(){dialog=new Element();return dialog;},body:{appendChild(){}},addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
globalThis.window={addEventListener(){},removeEventListener(){}};
globalThis.createImageBitmap=async()=>({close(){}});
globalThis.Worker=class {constructor(){worker=this;}postMessage(data){this.last=data;}terminate(){this.terminated=true;}reply(data){this.onmessage({data});}};
async function fixture(greetImpl=async()=>{}){
  let available=true, sitting=true, stops=0, greetings=0;
  const track={readyState:'live',enabled:true,muted:false};
  const stream={getVideoTracks:()=>[track]};
  const close=openPersonDetectionPanel({stream:()=>stream,available:()=>available,sitting:()=>sitting,stand:()=>stops++,prepare:async()=>{},greet:async()=>{greetings++;await greetImpl();},cancelPrepare:()=>{}});
  const el=q=>dialog.querySelector(q);
  await el('[data-start]').onclick();worker.reply({type:'ready'});
  return {el,close,worker,get stops(){return stops;},get greetings(){return greetings;},disconnect(){available=false;},stand(){sitting=false;}};
}
async function tick(f,ms,people=1,reply=true){now+=ms;f.el('[data-camera]').currentTime+=ms/1000;for(const fn of intervals.values())await fn();await Promise.resolve();await Promise.resolve();if(reply&&f.worker.last.type==='frame')f.worker.reply({type:'result',id:f.worker.last.id,people});for(let i=0;i<10;i++)await Promise.resolve();}
let f=await fixture();
await tick(f,300);await tick(f,600);await tick(f,600);
assert.match(f.el('[data-result]').textContent,/Shake Hand requested/);
assert.equal(f.stops,0);assert.equal(f.greetings,1);
const greeting=f.el('[data-result]').textContent;
await tick(f,600);assert.equal(f.el('[data-result]').textContent,greeting);
f.close();assert.ok(f.worker.terminated);assert.equal(intervals.size,0);assert.equal(timeouts.size,0);
f=await fixture();await tick(f,300);f.stand();await tick(f,1200);assert.doesNotMatch(f.el('[data-result]').textContent,/Shake Hand requested/);f.close();
f=await fixture();await tick(f,300);f.disconnect();await tick(f,300);assert.ok(f.worker.terminated);assert.match(f.el('[data-status]').textContent,/connection lost/);f.close();
f=await fixture();await tick(f,300);await tick(f,1200,1,false);f.el('[data-pause]').onclick();f.worker.reply({type:'result',id:f.worker.last.id,people:1});assert.equal(f.stops,1);assert.doesNotMatch(f.el('[data-result]').textContent,/Shake Hand requested/);assert.ok(f.worker.terminated);f.close();
f=await fixture();await tick(f,300);await tick(f,1200,1,false);now+=2000;f.worker.reply({type:'result',id:f.worker.last.id,people:1});assert.doesNotMatch(f.el('[data-result]').textContent,/Shake Hand requested/);f.close();
f=await fixture();document.hidden=true;listeners.get('visibilitychange')();assert.ok(f.worker.terminated);assert.equal(intervals.size,0);document.hidden=false;
console.log('PASS: one-shot greeting panel, sitting requirement, disconnect, Stop and background cancellation, stale-result rejection');

// Preparation must finish before starting the detector, and Close cancels it.
let finishPreparation, cancelledPreparation=0;
const previousWorker=worker;
const closePreparing=openPersonDetectionPanel({
 stream:()=>({getVideoTracks:()=>[{readyState:'live',enabled:true,muted:false}]}),
 available:()=>true,sitting:()=>false,stand:()=>{},greet:async()=>{},
 prepare:()=>new Promise(resolve=>{finishPreparation=resolve;}),
 cancelPrepare:()=>{cancelledPreparation++;},
});
const preparing=dialog.querySelector('[data-start]').onclick();
assert.equal(worker,previousWorker,'model does not start before posture preparation');
closePreparing();finishPreparation();await preparing;
assert.equal(worker,previousWorker,'cancelled posture preparation cannot start detection');
assert.ok(cancelledPreparation>0);
console.log('PASS: detection waits for posture preparation and closing cancels delayed startup');

let finishGreeting;
f=await fixture(()=>new Promise(resolve=>{finishGreeting=resolve;}));await tick(f,300);await tick(f,600);await tick(f,600);assert.equal(f.greetings,1);f.el('[data-pause]').onclick();finishGreeting();for(let i=0;i<10;i++)await Promise.resolve();assert.equal(f.stops,1);assert.doesNotMatch(f.el('[data-result]').textContent,/Shake Hand requested/);assert.equal(intervals.size,0);f.close();
console.log('PASS: Stop detection requests Stand and ignores delayed greeting completion');

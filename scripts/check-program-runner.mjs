import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/program-runner.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {ProgramRunner,parseProgram}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const make=steps=>({format:'go2-pocket-program',version:1,name:'Test',steps});
const fixture=()=>{const f={calls:[],available:true};f.runner=new ProgramRunner({available:()=>f.available,motion:async(a,s)=>{f.calls.push([a,s]);return a==='wait_for_words'?'please sit':'';},person:async()=>true,cancel:()=>f.calls.push(['cancel']),stop:()=>f.calls.push(['stop']),progress:()=>{}});return f;};
let exports=[make([{action:'stand'},{action:'walk_forward',seconds:1},{action:'wait',seconds:1},{action:'walk_backward',seconds:1},{action:'shake'}]),make([{action:'words',seconds:3},{action:'if_words',contains:'sit',then:[{action:'sit'}],otherwise:[]}]),make([{action:'person',seconds:20,then:[{action:'shake'}]}]),make([{action:'backflip'}])];
try { exports.push(...JSON.parse(await readFile(join(tmpdir(),'go2-exported-programs.json'),'utf8'))); }
catch(error) { if(error.code !== 'ENOENT') throw error; }
for(const p of exports){parseProgram(JSON.stringify(p));const f=fixture();await f.runner.run(p,true);assert.deepEqual(f.calls,[]);}
for(const step of [{action:'eval',code:'dog.move()'},{action:'walk_forward',seconds:4},{action:'wait',seconds:Infinity},{action:'words',seconds:1.5},{action:'stand',api:999},{action:'if_words',contains:'',then:[]}])assert.throws(()=>parseProgram(JSON.stringify(make([step]))));
assert.throws(()=>parseProgram(JSON.stringify(make(Array.from({length:6},()=>({action:'walk_forward',seconds:3}))))));
let f=fixture();await f.runner.run(make([{action:'words',seconds:3},{action:'if_words',contains:'sit',then:[{action:'sit'}],otherwise:[{action:'shake'}]},{action:'stop'},{action:'walk_forward',seconds:1}]));
assert.deepEqual(f.calls.map(c=>c[0]),['wait_for_words','sit','cancel','stop']);
// Stop must settle the run even if the action never responds.
for(const disconnect of [false,true]){
 let sent=0,cancel=0,stop=0,available=true;
 const r=new ProgramRunner({available:()=>available,motion:()=>{sent++;return new Promise(()=>{});},person:async()=>false,cancel:()=>cancel++,stop:()=>stop++,progress:()=>{}});
 const running=r.run(make([{action:'walk_forward',seconds:1},{action:'shake'}]));
 const rejection=assert.rejects(running,/cancelled/);
 if(disconnect)available=false;else r.cancel();
 await rejection;assert.equal(sent,1);assert.equal(cancel,1);assert.equal(stop,1);
}
f=fixture();f.runner=new ProgramRunner({available:()=>true,motion:async()=>{throw new Error('transport failed');},person:async()=>false,cancel:()=>f.calls.push('cancel'),stop:()=>f.calls.push('stop'),progress:()=>{}});
await assert.rejects(f.runner.run(make([{action:'stand'}])),/transport failed/);assert.deepEqual(f.calls,['cancel','stop']);
console.log('PASS: program validation, preview sends nothing, word branching, Stop, limits, failed actions and lost connection checked with fake hardware.');

const order=[];
const immediate=new ProgramRunner({available:()=>true,motion:async action=>{order.push(action)},person:async()=>{order.push('detect');return true},cancel:()=>{},stop:()=>{},progress:()=>{}});
await immediate.run(make([{action:'person',seconds:20,then:[{action:'shake'}]}]));
assert.deepEqual(order,['sit','detect','shake']);
console.log('PASS: sit before detection and react immediately without waiting for the timeout.');
const silenceActions=[];
const silent=new ProgramRunner({available:()=>true,motion:async action=>{silenceActions.push(action);return ''},person:async()=>false,cancel:()=>{},stop:()=>{},progress:()=>{}});
await silent.run(make([{action:'words',seconds:3},{action:'if_words',contains:'sit',then:[{action:'sit'}],otherwise:[]},{action:'stand'}]));
assert.deepEqual(silenceActions,['wait_for_words','stand']);
console.log('PASS: empty words skip the matched action and continue to the next step.');
const noPerson=[];
const customPersonWait=new ProgramRunner({available:()=>true,motion:async action=>{noPerson.push(action)},person:async seconds=>{noPerson.push(seconds);return false},cancel:()=>{},stop:()=>{},progress:()=>{}});
await customPersonWait.run(make([{action:'person',seconds:5,then:[{action:'shake'}]}]));
assert.deepEqual(noPerson,['sit',5,'stand']);
console.log('PASS: person wait uses the program duration, then stands without greeting when nobody appears.');

// A normal pause never engages the red Stop latch. Explicit Stop still ends the file.
for (const kind of ['normal','explicit','failed halt']) {
  const events=[];
  const runner=new ProgramRunner({available:()=>true, motion:async a=>{events.push(a);},
    person:async()=>false, cancel:()=>{}, progress:()=>{}, stop:()=>events.push('latch'),
    finish:()=>{events.push('halt');if(kind==='failed halt')throw new Error('halt failed');}});
  const p=make([{action:'stand'},{action:'wait',seconds:.1},
    ...(kind==='explicit'?[{action:'stop'}]:[]),{action:'sit'}]);
  await runner.run(p,true);
  assert.deepEqual(events,[]);
  if(kind==='failed halt')await assert.rejects(runner.run(p),/halt failed/);
  else await runner.run(p);
  assert.deepEqual(events,kind==='explicit'?['stand','latch']:
    kind==='normal'?['stand','sit','halt']:['stand','sit','halt','latch']);
}
console.log('PASS: normal finish, explicit Stop, and failed halt fallback.');

const messages = [];
const turnPreview = new ProgramRunner({progress: message=>messages.push(message)});
await turnPreview.run(make([{action:'move',vx:0,vy:0,wz:1.28,seconds:2.5}]),true);
assert.ok(messages.includes('Turn left 1.28 rad/s for 2.5s'));
assert.ok(!messages.some(message=>/forward|sidestep/i.test(message)));

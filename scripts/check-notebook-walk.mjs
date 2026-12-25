import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/notebook-walk.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {NotebookWalkRunner}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
function fixture(hook=()=>{}) {
 let time=0,available=true;const calls=[];
 const walker=new NotebookWalkRunner({available:()=>available,
  stand:async()=>{calls.push(['stand',time]);},freeWalk:()=>calls.push(['mode',time]),
  send:(axis,rx)=>calls.push(['move',time,axis,rx]),halt:()=>calls.push(['halt',time]),
  now:()=>time,sleep:async ms=>{time+=ms;hook(walker,time,()=>{available=false;});}});
 return {walker,calls};
}
for(const direction of ['forward','backward']) {
 const f=fixture();await f.walker.run(direction,1);
 const moves=f.calls.filter(x=>x[0]==='move');
 assert.equal(moves.length,20);assert.ok(moves.every(x=>x[2]===(direction==='forward'?1:-1)));
 assert.deepEqual(f.calls.slice(0,2).map(x=>x[0]),['stand','mode']);
 assert.deepEqual(f.calls.at(-1),['halt',1300]);
}
for(const seconds of [0,-1,3.1,NaN,Infinity]) {
 const f=fixture();await assert.rejects(f.walker.run('forward',seconds));assert.equal(f.calls.length,0);
}
let f=fixture((walker,time)=>{if(time>=500)walker.cancel();});
await assert.rejects(f.walker.run('forward',1),/cancelled/);
assert.equal(f.calls.filter(x=>x[0]==='halt').length,1);
assert.ok(!f.calls.some(x=>x[0]==='move'&&x[1]>=500));
f=fixture((_walker,time,disconnect)=>{if(time>=500)disconnect();});
await assert.rejects(f.walker.run('backward',1),/disconnected/);
assert.equal(f.calls.at(-1)[0],'halt');
f=fixture(walker=>walker.cancel());await assert.rejects(f.walker.run('forward',1));
assert.ok(!f.calls.some(x=>x[0]==='move'));
console.log('PASS: 1-second forward/backward windows, automatic halt, duration bounds, cancellation and disconnect; fake robot only');
for(const yaw of [1.28,-1.28,1.5,-1.5]){
 const {walker,calls}=fixture();
 await walker.turn(yaw,2.5);
 const ticks=calls.filter(c=>c[0]==='move');
 assert.equal(ticks.length,50);
 assert.ok(ticks.every(c=>c[2]===0 && c[3]===-yaw/1.5));
 assert.deepEqual(calls.at(-1),['halt',2800]);
}
for(const [yaw,t] of [[0,1],[NaN,1],[1.51,1],[1,3.1],[1,0]]) {
 const {walker,calls}=fixture();
 await assert.rejects(walker.turn(yaw,t));
 assert.deepEqual(calls,[]);
}
for(const disconnect of [true,false]){
 const {walker,calls}=fixture((w,t,offline)=>{if(t>=500)disconnect?offline():w.cancel()});
 await assert.rejects(walker.turn(1,1));
 assert.equal(calls.filter(c=>c[0]==='halt').length,1);
 assert.ok(!calls.some(c=>c[0]==='move'&&c[1]>=500));
}
console.log('PASS: joystick turns in both directions, no translation, bounds, cancel and disconnect.');

import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/notebook-walk.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {NotebookWalkRunner}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
function fixture(hook=()=>{}) {
 let time=0,available=true;const calls=[];
 const walker=new NotebookWalkRunner({available:()=>available,
  stand:async()=>{calls.push(['stand',time]);},freeWalk:()=>calls.push(['mode',time]),
  send:axis=>calls.push(['move',time,axis]),halt:()=>calls.push(['halt',time]),
  now:()=>time,sleep:async ms=>{time+=ms;hook(walker,time,()=>{available=false;});}});
 return {walker,calls};
}
for(const direction of ['forward','backward']) {
 const f=fixture();await f.walker.run(direction,1);
 const moves=f.calls.filter(x=>x[0]==='move');
 assert.equal(moves.length,20);assert.ok(moves.every(x=>x[2]===(direction==='forward'?.12:-.12)));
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

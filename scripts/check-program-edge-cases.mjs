import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/program-runner.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {parseProgram,ProgramRunner}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const folder=new URL('../examples/program-tests/',import.meta.url);
const names=['01-voice-branches','02-person-then-voice','03-movement-and-stop-barrier'];
const programs=await Promise.all(names.map(async name=>parseProgram(await readFile(new URL(name+'.go2program',folder),'utf8'))));
function fixture(words=[],people=[]){
 const calls=[],log=[];
 const runner=new ProgramRunner({available:()=>true,motion:async(a,s)=>{calls.push([a,s]);return a==='wait_for_words'?(words.shift()??''):undefined},person:async s=>{calls.push(['detect',s]);return people.shift()??false},cancel:()=>calls.push(['cancel']),stop:()=>calls.push(['stop']),progress:m=>log.push(m)});
 return {runner,calls,log};
}
for(const program of programs)for(const text of ['', 'please SIT down', 'situation','shake','lay down']){
 const f=fixture();await f.runner.run(program,true,text,true);assert.deepEqual(f.calls,[]);
}
let f=fixture(['sit','']);await f.runner.run(programs[0]);
assert.equal(f.calls.filter(([a])=>a==='sit').length,1,'empty second recording must not reuse first sit');
assert.deepEqual(f.calls.filter(([a])=>a==='wait_for_words').map(([,s])=>s),[3,5]);
f=fixture(['shake','lay down']);await f.runner.run(programs[0]);
assert.equal(f.calls.filter(([a])=>a==='shake').length,1);assert.equal(f.calls.filter(([a])=>a==='laydown').length,1);
f=fixture([], [false,false]);await f.runner.run(programs[1]);
assert.deepEqual(f.calls.slice(0,6).map(([a])=>a),['sit','detect','stand','sit','detect','stand']);
assert.deepEqual(f.calls.filter(([a])=>a==='detect').map(([,s])=>s),[12,3]);
f=fixture(['shake'],[true,false]);await f.runner.run(programs[1]);
assert.equal(f.calls.filter(([a])=>a==='shake').length,1);
f=fixture();await f.runner.run(programs[2]);
assert.equal(f.calls.filter(([a])=>a==='walk_forward').length,2);
assert.equal(f.calls.filter(([a])=>a==='walk_backward').length,2);
assert.equal(f.calls.filter(([a])=>a==='shake').length,0,'Stop prevents the deliberately unreachable steps');
for(const name of ['REJECT-walk-too-long','REJECT-fractional-recording']){
 const content=await readFile(new URL('reject-tests/'+name+'.go2program',folder),'utf8');
 assert.throws(()=>parseProgram(content),/Invalid duration/);
}
console.log('PASS: 3 valid files; 15 previews with zero robot calls; empty second recording, compact words, timed person branches, stop barrier; 2 invalid files rejected. Fake hardware only.');

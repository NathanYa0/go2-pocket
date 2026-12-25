import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/speech-motions.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {matchSpeechMotion,StandingMotionRunner,confirmedStanding,PERSON_GREETING}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
for(const text of ['sit','Set.','seat!','sit down','set down','seat down'])assert.equal(matchSpeechMotion(text)?.name,'sit');
for(const text of ["don't sit",'do not sit','sit or stand','set a timer','sitting','stand','stop','six','sick','please sit'])assert.equal(matchSpeechMotion(text),undefined);
const motion=matchSpeechMotion('sit');
const sample=at=>({at,mode:1,velocity:[0,0,0],bodyHeight:0.28});
assert.equal(confirmedStanding(sample(0),0,0),false,'old sample is not post-request proof');
assert.equal(confirmedStanding(sample(1),1500,0),false);
assert.equal(confirmedStanding({...sample(1),velocity:[1,0,0]},1,0),false);
assert.equal(confirmedStanding({...sample(1),bodyHeight:0.12},1,0),false);
assert.equal(confirmedStanding({...sample(1),mode:undefined},1,0),false);
assert.equal(confirmedStanding({...sample(1),motionMode:'mcf',errorCode:999},1,0),false);
assert.equal(confirmedStanding({...sample(1),motionMode:'mcf',errorCode:1013},1,0),true);
function fixture(transform=s=>s, hook=()=>{}) {
 let time=0,available=true;const sent=[],warnings=[];let runner;
 runner=new StandingMotionRunner({available:()=>available,state:()=>transform(sample(time)),send:(api,parameter)=>sent.push({api,time,parameter}),standingWarning:message=>warnings.push(message),now:()=>time,sleep:async ms=>{time+=ms;hook(runner,ms);}});
 return{runner,sent,warnings,disconnect(){available=false;}};
}
let f=fixture();await f.runner.run(motion);assert.deepEqual(f.sent.map(s=>s.api),[1003,1004,1009]);assert.ok(f.sent[2].time>=500);
f=fixture();await f.runner.run(motion,500);assert.equal(f.sent[2].time,1000,'standing confirmed at 500ms, then 500ms wait');
f=fixture(s=>({...s,mode:10}));assert.equal(await f.runner.run(motion),'assumed');assert.deepEqual(f.sent.map(s=>s.api),[1003,1004,1009]);assert.equal(f.sent[2].time,3000);assert.match(f.warnings.at(-1),/Standing assumed/);
f=fixture(()=>sample(0));assert.equal(await f.runner.run(motion),'assumed');assert.equal(f.sent[2].time,3000);
f=fixture(s=>s,runner=>runner.cancel());await assert.rejects(f.runner.run(motion),/cancelled/);assert.equal(f.sent.length,2);
f=fixture(s=>s,(_,ms)=>{if(ms===500)f.disconnect();});await assert.rejects(f.runner.run(motion,500),/unavailable/);assert.equal(f.sent.length,2);
f=fixture(s=>s.at>=1000?{...s,mode:10}:s);await assert.rejects(f.runner.run(motion,500),/lost/);assert.equal(f.sent.length,2);
console.log('PASS: exact sit aliases; negation/substring rejection; fresh stationary standing proof; halt/stand/sit order; 0.5s delay; 3-second stale-state fallback, Stop and disconnect rejection');
f=fixture();f.runner.runFromStanding(motion);assert.deepEqual(f.sent.map(s=>s.api),[1009],'already-standing speech sends only Sit');
f=fixture(s=>({...s,mode:10}));assert.throws(()=>f.runner.runFromStanding(motion),/Standing/);assert.deepEqual(f.sent,[]);
console.log('PASS: standing-gated speech sends Sit directly; non-standing posture sends nothing');

f=fixture();await f.runner.run(PERSON_GREETING);assert.deepEqual(f.sent.map(s=>s.api),[1003,1004,1016]);
f=fixture(s=>({...s,mode:10}));assert.equal(await f.runner.run(PERSON_GREETING),'assumed');assert.equal(f.sent[2].api,1016);assert.equal(f.sent[2].time,3000);
console.log('PASS: person greeting confirms standing or uses the explicit 3-second assumption');
const normalStand={haltFirst:false,skipStandIfAlreadyStanding:true};
f=fixture(s=>s.at===0?{...s,mode:10}:s);let voiceAt=-1;
await f.runner.run(PERSON_GREETING,100,{...normalStand,beforeMotion:async()=>{voiceAt=f.sent.length;}});
assert.deepEqual(f.sent.map(s=>s.api),[1004,1016],'normal Stand command without preceding sport StopMove');assert.equal(voiceAt,1,'voice starts after stand and before paw');assert.equal(f.sent[1].time,600);
f=fixture();await f.runner.run(PERSON_GREETING,100,normalStand);assert.deepEqual(f.sent.map(s=>s.api),[1016],'do not re-stand an already standing dog');
f=fixture();await assert.rejects(f.runner.run(PERSON_GREETING,100,{...normalStand,beforeMotion:async()=>{f.runner.cancel();}}),/cancelled/);assert.equal(f.sent.length,0);
console.log('PASS: person greeting uses normal Stand without StopMove, skips redundant Stand, settles 0.1s, voices before paw, and cancels during audio');
const flip={name:'backflip',apiId:2043,parameter:'{"data":true}'};
f=fixture();await f.runner.run(flip,100,normalStand);
assert.equal(f.sent.length,1);assert.equal(f.sent[0].api,2043);assert.equal(f.sent[0].parameter,'{"data":true}');assert.ok(f.sent[0].time>=600);
f=fixture(s=>s,runner=>runner.cancel());await assert.rejects(f.runner.run(flip,100,normalStand),/cancelled/);assert.equal(f.sent.length,0);
f=fixture(s=>({...s,mode:10}));await assert.rejects(f.runner.run(flip,100,normalStand),/not confirmed/);assert.ok(!f.sent.some(s=>s.api===2043));
console.log('PASS: backflip uses existing 2043 payload only after standing confirmation; Stop and missing standing block it');

// The timed assumption belongs to one ordinary action; it never becomes telemetry.
f=fixture(()=>null);assert.equal(await f.runner.run({name:'stand',apiId:1004},0,{standOnly:true}),'assumed');assert.deepEqual(f.sent.map(s=>s.api),[1003,1004]);
assert.throws(()=>f.runner.runFromStanding(motion),/not sent/);
await assert.rejects(f.runner.run(flip),/not confirmed/);assert.ok(!f.sent.some(s=>s.api===2043));
f=fixture(()=>null,runner=>{if(f.sent.length===2)runner.cancel();});await assert.rejects(f.runner.run(motion),/cancelled/);assert.equal(f.sent.length,2);assert.equal(f.warnings.at(-1),null);
let elapsed=0;
f=fixture(()=>null,(_runner,ms)=>{elapsed+=ms;if(elapsed>=3000)f.disconnect();});await assert.rejects(f.runner.run(motion),/unavailable/);assert.equal(f.sent.length,2);
f=fixture(()=>null);await assert.rejects(f.runner.run(motion,0,{beforeMotion:async()=>f.runner.cancel()}),/cancelled/);assert.equal(f.sent.length,2);
f=fixture(()=>null);await assert.rejects(f.runner.run({name:'unknown trick',apiId:99999}),/not confirmed/);assert.equal(f.sent.length,2);
console.log('PASS: missing telemetry fallback is per-action; cancellation/disconnect block delayed sends; flips and unknown tricks never assume standing.');

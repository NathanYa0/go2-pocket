// Run against the sibling simulator checkout. No robot connection is used.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
const {outputFiles} = await build({entryPoints:['src/ui/program-runner.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {ProgramRunner,parseProgram} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const compile = (...cells) => parseProgram(execFileSync('python3',['-B','-c',`
import json, sys, runpy
export = runpy.run_path("go2/pocket_export.py")["export_notebook"]
nb = dict(nbformat=4, cells=[dict(cell_type="code",source=s) for s in json.load(sys.stdin)])
print(json.dumps(export("Workshop",nb)["program"]))
`],{cwd:process.env.GO2_SIM_REPO || '../MuJoCo-Go2',input:JSON.stringify(cells),encoding:'utf8'}));
async function check(program,expected,words='') {
  const calls=[];
  const runner=new ProgramRunner({available:()=>true, motion:async a=>{calls.push(a);return words;},
    person:async()=>false,cancel:()=>{},stop:()=>{},progress:()=>{}});
  await runner.run(program,true);
  assert.deepEqual(calls,[]);
  await runner.run(program,false);
  assert.deepEqual(calls,expected);
}
for (const pause of [1,3]) {
  const p=compile('pause = '+pause,'dog.sit()\ndog.wait(pause)\ndog.stand()');
  assert.deepEqual(p.steps[1],{action:'wait',seconds:pause});
  const start=performance.now();
  await check(p,['sit','stand']);
  assert.ok(performance.now()-start >= pause*1000-10);
}
for (const word of ['sit','hello']) {
  await check(compile('word = "'+word+'"\ndog.stand()\nif word == "sit":\n    dog.sit()\nelse:\n    dog.stop()'),
    word==='sit'?['stand','sit']:['stand']);
}
const voice=compile('seconds = 5\ncommand = "sit"', 'dog.stand()\nwords = dog.wait_for_words(seconds=seconds)\nprint(words)\nif words.lower() == command:\n    dog.sit()\nelif command in words.lower():\n    dog.shake()');
assert.equal(voice.steps[1].seconds,5);
for (const [words,actions] of [['SIT',['sit']],['please sit',['shake']],['',[]]]) {
  await check(voice,['stand','wait_for_words',...actions],words);
}
voice.steps[2].exact='true';
assert.throws(()=>parseProgram(JSON.stringify(voice)));
console.log('PASS: exported workshop variables, timings, text decisions and voice branches in Pocket with fake hardware.');

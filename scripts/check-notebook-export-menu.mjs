// Disposable Jupyter server, copied test notebooks, and fake robot validation.
import { chromium } from '@playwright/test';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const python=process.env.GO2_PYTHON || '/Users/nathanyao/dev/git/MuJoCo-Go2/.venv/bin/python';
const temp=await mkdtemp(join(tmpdir(),'go2-export-menu-'));
const work=join(temp,'work'),data=join(temp,'data'),config=join(temp,'config');
await mkdir(work);
const names=['01 Movement and Stop.ipynb','02 Voice and People.ipynb'];
for(const name of names)await copyFile(join('examples/feature-tour',name),join(work,name));
await writeFile(join(work,'Unsupported.ipynb'),JSON.stringify({nbformat:4,nbformat_minor:5,metadata:{},cells:[{cell_type:'code',id:'bad',metadata:{},source:'import os\ndog.move(vx=1)',outputs:[],execution_count:null}]}));
execFileSync(python,['-c','from go2.pocket_export_install import install; import sys; install(sys.argv[1],sys.argv[2])',data,config]);
const port=await new Promise(resolvePort=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolvePort(p));});});
const token=randomBytes(24).toString('hex'),base=`http://127.0.0.1:${port}`;
let output='';
const server=spawn(python,['-m','jupyterlab','--no-browser','--ip=127.0.0.1',`--port=${port}`,`--ServerApp.root_dir=${work}`,`--IdentityProvider.token=${token}`],{env:{...process.env,JUPYTER_DATA_DIR:data,JUPYTER_CONFIG_DIR:config,JUPYTER_RUNTIME_DIR:join(temp,'runtime'),JUPYTERLAB_SETTINGS_DIR:join(temp,'settings'),JUPYTERLAB_WORKSPACES_DIR:join(temp,'workspaces'),IPYTHONDIR:join(temp,'ipython')},stdio:['ignore','pipe','pipe']});
server.stdout.on('data',b=>output+=b);server.stderr.on('data',b=>output+=b);
let browser;
try{
 let ready=false;
 for(let i=0;i<120;i++){
  try{const r=await fetch(base+'/api/status',{headers:{Authorization:'token '+token}});if(r.ok){ready=true;break;}}catch{}
  if(server.exitCode!==null)throw new Error('Jupyter test server exited: '+output.replaceAll(token,'[redacted]').slice(-3000));
  await new Promise(r=>setTimeout(r,250));
 }
 assert.ok(ready,'Jupyter did not become ready');
 const noAuth=await fetch(base+'/go2/export-program',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:names[0]})});
 assert.equal(noAuth.status,403);
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1400,height:950}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/lab?token='+token);
 const {outputFiles}=await build({entryPoints:['src/ui/program-runner.ts'],bundle:true,format:'esm',platform:'node',write:false});
 const {parseProgram,ProgramRunner}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
 for(const [index,name] of names.entries()){
  const file=page.locator('.jp-DirListing-item').filter({hasText:name});
  await file.waitFor({state:'visible',timeout:60000});await file.click({button:'right'});
  const item=page.getByText('Export to Go2 Pocket (all tests)',{exact:true});
  try{await item.waitFor({timeout:15000});}catch(e){throw new Error('Export menu missing: '+errors.join('\n'));}
  await item.click();
  await page.getByRole('dialog').filter({hasText:'Export whole notebook'}).waitFor();
  assert.ok((await page.getByRole('dialog').innerText()).includes('3 test cells'));
  if(index===1)assert.ok((await page.getByRole('dialog').innerText()).includes('INCLUDES a backflip'));
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download program',exact:true}).click();
  const artifact=await download;assert.ok(artifact.suggestedFilename().endsWith('.go2program'));
  const p=parseProgram(await readFile(await artifact.path(),'utf8'));
  assert.equal(p.name,name.slice(0,-6));
  let calls=0;await new ProgramRunner({available:()=>false,motion:async()=>{calls++;},person:async()=>{calls++;return false;},stop:()=>calls++,cancel:()=>calls++,progress:()=>{}}).run(p,true);
  assert.equal(calls,0);
 }
 await page.locator('.jp-DirListing-item').filter({hasText:'Unsupported.ipynb'}).click({button:'right'});
 await page.getByText('Export to Go2 Pocket (all tests)',{exact:true}).click();
 await page.getByRole('dialog').filter({hasText:'Could not export notebook'}).waitFor();
 assert.ok((await page.getByRole('dialog').innerText()).includes('Cannot export'));
 console.log('PASS: actual Jupyter right-click menu downloads both whole notebooks (3 tests each), warns about backflip, rejects unsupported code, requires authentication, and files preview in Pocket without hardware.');
}finally{
 await browser?.close();server.kill('SIGTERM');
 await new Promise(r=>{if(server.exitCode!==null)return r();server.once('exit',r);setTimeout(()=>{server.kill('SIGKILL');r();},5000).unref();});
 await rm(temp,{recursive:true,force:true});
}

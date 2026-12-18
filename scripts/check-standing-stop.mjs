import assert from 'node:assert/strict';
import { build } from 'esbuild';
const {outputFiles}=await build({entryPoints:['src/ui/standing-stop.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {StandingStop}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'));
const stop=new StandingStop(), events=[];
stop.engage(()=>{assert.equal(stop.active,true);assert.equal(stop.permitsSport(1022),false);events.push('cancel')},id=>events.push(id));
assert.deepEqual(events,['cancel',1003]);
for(const id of [1004,1008,1009,1016,1017,1022,2050])assert.equal(stop.permitsSport(id),false);
assert.equal(stop.permitsSport(1004),false);
assert.equal(stop.permitsSport(1003),true);
assert.equal(stop.permitsSport(1001),true);
stop.resume();assert.equal(stop.active,false);assert.equal(stop.permitsSport(1008),true);
const failed=[];
assert.throws(()=>stop.engage(()=>{throw Error('cleanup failure')},id=>failed.push(id)));
assert.deepEqual(failed,[1003]);assert.equal(stop.active,true);
console.log('PASS: latch before cancellation, halt without posture command, delayed-action lockout, emergency damping, resume, and halt despite cleanup failure');

// Exercise the real App lifecycle methods without connecting to hardware.
const { readFileSync } = await import('node:fs');
const ts = (await import('typescript')).default;
const { transform } = await import('esbuild');
const source = readFileSync('src/ui/app.ts', 'utf8');
const ast = ts.createSourceFile('app.ts', source, ts.ScriptTarget.Latest, true);
const appClass = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'App');
const names = ['startJoystickLoop', 'stopJoystickLoop', 'stopRobot'];
const methods = names.map(name => appClass.members.find(node => node.name?.getText(ast) === name).getText(ast)).join('\n');
const compiled = await transform(`return class Harness { ${methods} }`, {loader:'ts', target:'es2022'});
const timers = new Map(); let timerId = 0;
const Harness = new Function('preview', 'cloudApi', 'RTC_TOPIC', 'setInterval', 'clearInterval', compiled.code)(
  false, {connectFamily:'Go2'}, {WIRELESS_CONTROLLER:'wireless', SPORT_MOD:'sport', AUDIOHUB:'audio'},
  callback => { timers.set(++timerId, callback); return timerId; }, id => timers.delete(id),
);
const app = new Harness();
let destroyed = 0, released = 0;
const sticks = [0,1].map(() => ({destroy(){destroyed++;},release(){released++;}}));
Object.assign(app, {
  joystickTimer:null, mobileJoysticks:sticks, standingStop:new StandingStop(),
  mobileSuspend(){this.mobileJoysticks.forEach(j => j.release());this.joystickState={lx:0,ly:0,rx:0,ry:0};},
  setActiveInputSource(){}, publishRequestLogged(){}, notifyBlocked(){},
});
for(let cycle=0; cycle<3; cycle++) {
  app.startJoystickLoop(); app.startJoystickLoop();
  assert.equal(timers.size,1,'only one publishing loop');
  app.joystickState={lx:1,ly:1,rx:1,ry:1};
  app.stopRobot();
  assert.equal(timers.size,0,'Stop pauses publishing');
  assert.equal(destroyed,0,'Stop keeps both joystick controls mounted');
  assert.equal(app.mobileJoysticks,sticks);
  assert.deepEqual(app.joystickState,{lx:0,ly:0,rx:0,ry:0});
  app.standingStop.resume(); app.startJoystickLoop();
  assert.equal(timers.size,1,'Resume restarts publishing');
}
assert.ok(released>0);
app.stopJoystickLoop();
assert.equal(destroyed,2,'navigation still destroys controls');
assert.equal(app.mobileJoysticks.length,0);
assert.equal(timers.size,0);
console.log('PASS: repeated Stop/Resume preserves joysticks, clears input, avoids duplicate timers, and retains navigation cleanup');

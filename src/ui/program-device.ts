import { AudioRecorder } from './audio-recorder';
import { parseAudioList } from './components/audio-player';
import type { ProgramStep } from './program-runner';

export interface SportSample { at: number; position?: number[]; velocity?: number[]; yaw?: number }
interface Inputs {
  available(): boolean;
  stand(): Promise<void>;
  turn(yaw:number,seconds:number): Promise<void>;
  move(x:number,y:number,z:number): void;
  halt(): void;
  sample(): SportSample | null;
  video(): MediaStream | null;
  audio(): MediaStream | null;
  cloud(): {at:number; points:Float32Array; nearest?:{distance:number;bearing:number} | null} | null;
  request(api:number, payload:string): Promise<unknown>;
  upload(data:ArrayBuffer,name:string,check:()=>void): Promise<void>;
}

function frameCanvas(): HTMLCanvasElement {
  const canvas = document.querySelector<HTMLCanvasElement>('.program-panel [data-frame]');
  if (!canvas) throw new Error('Program panel closed.');
  canvas.hidden = false;
  return canvas;
}

function position(sample: SportSample | null) {
  if (!sample || performance.now()-sample.at>1000 || !sample.position ||
      !Number.isFinite(sample.position[0]) || !Number.isFinite(sample.position[1]) ||
      !Number.isFinite(sample.yaw)) return null;
  return {x: sample.position[0], y: sample.position[1], yaw: sample.yaw!};
}

export function programDevice(io: Inputs) {
  let origin: ReturnType<typeof position> = null;
  let recording: ArrayBuffer | null = null;
  let clip = '';
  let playing = false;
  let recorder: AudioRecorder | undefined;
  function cancel() {
    recorder?.destroy(); recorder = undefined;
    recording = null; clip = '';
    if (playing && io.available()) void io.request(1003,'{}').catch(()=>{});
    playing = false;
  }
  async function device(s:ProgramStep, signal:AbortSignal): Promise<string> {
    const check = () => {
      if (signal.aborted || !io.available()) throw new Error('Program stopped or disconnected.');
    };
    const sleep = async (ms:number) => {
      await new Promise(resolve=>setTimeout(resolve,ms));
      check();
    };
    check();
    const seconds = s.seconds ?? 0;
    switch (s.action) {
      case 'move': {
        if (s.vx === 0 && s.vy === 0 && s.wz) {
          await io.turn(s.wz, seconds);
          check();
          return 'Joystick turn ended. Stop requested.';
        }
        await io.stand(); check();
        const end = performance.now()+seconds*1000;
        try {
          while (performance.now()<end) {
            check();
            io.move(s.vx!,s.vy!,s.wz!);
            await sleep(Math.min(50,Math.max(0,end-performance.now())));
          }
        } finally { if (!signal.aborted && io.available()) io.halt(); }
        return 'Velocity segment ended. Stop requested.';
      }
      case 'capabilities':
        return 'Go2 program link ready. Camera track: '+!!io.video()?.getVideoTracks().some(t=>t.readyState==='live')+
          ', microphone track: '+!!io.audio()?.getAudioTracks().some(t=>t.readyState==='live')+
          ', fresh pose: '+!!position(io.sample())+', fresh LiDAR: '+!!io.cloud()+'. Trick support depends on firmware.';
      case 'pose':
      case 'reset': {
        if (s.action==='reset') { io.halt(); await sleep(300); }
        const here=position(io.sample());
        if (!here) throw new Error('Fresh position and heading unavailable. Check starting point manually.');
        if (s.action==='pose') return 'x '+here.x.toFixed(2)+' m, y '+here.y.toFixed(2)+' m, yaw '+here.yaw.toFixed(2)+' rad';
        if (!origin) throw new Error('No starting pose. Return manually.');
        const distance=Math.hypot(origin.x-here.x,origin.y-here.y);
        const angle=Math.abs(Math.atan2(Math.sin(origin.yaw-here.yaw),Math.cos(origin.yaw-here.yaw)));
        if (distance>.15 || angle>.2) throw new Error('Reset stopped. Start is '+distance.toFixed(2)+' m away, heading difference '+Math.round(angle*180/Math.PI)+'°. Return manually before restarting.');
        await io.stand(); check();
        return 'Within 15 cm and 0.2 rad of the program start. Standing requested.';
      }
      case 'velocity': {
        const sample=io.sample();
        if (!sample || performance.now()-sample.at>1000 || sample.velocity?.length!==3 || !sample.velocity.every(Number.isFinite))
          throw new Error('Fresh velocity unavailable.');
        return 'Velocity (m/s): '+sample.velocity.map(v=>v.toFixed(2)).join(', ');
      }
      case 'camera': {
        const stream=io.video();
        if (!stream?.getVideoTracks().some(t=>t.readyState==='live')) throw new Error('Camera unavailable.');
        const video=document.createElement('video');
        video.muted=true; video.playsInline=true; video.srcObject=stream;
        try {
          void video.play().catch(()=>{});
          for (let i=0;i<60 && video.readyState<2;i++) await sleep(50);
          check();
          if (video.readyState<2) throw new Error('No camera frame received.');
          const canvas=frameCanvas();
          canvas.width=640; canvas.height=480;
          canvas.getContext('2d')!.drawImage(video,0,0,640,480);
          return 'Camera snapshot (480, 640, 3).';
        } finally { video.pause(); video.srcObject=null; }
      }
      case 'lidar': {
        const canvas=frameCanvas(); canvas.width=canvas.height=400;
        const ctx=canvas.getContext('2d')!;
        ctx.fillStyle='#102936';ctx.fillRect(0,0,400,400);ctx.fillStyle='#80efce';
        const cloud=io.cloud();
        if (!cloud) throw new Error('No fresh LiDAR. Check the LiDAR switch and connection.');
        const p=cloud.points;
        for(let i=0;i<p.length;i+=2) ctx.fillRect(p[i],p[i+1],2,2);
        const nearest=cloud.nearest
          ? 'Nearest sampled body-height voxel: '+cloud.nearest.distance.toFixed(2)+' m at '+cloud.nearest.bearing.toFixed(2)+' rad.'
          : 'No fresh nearest reading.';
        return 'LiDAR snapshot, top view in the local voxel grid. '+nearest;
      }
      case 'listen': {
        const stream=io.audio();
        if (!stream?.getAudioTracks().some(t=>t.enabled && t.readyState==='live')) throw new Error('Dog microphone unavailable.');
        const current=recorder=new AudioRecorder(stream,5,true);
        try {
          await current.start(); check();
          await sleep(seconds*1000);
          const wav=await current.stop(); check();
          if (!wav) throw new Error('No recorded audio.');
          recording=wav; clip='';
          return 'Recorded '+seconds+' seconds from Go2.';
        } finally { current.destroy(); if (current===recorder) recorder=undefined; }
      }
      case 'say':
      case 'say_again': {
        if (s.action==='say') { clip=s.clip!; recording=null; }
        if (recording) {
          const name='Program '+Date.now();
          await io.upload(recording,name,check); check();
          clip=name; recording=null;
        }
        if (!clip) throw new Error('Use listen or say first in this program.');
        const files=parseAudioList(await io.request(1001,'{}')); check();
        const matches=files.filter(f=>f.CUSTOM_NAME===clip || f.CUSTOM_NAME===clip+'.wav');
        if (matches.length!==1 || !matches[0].UNIQUE_ID) throw new Error('Choose a unique Go2 library clip named '+clip);
        playing=true;
        await io.request(1002,JSON.stringify({unique_id:matches[0].UNIQUE_ID})); check();
        return 'Playback requested for '+clip+'. Use wait before the program ends.';
      }
      case 'hush':
        await io.request(1003,'{}'); check(); playing=false;
        return 'Playback stop acknowledged.';
      default: throw new Error('Unknown device action.');
    }
  }
  return {begin:()=>{origin=position(io.sample());},device,cancel};
}

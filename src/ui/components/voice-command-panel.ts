import { REQUIRE_STANDING_FOR_SPEECH } from '../speech-settings';
import { matchSpeechMotion } from '../speech-motions';
import { AudioRecorder } from '../audio-recorder';
import { nativeSpeechSupported, NativeSpeechSession } from '../native-speech';

interface Options {
  stream(): MediaStream;
  available(): boolean;
  standing(): boolean;
  motion?(finalText: string): Promise<string>;
  cancelMotion?(): void;
  stop?(): void;
  stand?(): void;
}

/** A live sit command ends capture and runs once; standing is rechecked before dispatch. */
export function openVoiceCommandPanel(options: Options): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'parrot-panel';
  dialog.setAttribute('aria-label', 'Voice to text');
  dialog.innerHTML = `<h2>Voice to text</h2>
    <p>Press Start recording, speak a word or sentence near the dog’s microphone, then press Stop recording.</p>
    <p>A sit command in the live text ends recording and makes the dog sit. No “Go2” prefix needed.</p>
    <p data-standing role="alert" style="background:#b42318;color:white;padding:12px;border-radius:8px;font-weight:600">Recording blocked: the dog must be standing and still. Press Stand below.</p>
    <p data-motion-status role="status">Ready for a sit command.</p>
    <p role="status" aria-live="polite">Preparing speech recognition…</p>
    <p>Text: <output data-text aria-live="polite">—</output></p>
    <div class="parrot-buttons"><button data-listen disabled>Start recording</button><button data-stand>Stand</button><button data-stop>Stop robot</button><button data-close>Close</button></div>`;
  const get = <T extends Element>(q: string) => dialog.querySelector<T>(q)!;
  const status = get<HTMLElement>('[aria-live=polite][role=status]');
  const standingNotice = get<HTMLElement>('[data-standing]');
  const motionStatus = get<HTMLElement>('[data-motion-status]');
  const stop = get<HTMLButtonElement>('[data-stop]');
  stop.hidden = !options.stop;
  const transcript = get<HTMLElement>('[data-text]');
  const listen = get<HTMLButtonElement>('[data-listen]');
  let worker: Worker | null = null, recorder: AudioRecorder | null = null;
  let closed = false, ready = false, busy = false, generation = 0;
  let native = false, recording = false, captureActive = false, probing = true;
  let gateTimer: ReturnType<typeof setInterval> | undefined;
  const standingAllowed = () => !REQUIRE_STANDING_FOR_SPEECH || options.standing();
  let nativeSession: NativeSpeechSession | null = null;
  let endCapture: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: ((value: string) => void) | null = null;
  let fail: ((error: Error) => void) | null = null;
  const cancel = () => {
    options.cancelMotion?.(); captureActive = false;
    generation++; clearTimeout(timer); recording = false; endCapture = null;
    nativeSession?.cancel(); nativeSession = null;
    recorder?.destroy(); recorder = null;
    worker?.terminate(); worker = null; ready = false; busy = false;
    const reject = fail; settle = fail = null; reject?.(new Error('Recording cancelled.'));
  };
  const close = () => {
    if (closed) return;
    closed = true; clearInterval(gateTimer); cancel();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', close);
    dialog.close(); dialog.remove();
  };
  const visibility = () => { if (document.hidden) close(); };
  const error = (message: string) => {
    if (closed) return;
    cancel(); status.textContent = message;
    listen.textContent = 'Retry speech recognition'; refreshGate();
  };
  const refreshGate = () => {
    if (closed) return;
    const allowed = standingAllowed();
    standingNotice.hidden = allowed;
    if (!allowed && captureActive) {
      cancel();
      status.textContent = 'Recording cancelled because standing is no longer confirmed.';
      listen.textContent = 'Start recording';
    }
    listen.disabled = !allowed || probing || (busy && !recording);
  };
  const load = () => {
    if (closed || busy) return;
    busy = true; listen.disabled = true;
    status.textContent = 'Preparing speech recognition… First download needs internet and may take a few minutes.';
    const epoch = ++generation;
    try {
      worker = new Worker(new URL('../../workers/speech-worker.ts', import.meta.url), {type:'module'});
      worker.onerror = event => { if (epoch === generation) error(`Speech recognition failed: ${event.message}`); };
      worker.onmessage = ({data}) => {
        if (closed || epoch !== generation) return;
        if (data.type === 'ready') {
          clearTimeout(timer); ready = true; busy = false; listen.disabled = false;
          listen.textContent = 'Start recording'; status.textContent = 'Ready. Press Start recording, then speak.'; refreshGate();
        } else if (data.type === 'error') error(`Speech recognition failed: ${data.message}. Check internet and retry.`);
        else if (data.type === 'text') { const resolve = settle; settle = fail = null; resolve?.(data.text); }
      };
      timer = setTimeout(() => error('Speech model download timed out. Check internet and retry.'), 180000);
      worker.postMessage({type:'load'});
    } catch (cause) { error(String(cause)); }
  };
  listen.onclick = async () => {
    if (closed) return;
    if (recording) { endCapture?.(); return; }
    if (busy) return;
    if (!standingAllowed()) { refreshGate(); return; }
    if (!ready) { if (native) { ready=true; } else { load(); return; } }
    const epoch = generation;
    let liveCommandText: string | null = null;
    captureActive = true;
    busy = true; listen.disabled = true; transcript.textContent = '—';
    try {
      if (!options.available()) throw new Error('Connect to Go2 before recording.');
      if (!standingAllowed()) throw new Error('Standing must be confirmed before recording.');
      const stream = options.stream();
      if (!stream.getAudioTracks().some(t => t.readyState === 'live' && t.enabled)) throw new Error('Dog microphone is unavailable.');
      status.textContent = native ? 'Preparing iPhone speech recognition…' : 'Preparing recording…';
      if (native) {
        nativeSession = new NativeSpeechSession(
          text => {
            if (closed || epoch !== generation || liveCommandText !== null) return;
            transcript.textContent = text;
            if (options.motion && options.available() && standingAllowed() && matchSpeechMotion(text)) {
              liveCommandText = text;
              motionStatus.textContent = 'Sit heard. Ending recording and requesting Sit…';
              endCapture?.();
            }
          },
          cause => { if (!closed && epoch === generation) error(cause.message); },
          () => { if (!closed && epoch === generation) endCapture?.(); },
        );
        await nativeSession.start();
        if (closed || epoch !== generation) return;
      }
      // Keep the first syllable: spectral denoising discards its calibration window.
      const speech = nativeSession;
      recorder = new AudioRecorder(stream, 1, false, speech ? samples => speech.push(samples) : undefined);
      await recorder.start();
      if (closed || epoch !== generation) return;
      status.textContent = 'Recording from the dog… Speak, then press Stop recording. Maximum 60 seconds.';
      listen.textContent = 'Stop recording'; listen.disabled = false; recording = true;
      const started = Date.now();
      let heard = false;
      await new Promise<void>((resolve, reject) => {
        fail = reject;
        endCapture = () => { recording = false; endCapture = null; clearTimeout(timer); fail = null; listen.disabled = true; resolve(); };
        const poll = () => {
          if (closed || epoch !== generation) { reject(new Error('Cancelled')); return; }
          if (!standingAllowed()) { reject(new Error('Standing is no longer confirmed.')); return; }
          if (!options.available() || !stream.getAudioTracks().some(t => t.readyState === 'live' && t.enabled)) { reject(new Error('Dog disconnected.')); return; }
          if (recorder!.takeSignificantSound()) heard = true;
          if (liveCommandText !== null) { endCapture?.(); return; }
          if (Date.now() - started >= 60000) { endCapture?.(); return; }
          timer = setTimeout(poll, 100);
        }; poll();
      });
      const captured = recorder!;
      const recordingEndedAt = Date.now();
      const wav = await captured.stop(); captured.destroy();
      if (closed || epoch !== generation) return;
      recorder = null;
      if (liveCommandText === null && (!wav || !heard)) { nativeSession?.cancel(); nativeSession = null; status.textContent = 'No speech heard. Press Start recording to try again.'; return; }
      status.textContent = 'Finishing transcription…'; listen.textContent = 'Transcribing…';
      let text: string;
      if (liveCommandText !== null) {
        text = liveCommandText;
        nativeSession?.cancel(); nativeSession = null;
      } else if (nativeSession) {
        const session = nativeSession;
        text = await session.finish(); session.cancel(); nativeSession = null;
      } else {
        const view = new DataView(wav!), audio = new Float32Array((wav!.byteLength - 44) / 2);
        for (let i=0; i<audio.length; i++) audio[i] = view.getInt16(44+i*2,true)/32768;
        text = await new Promise<string>((resolve,reject) => {
          settle = resolve; fail = reject;
          timer = setTimeout(() => reject(new Error('Transcription timed out. Please retry.')), 60000);
          worker!.postMessage({type:'transcribe',audio},[audio.buffer]);
        });
      }
      if (closed || epoch !== generation) return;
      if (!options.available()) throw new Error('Dog disconnected. Reconnect and record again.');
      transcript.textContent = text.trim() || '(no speech recognized)';
      status.textContent = 'Done. Press Start recording to record again.';
      if (standingAllowed() && options.motion) {
        if (Date.now() - recordingEndedAt > 15000) {
          motionStatus.textContent = 'Transcription took too long for a motion. Record the command again.';
          return;
        }
        motionStatus.textContent = 'Checking the command and waiting for standing confirmation…';
        try {
          const message = await options.motion(text);
          if (!closed && epoch === generation) motionStatus.textContent = message;
        } catch (cause) {
          if (!closed && epoch === generation) motionStatus.textContent = String(cause);
        }
      }
    } catch (cause) {
      if (!closed && epoch === generation) error(String(cause));
    } finally {
      if (!closed && epoch === generation) {
        clearTimeout(timer); recorder?.destroy(); recorder = null;
        busy = false; captureActive = false; settle = fail = null; listen.textContent = 'Start recording'; refreshGate();
      }
    }
  };
  get<HTMLButtonElement>('[data-close]').onclick = close;
  const stand = get<HTMLButtonElement>('[data-stand]');
  stand.hidden = !options.stand;
  stand.onclick = () => {
    cancel();
    try { options.stand?.(); status.textContent = 'Stand requested. Waiting for standing confirmation…'; }
    catch (cause) { status.textContent = String(cause); }
    listen.textContent = 'Start recording'; refreshGate();
  };
  stop.onclick = () => { cancel(); options.stop?.(); };
  dialog.oncancel = event => { event.preventDefault(); close(); };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', close);
  document.body.appendChild(dialog); dialog.showModal();
  refreshGate();
  gateTimer = setInterval(refreshGate, 200);
  void nativeSpeechSupported().then(supported => {
    if (closed) return;
    native = supported; probing = false;
    if (native) {
      ready = true; listen.disabled = false;
      status.textContent = 'Ready. Live iPhone recognition uses the dog’s microphone. Press Start recording.'; refreshGate();
    } else load();
  });
  return close;
}

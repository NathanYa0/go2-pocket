import { DEFAULT_RECORD_SECONDS, MAX_RECORD_SECONDS, recordingSeconds } from '../timed-voice-commands';
import { REQUIRE_STANDING_FOR_SPEECH } from '../speech-settings';
import { matchSpeechMotion } from '../speech-motions';
import { AudioRecorder } from '../audio-recorder';
import { nativeSpeechSupported, NativeSpeechSession } from '../native-speech';

interface Options {
  timed?: boolean;
  programCapture?: boolean;
  initialSeconds?: number;
  autoStart?: boolean;
  onResult?(text: string): void;
  onCancel?(): void;
  onError?(message: string): void;
  stream(): MediaStream;
  available(): boolean;
  standing(): boolean;
  motion?(finalText: string): Promise<string>;
  cancelMotion?(): void;
  stop?(): void;
  stand?(): void;
}

/** Manual mode can act on live text. Timed mode captures the complete clip,
 * then transcribes and dispatches once. Both use the same standing/Stop gates. */
export function openVoiceCommandPanel(options: Options): () => void {
  const dialog = document.createElement(options.programCapture ? 'div' : 'dialog') as HTMLDialogElement;
  dialog.className = options.programCapture ? 'program-listen-status' : 'parrot-panel';
  const timed = options.timed === true;
  const recordLabel = timed ? 'Record' : 'Start recording';
  const title = options.programCapture ? 'Program: listen for words' : timed ? 'Timed voice commands' : 'Voice to text';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<h2>${title}</h2>
    ${timed ? `<p>Choose a time, press Record, and speak near the dog’s microphone. Recording stops automatically.</p>
    ${options.programCapture ? '<p>The program waits here while you speak. Recording stops after the selected time; your program decides what to do with the words.</p>' : '<p>After transcription, text containing “sit” requests Sit. Longer words such as “situation” also match.</p>'}
    <label>Recording time (seconds) <input data-duration type="number" min="1" max="${MAX_RECORD_SECONDS}" step="1" value="${DEFAULT_RECORD_SECONDS}" inputmode="numeric"></label>`
    : '<p>Press Start recording, speak a word or sentence near the dog’s microphone, then press Stop recording.</p><p>A sit command in the live text ends recording and makes the dog sit. No “Go2” prefix needed.</p>'}
    <p data-standing role="alert" style="background:#b42318;color:white;padding:12px;border-radius:8px;font-weight:600">Recording blocked: the dog must be standing and still. Press Stand below.</p>
    <p data-motion-status role="status">${options.programCapture ? "Waiting for words for your program." : "Ready for a sit command."}</p>
    <p role="status" aria-live="polite">Preparing speech recognition…</p>
    <p>Text: <output data-text aria-live="polite">—</output></p>
    <div class="parrot-buttons"><button data-listen disabled>${recordLabel}</button><button data-stand>Stand</button><button data-stop>Stop robot</button><button data-close>Close</button></div>`;
  if (options.programCapture) {
    // Program duration comes from the file; this is inline progress, not another form.
    dialog.innerHTML = `<h3>Listening for your program</h3><p role="status" aria-live="polite">Preparing speech recognition…</p><p>Text: <output data-text aria-live="polite">—</output></p><div hidden><p data-standing></p><p data-motion-status></p><input data-duration><button data-listen></button><button data-stand></button><button data-stop></button><button data-close></button></div>`;
  }
  const get = <T extends Element>(q: string) => dialog.querySelector<T>(q)!;
  const status = get<HTMLElement>('[aria-live=polite][role=status]');
  const standingNotice = get<HTMLElement>('[data-standing]');
  const motionStatus = get<HTMLElement>('[data-motion-status]');
  const stop = get<HTMLButtonElement>('[data-stop]');
  stop.hidden = !options.stop;
  const transcript = get<HTMLElement>('[data-text]');
  const listen = get<HTMLButtonElement>('[data-listen]');
  const duration = timed ? get<HTMLInputElement>('[data-duration]') : null;
  if (duration) duration.value = String(options.initialSeconds ?? DEFAULT_RECORD_SECONDS);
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
  const cancel = (notify = true) => {
    if (notify) options.onCancel?.();
    options.cancelMotion?.(); captureActive = false;
    generation++; clearTimeout(timer); recording = false; endCapture = null;
    if (duration) duration.disabled = false;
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
    if (!options.programCapture) dialog.close();
    dialog.remove();
  };
  const visibility = () => { if (document.hidden) close(); };
  const error = (message: string) => {
    if (closed) return;
    // A recoverable speech error is not a user cancellation. Keep the
    // program waiting and show the cause instead of closing its recorder.
    cancel(false); status.textContent = message;
    options.onError?.(message);
    listen.textContent = 'Retry speech recognition'; refreshGate();
  };
  const refreshGate = () => {
    if (closed) return;
    const allowed = standingAllowed();
    standingNotice.hidden = allowed;
    if (!allowed && captureActive) {
      cancel(!options.programCapture);
      status.textContent = 'Recording paused because standing is no longer confirmed. Retry when standing.';
      listen.textContent = recordLabel;
    }
    listen.disabled = !allowed || probing || (busy && !recording);
  };
  let autoStarted = false;
  const maybeAutoStart = () => {
    if (options.autoStart && !autoStarted && ready && !probing && standingAllowed() && options.available()) {
      autoStarted = true; void beginRecording();
    }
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
          listen.textContent = recordLabel; status.textContent = `Ready. Press ${recordLabel}, then speak.`; refreshGate(); maybeAutoStart();
        } else if (data.type === 'error') error(`Speech recognition failed: ${data.message}. Check internet and retry.`);
        else if (data.type === 'text') { const resolve = settle; settle = fail = null; resolve?.(data.text); }
      };
      timer = setTimeout(() => error('Speech model download timed out. Check internet and retry.'), 180000);
      worker.postMessage({type:'load'});
    } catch (cause) { error(String(cause)); }
  };
  const beginRecording = async () => {
    if (closed) return;
    if (recording) {
      if (timed) {
        cancel(); status.textContent = 'Recording cancelled. No motion requested.';
        listen.textContent = recordLabel; refreshGate();
      } else endCapture?.();
      return;
    }
    if (busy) return;
    if (!standingAllowed()) { refreshGate(); return; }
    if (!ready) { if (native) { ready=true; } else { load(); return; } }
    let limitSeconds = MAX_RECORD_SECONDS;
    try { if (duration) limitSeconds = recordingSeconds(duration.value); }
    catch (cause) { status.textContent = String(cause); return; }
    if (duration) duration.disabled = true;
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
      if (native && !timed) {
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
      status.textContent = timed ? `Recording from the dog… ${limitSeconds} seconds remaining.` : 'Recording from the dog… Speak, then press Stop recording. Maximum 60 seconds.';
      listen.textContent = timed ? 'Cancel recording' : 'Stop recording'; listen.disabled = false; recording = true;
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
          const elapsed = Date.now() - started;
          if (timed) status.textContent = `Recording from the dog… ${Math.max(0, Math.ceil(limitSeconds - elapsed / 1000))} seconds remaining.`;
          if (elapsed >= limitSeconds * 1000) { endCapture?.(); return; }
          timer = setTimeout(poll, 100);
        }; poll();
      });
      const captured = recorder!;
      const recordingEndedAt = Date.now();
      const wav = await captured.stop(); captured.destroy();
      if (closed || epoch !== generation) return;
      recorder = null;
      if (liveCommandText === null && (!wav || !heard)) { nativeSession?.cancel(); nativeSession = null; status.textContent = `No speech heard. Press ${recordLabel} to try again.`; options.onResult?.(''); return; }
      status.textContent = 'Finishing transcription…'; listen.textContent = 'Transcribing…';
      // Timed mode recognizes only AFTER capture. Native live results can
      // finish early; feeding the completed WAV avoids acting on a partial
      // phrase or losing later words in the requested recording window.
      if (native && timed) {
        nativeSession = new NativeSpeechSession(
          text => { if (!closed && epoch === generation) transcript.textContent = text; },
          cause => { if (!closed && epoch === generation) error(cause.message); },
          () => {},
        );
        const session = nativeSession;
        await session.start();
        if (closed || epoch !== generation) { session.cancel(); return; }
        const view = new DataView(wav!), samples = new Int16Array((wav!.byteLength - 44) / 2);
        for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(44 + i * 2, true);
        await session.pushRecording(samples);
        if (closed || epoch !== generation) return;
      }
      let text: string;
      if (liveCommandText !== null) {
        text = liveCommandText;
        nativeSession?.cancel(); nativeSession = null;
      } else if (nativeSession) {
        const session = nativeSession;
        text = await new Promise<string>((resolve, reject) => {
          fail = reject;
          timer = setTimeout(() => reject(new Error('Transcription timed out. Please retry.')), 60000);
          void session.finish().then(resolve, reject);
        });
        clearTimeout(timer); fail = null;
        session.cancel(); nativeSession = null;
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
      status.textContent = `Done. Press ${recordLabel} to record again.`;
      options.onResult?.(text.trim());
      if (closed || epoch !== generation) return;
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
        if (duration) duration.disabled = false;
        busy = false; captureActive = false; settle = fail = null; listen.textContent = recordLabel; refreshGate();
      }
    }
  };
  listen.onclick = beginRecording;
  get<HTMLButtonElement>('[data-close]').onclick = close;
  const stand = get<HTMLButtonElement>('[data-stand]');
  stand.hidden = !options.stand;
  stand.onclick = () => {
    cancel();
    try { options.stand?.(); status.textContent = 'Stand requested. Waiting for standing confirmation…'; }
    catch (cause) { status.textContent = String(cause); }
    listen.textContent = recordLabel; refreshGate();
  };
  stop.onclick = () => { cancel(); options.stop?.(); };
  dialog.oncancel = event => { event.preventDefault(); close(); };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', close);
  const host = options.programCapture ? document.querySelector?.('.program-panel') : null;
  (host ?? document.body).appendChild(dialog);
  if (!options.programCapture) dialog.showModal();
  refreshGate();
  const preparationStarted = Date.now();
  gateTimer = setInterval(() => {
    refreshGate();
    if (options.autoStart && !autoStarted && ready && !probing) {
      maybeAutoStart();
      if (!autoStarted && options.programCapture) {
        status.textContent = 'Waiting for Go2 to be connected, standing, and still before recording…';
        if (Date.now() - preparationStarted > 15000) {
          error('Recording could not start: Go2 must be connected, standing, and still.');
        }
      }
    }
  }, 200);
  void nativeSpeechSupported().then(supported => {
    if (closed) return;
    native = supported; probing = false;
    if (native) {
      ready = true; listen.disabled = false;
      status.textContent = timed ? 'Ready. Record from the dog, then iPhone speech recognition transcribes the clip.' : 'Ready. Live iPhone recognition uses the dog’s microphone. Press Start recording.'; refreshGate(); maybeAutoStart();
    } else load();
  });
  return close;
}


/** Same timed recorder for a notebook request, returning text without choosing
 * an action. The student's Python if-statement decides what the dog does. */
export function recordTimedWords(options: Options, seconds = DEFAULT_RECORD_SECONDS): {
  result: Promise<string>; close(): void;
} {
  const duration = recordingSeconds(String(seconds));
  if (!options.available() || (REQUIRE_STANDING_FOR_SPEECH && !options.standing())) {
    throw new Error('Connect Go2 and confirm standing before recording.');
  }
  let done = false, close = () => {};
  const result = new Promise<string>((resolve, reject) => {
    close = openVoiceCommandPanel({
      ...options, motion: undefined, programCapture: true, timed: true, initialSeconds: duration, autoStart: true,
      onResult: text => { if (done) return; done = true; resolve(text); close(); },
      onError: message => {
        if (done) return;
        done = true;
        // Silence is a valid empty answer. Keep real microphone, permission,
        // connection and recognition failures as errors.
        if (/^(?:Error:\s*)?No speech (?:detected|recognized)[.!]?$/i.test(message.trim())) resolve('');
        else reject(new Error(message));
        queueMicrotask(() => close());
      },
      onCancel: () => {
        if (done) return;
        done = true; reject(new Error('Recording cancelled.'));
        queueMicrotask(() => close());
      },
    });
  });
  return { result, close: () => close() };
}

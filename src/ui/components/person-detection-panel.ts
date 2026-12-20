import { PersonPresence } from '../person-presence';

interface Options {
  stream(): MediaStream | null;
  available(): boolean;
  sitting(): boolean;
  stand(): void;
  prepare(): Promise<void>;
  greet(): Promise<string | void>;
  cancelPrepare(): void;
  program?: {
    detected(): void;
    failed(message: string): void;
    closed(): void;
    ready(): void;
  };
}

/** One greeting per run; Stand/Stop/Close cancel pending posture and greeting work. */
export function openPersonDetectionPanel(options: Options): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'parrot-panel';
  dialog.setAttribute('aria-label', 'Person detection');
  dialog.innerHTML = `<h2>Person detection</h2>
    <p>Watch for any person using the dog’s camera. Processing stays on this phone; no images are saved.</p>
    <p>Start detection first stands the dog, waits 0.5 seconds after standing is confirmed, then sits it. Keep space clear for this movement.</p>
    <p>While Go2 reports sitting, a person in view for one second makes it use the normal Stand command, settle, then shake hand with your saved “Nice to meet you” voice. One greeting per run.</p>
    <video data-camera muted playsinline style="width:100%;max-height:220px;object-fit:contain;background:#111"></video>
    <p data-status role="status" aria-live="polite">Connect to Go2, then start detection.</p>
    <p data-result aria-live="polite">No greeting detected yet.</p>
    <div class="parrot-buttons"><button data-start>Start detection</button><button data-pause disabled>Stop detection &amp; stand</button><button data-close>Close</button></div>`;
  const get = <T extends Element>(q: string) => dialog.querySelector<T>(q)!;
  if (options.program) {
    const paragraphs = dialog.querySelectorAll('p');
    paragraphs[1].textContent = 'Sitting is confirmed. Watching for a person for the time specified in your program.';
    paragraphs[2].textContent = 'The first person detected runs your program response immediately.';
  }
  const video = get<HTMLVideoElement>('[data-camera]');
  video.muted = true;
  const status = get<HTMLElement>('[data-status]');
  const result = get<HTMLElement>('[data-result]');
  const start = get<HTMLButtonElement>('[data-start]');
  const pause = get<HTMLButtonElement>('[data-pause]');
  const presence = new PersonPresence();
  let closed = false, running = false, ready = false, busy = false, greeting = false, generation = 0;
  let worker: Worker | null = null, timer: ReturnType<typeof setInterval> | undefined;
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let frameId = 0, sentAt = 0, lastVideoTime = -1, lastFrameAt = 0, count = 0;

  const cancel = (cancelGreeting = true) => {
    if (cancelGreeting) options.cancelPrepare();
    generation++; running = ready = busy = greeting = false;
    clearInterval(timer); clearTimeout(loadTimer);
    worker?.terminate(); worker = null; presence.reset();
    video.pause(); video.srcObject = null; // Never stop the shared robot tracks.
    start.disabled = false; pause.disabled = true;
  };
  const fail = (message: string) => { cancel(); status.textContent = message; options.program?.failed(message); };
  const close = () => {
    if (closed) return;
    closed = true; cancel();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', close);
    dialog.close(); dialog.remove();
    options.program?.closed();
  };
  const visibility = () => { if (document.hidden) close(); };
  const live = () => options.available() && video.srcObject === options.stream()
    && options.stream()?.getVideoTracks().some(track => track.readyState === 'live' && track.enabled && !track.muted);

  const tick = async () => {
    if (!running || closed) return;
    if (!live() || document.hidden) { fail('Camera or connection lost. Reconnect and start again.'); return; }
    if (greeting) return;
    const now = performance.now();
    if (!options.sitting()) {
      presence.reset(); status.textContent = 'Waiting for Go2 to report sitting. Detection will not trigger yet.';
    }
    if (busy) {
      if (now - sentAt > 5000) fail('Detection took too long. Pause other camera tools and try again.');
      return;
    }
    if (!ready || video.readyState < 2) return;
    if (video.currentTime === lastVideoTime) {
      if (now - lastFrameAt > 1500) { presence.reset(); status.textContent = 'Waiting for fresh camera frames…'; }
      return;
    }
    lastVideoTime = video.currentTime; lastFrameAt = now;
    if (!options.sitting()) return;
    const token = generation;
    const id = ++frameId;
    busy = true; sentAt = now;
    try {
      const frame = await createImageBitmap(video, { resizeWidth: 640, resizeHeight: Math.max(1, Math.round(640 * video.videoHeight / video.videoWidth)) });
      if (closed || token !== generation) { frame.close(); return; }
      if (!live() || !options.sitting()) { frame.close(); busy = false; presence.reset(); return; }
      worker!.postMessage({ type: 'frame', frame, id }, [frame]);
    } catch (error) {
      if (token === generation) fail(`Could not read the dog’s camera: ${String(error)}`);
    }
  };

  start.onclick = async () => {
    if (closed || running) return;
    if (!options.available()) { fail('Connect to Go2 and resume controls first.'); return; }
    const stream = options.stream();
    if (!stream?.getVideoTracks().some(track => track.readyState === 'live')) {
      fail('Dog camera unavailable. Reconnect with video enabled.'); return;
    }
    running = true; start.disabled = true; pause.disabled = false;
    options.cancelPrepare(); // Stop/restore the previous greeting audio before a new run.
    const token = ++generation;
    status.textContent = 'Preparing the dog: stand, wait 0.5 seconds, then sit…';
    video.srcObject = stream;
    lastVideoTime = -1; lastFrameAt = performance.now();
    try {
      await options.prepare();
      if (closed || token !== generation) return;
      if (!options.available()) throw new Error('Go2 disconnected during preparation.');
      status.textContent = 'Sit requested. Loading person detector…';
      await video.play();
      if (closed || token !== generation) return;
      worker = new Worker(new URL('../../workers/person-worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = event => { if (token === generation) fail(`Person detector failed: ${event.message}`); };
      worker.onmessage = ({data}) => {
        if (closed || token !== generation) return;
        if (data.type === 'error') { fail(`Person detector failed: ${data.message}`); return; }
        if (data.type === 'ready') {
          clearTimeout(loadTimer); ready = true;
          status.textContent = 'Ready. Waiting for sitting and a person in the dog’s view.';
          options.program?.ready();
          return;
        }
        if (data.type !== 'result' || data.id !== frameId || !busy) return;
        busy = false;
        const fresh = performance.now() - sentAt < 1500;
        const eligible = !!live() && options.sitting() && !document.hidden && fresh;
        if (!eligible) { presence.reset(); return; }
        status.textContent = data.people ? `Person visible (${data.people}).` : 'Watching for a person.';
        if (options.program ? data.people > 0 : presence.update(data.people > 0, eligible, sentAt)) {
          if (options.program) {
            result.textContent = 'PERSON DETECTED — running your program response.';
            cancel(false);
            options.program.detected();
            return;
          }
          count++;
          greeting = true;
          result.textContent = 'Person detected. Confirming standing before Shake Hand…';
          void Promise.resolve().then(() => {
            if (closed || token !== generation || !live()) throw new Error('Greeting cancelled.');
            return options.greet();
          }).then(message => {
            if (closed || token !== generation) return;
            cancel(false); // Let the requested voice line finish; Stop/Close still cancel it.
            pause.disabled = false;
            result.textContent = message || `Standing confirmed; Shake Hand requested. Greeting ${count}.`;
            status.textContent = 'Detection finished. Press Start detection for another greeting.';
          }).catch(error => {
            if (!closed && token === generation) fail(`Greeting failed: ${String(error)}`);
          });
        }
      };
      worker.postMessage({ type:'load', wasmRoot: new URL('models/person/wasm/', document.baseURI).href,
        modelUrl: new URL('models/person/efficientdet_lite0.tflite', document.baseURI).href });
      loadTimer = setTimeout(() => { if (token === generation) fail('Model loading timed out. Restart detection to try again.'); }, 60000);
      timer = setInterval(() => { void tick(); }, 300);
    } catch (error) {
      if (token === generation) fail(`Could not start detection: ${String(error)}`);
    }
  };
  pause.onclick = () => {
    cancel();
    try { options.stand(); status.textContent = 'Detection stopped. Stand requested.'; }
    catch (error) { status.textContent = String(error); }
  };
  get<HTMLButtonElement>('[data-close]').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', close);
  document.body.appendChild(dialog); dialog.showModal();
  if (options.program) {
    // Reuse the button's full camera/model lifecycle; the program already sat.
    start.hidden = pause.hidden = true;
    start.click();
  }
  return close;
}

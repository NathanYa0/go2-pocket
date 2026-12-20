interface Options {
  available(): boolean;
  standing(): boolean;
  stream(): MediaStream | null;
  motion(action: string, seconds?: number): Promise<string | void>;
  stop(): void;
  cancel(): void;
}

/** Laptop-only bridge. Closing/backgrounding fails closed; reopening never
 * resumes an old notebook. No command can bypass Pocket's standing/Stop gates. */
export function openNotebookPanel(options: Options): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'parrot-panel notebook-panel';
  dialog.innerHTML = `<h2>Notebook control</h2>
    <div class="notebook-buttons">
      <button data-stop>STOP PROGRAM</button>
      <button data-enable>Enable notebook control</button>
    </div>
    <p data-status role="status">Press Enable when a mentor is ready.</p>
    <p>Keep Pocket visible beside Terminal. Click Enable, then run your script in Terminal.</p>
    <p><strong>To stop: click STOP PROGRAM or press Space / Escape with Pocket focused.</strong> This stops walking and blocks further commands from this script session. In Terminal, Control+C also cancels the example script.</p>
    <p>Supported: stand, sit, shake, laydown, stop, short forward/backward walks (0.1–3 seconds), timed voice recording, and detecting any person.</p>
    <details><summary>Optional: backflips</summary>
    <label><input data-backflip type="checkbox"> Allow backflips for this session</label>
    <p>Enable only after confirming Back Flip works on this dog's model and firmware, with clear space and a mentor holding the remote. Stop cannot guarantee aborting an airborne flip.</p>
    </details>
    <p data-words-done role="status" hidden style="padding:16px;background:#164a31;color:white;border:2px solid #74e8a3;border-radius:12px;font-size:20px"></p>
    <video hidden muted playsinline style="width:100%;max-height:200px"></video>
    <p data-person>Person detector is off.</p>`;
  const status = dialog.querySelector<HTMLElement>('[data-status]')!;
  const wordsDone = dialog.querySelector<HTMLElement>('[data-words-done]')!;
  let wordsDoneTimer: ReturnType<typeof setTimeout> | undefined;
  const personStatus = dialog.querySelector<HTMLElement>('[data-person]')!;
  const video = dialog.querySelector('video')!;
  const enable = dialog.querySelector<HTMLButtonElement>('[data-enable]')!;
  const backflip = dialog.querySelector<HTMLInputElement>('[data-backflip]')!;
  let backflipEnabled = false;
  let key = '', epoch = '', closed = false, active = false;
  let worker: Worker | null = null;
  let ready = false, busy = false, person = false, sentAt = 0, resultAt = 0, frameId = 0, lastFrame = -1;
  let result: { id: string; ok: boolean; error?: string; text?: string } | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let detectionTimer: ReturnType<typeof setInterval> | undefined;
  const request = async (path: string, body: object) => {
    const response = await fetch(`/notebook-bridge/${path}`, { method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(1200) });
    if (!response.ok) throw new Error('Local notebook bridge unavailable');
    return response.json();
  };
  const halt = () => {
    active = false; options.cancel();
    clearTimeout(pollTimer); clearInterval(detectionTimer);
    clearTimeout(wordsDoneTimer); wordsDone.hidden = true;
    worker?.terminate(); worker = null;
    video.pause(); video.srcObject = null;
    if (epoch) {
      void request('disable', { epoch }).catch(() => {});
      epoch = ''; options.stop();
    }
  };
  const close = () => {
    if (closed) return;
    const hadSession = !!epoch;
    closed = true; halt();
    if (!hadSession) options.stop();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', close);
    document.removeEventListener('keydown', stopKey, true);
    dialog.close(); dialog.remove();
  };
  const visibility = () => { if (document.hidden) close(); };
  const stopKey = (event: KeyboardEvent) => {
    if (event.code !== 'Space' && event.key !== 'Escape') return;
    event.preventDefault(); event.stopImmediatePropagation(); close();
  };
  const fail = (message: string) => { halt(); status.textContent = message + ' Close, resume controls, and enable a new session.'; };
  const poll = async () => {
    if (!active || closed) return;
    if (!options.available() || document.hidden) { fail('Robot controls unavailable.'); return; }
    try {
      const fresh = ready && performance.now() - resultAt < 1500;
      const response = await request('poll', { epoch, standing: options.standing(),
        person: fresh && person, detectorReady: fresh, result });
      if (!active || closed) return;
      result = undefined;
      if (!response.enabled) { fail('Notebook session ended. Stop requested.'); return; }
      if (response.command) {
        const command = response.command;
        if (command.action === 'backflip' && !backflipEnabled) throw new Error('Backflips are not enabled for this session');
        if (command.action === 'wait_for_words') {
          clearTimeout(wordsDoneTimer); wordsDone.hidden = true;
        }
        if (command.epoch !== epoch) throw new Error('Replaced notebook session');
        status.textContent = `${command.action} requested by notebook…`;
        // Keep polling during standing confirmation, so Stop and lease loss
        // cancel delayed motions even while a command is pending.
        void options.motion(command.action, command.seconds).then(text => {
          if (active) result = { id: command.id, ok: true, text: typeof text === "string" ? text : undefined };
          if (active && command.action === 'wait_for_words') {
            wordsDone.textContent = `✓ Done! Heard: ${text || '(no words heard)'}`;
            wordsDone.hidden = false;
            wordsDoneTimer = setTimeout(() => { wordsDone.hidden = true; }, (command.display_seconds ?? 5) * 1000);
          }
        }).catch(error => {
          if (active) result = { id: command.id, ok: false, error: String(error) };
        });
      }
      pollTimer = setTimeout(() => { void poll(); }, 150);
    } catch (error) { if (active) fail(String(error)); }
  };
  const tick = async () => {
    if (!active || closed || !ready || busy || video.readyState < 2 || video.currentTime === lastFrame) return;
    if (video.srcObject !== options.stream()) { fail('Dog camera changed.'); return; }
    lastFrame = video.currentTime; busy = true; sentAt = performance.now();
    const id = ++frameId;
    try {
      const frame = await createImageBitmap(video, { resizeWidth: 640,
        resizeHeight: Math.max(1, Math.round(640 * video.videoHeight / video.videoWidth)) });
      if (!active || !worker) { frame.close(); return; }
      worker.postMessage({ type: 'frame', frame, id }, [frame]);
    } catch { busy = false; ready = false; personStatus.textContent = 'Camera unavailable; person events disabled.'; }
  };
  enable.onclick = async () => {
    enable.disabled = true;
    backflip.disabled = true;
    backflipEnabled = backflip.checked;
    try {
      if (!options.available()) throw new Error('Connect Go2 and resume controls first');
      const bootstrap = await fetch('/notebook-bridge/bootstrap');
      if (!bootstrap.ok) throw new Error('Start Pocket with npm run dev:notebook on this laptop');
      key = (await bootstrap.json()).token;
      if (closed) return;
      const response = await request('enable', { allowBackflip: backflipEnabled });
      epoch = response.epoch;
      if (closed) { halt(); return; }
      active = true;
      status.textContent = 'Enabled. Run the notebook connection cell. No motion sent yet.';
      void poll();
      const stream = options.stream();
      if (!stream) { personStatus.textContent = 'No dog video. Person events unavailable.'; return; }
      video.hidden = false;
      video.srcObject = stream;
      await video.play();
      if (!active || closed) return;
      worker = new Worker(new URL('../../workers/person-worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = () => { ready = false; personStatus.textContent = 'Person detector failed.'; };
      worker.onmessage = ({ data }) => {
        if (!active || closed) return;
        if (data.type === 'ready') { ready = true; personStatus.textContent = 'Watching for any person.'; }
        if (data.type === 'error') { ready = false; personStatus.textContent = 'Person detector failed.'; }
        if (data.type === 'result' && data.id === frameId && busy) {
          busy = false; resultAt = sentAt; person = data.people > 0;
          personStatus.textContent = person ? 'Person visible.' : 'No person visible.';
        }
      };
      worker.postMessage({ type: 'load', wasmRoot: new URL('models/person/wasm/', document.baseURI).href,
        modelUrl: new URL('models/person/efficientdet_lite0.tflite', document.baseURI).href });
      detectionTimer = setInterval(() => { void tick(); }, 300);
    } catch (error) { fail(String(error)); }
  };
  dialog.querySelector<HTMLButtonElement>('[data-stop]')!.onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('keydown', stopKey, true);
  window.addEventListener('pagehide', close);
  document.body.appendChild(dialog); dialog.showModal();
  return close;
}

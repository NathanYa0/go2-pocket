import { hasBackflip, parseProgram, ProgramRunner, type PocketProgram } from '../program-runner';
import { waitForProgramPerson } from '../program-person';
interface Options {
  available(): boolean;
  sitting?(): boolean;
  motion(action: string, seconds?: number): Promise<string | void>;
  stream(): MediaStream | null;
  cancel(): void;
  stop(): void;
}
export function openProgramPanel(options: Options): (preserveIdle?: boolean) => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'parrot-panel notebook-panel program-panel';
  dialog.setAttribute('aria-label','Run program file');
  // iOS may not recognize the custom .go2program UTI. Allow file selection
  // and validate size, JSON schema, and actions below before enabling Run.
  dialog.innerHTML = `<h2>Run program file</h2>
    <div class="notebook-buttons"><button data-stop>STOP PROGRAM</button><button data-close>Close</button></div>
    <p>Open the file made by <b>Export to Go2 Pocket (all tests)</b> in your simulation notebook. No Jupyter needed here.</p>
    <button data-open>Open Program</button><input data-file type="file" hidden>
    <p data-name>No program selected.</p>
    <details><summary>Test inputs (pretend only)</summary>
      <label>Words <input data-words value="please sit down"></label>
      <label><input data-person type="checkbox" checked> Pretend a person appears</label>
    </details>
    <label data-flip-label hidden><input data-flip type="checkbox"> This robot supports backflip; clear space and remote ready. Allow this program's backflip.</label>
    <p>Walking uses 100% joystick input, up to 3 seconds per step. Keep space clear and the physical remote ready. STOP PROGRAM / Space / Escape cancels while Pocket is focused. A broken link can prevent stop delivery.</p>
    <label><input data-ready type="checkbox"> Ready to move the real dog; space is clear and remote is ready.</label>
    <div class="program-run-buttons"><button data-test disabled>Test (no movement)</button><button data-run disabled>Run on Dog</button></div>
    <p data-status role="status">Choose a program. Test never sends robot commands.</p><pre data-log style="white-space:pre-wrap;max-height:180px;overflow:auto"></pre>`;
  const get = <T extends Element>(q: string) => dialog.querySelector<T>(q)!;
  const status = get<HTMLElement>('[data-status]'), log = get<HTMLElement>('[data-log]');
  const file = get<HTMLInputElement>('[data-file]'), test = get<HTMLButtonElement>('[data-test]'), run = get<HTMLButtonElement>('[data-run]');
  const ready = get<HTMLInputElement>('[data-ready]'), flip = get<HTMLInputElement>('[data-flip]');
  let program: PocketProgram | null = null, closed = false, busy = false;
  const runner = new ProgramRunner({ ...options,
    person: (seconds, signal) => waitForProgramPerson(options.stream(), seconds, signal, options.sitting),
    progress: message => { status.textContent = message; log.textContent += '[' + new Date().toLocaleTimeString() + '] ' + message + '\n'; log.scrollTop = log.scrollHeight; },
  });
  const update = () => {
    test.disabled = busy || !program;
    run.disabled = busy || !program || !ready.checked || !options.available() || (hasBackflip(program.steps) && !flip.checked);
    get<HTMLButtonElement>('[data-open]').disabled = busy;
  };
  const close = (preserveIdle = false) => {
    // iOS Files temporarily backgrounds the web view. Keep the idle importer
    // alive; active programs must still cancel and stop on backgrounding.
    if (preserveIdle && !busy) return;
    if (closed) return; closed = true; runner.cancel();
    clearInterval(timer); document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('pagehide', pagehide); document.removeEventListener('keydown', key, true);
    dialog.close(); dialog.remove();
  };
  const stop = () => { runner.cancel(); options.cancel(); options.stop(); status.textContent = 'Stopped. Close this panel and Resume controls before starting a new run.'; ready.checked = false; update(); };
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' || (event.code === 'Space' && !(event.target instanceof HTMLInputElement && event.target.type !== 'checkbox'))) {
      event.preventDefault(); event.stopImmediatePropagation(); stop();
    }
  };
  const pagehide = () => close();
  const hidden = () => { if (document.hidden) close(true); };
  get<HTMLButtonElement>('[data-open]').onclick = () => file.click();
  file.onchange = async () => {
    program = null; ready.checked = flip.checked = false; log.textContent = ''; update();
    try {
      const chosen = file.files?.[0]; if (!chosen) return;
      if (chosen.size > 65536) throw new Error('Program exceeds 64 KB.');
      const parsed = parseProgram(await chosen.text());
      if (closed) return; program = parsed;
      get<HTMLElement>('[data-name]').textContent = program.name;
      get<HTMLElement>('[data-flip-label]').hidden = !hasBackflip(program.steps);
      status.textContent = 'Loaded. Press Test first to preview the steps.';
    } catch (error) { status.textContent = String(error); }
    update();
  };
  const start = async (preview: boolean) => {
    if (busy || !program) return;
    if (!preview && (!options.available() || !ready.checked || (hasBackflip(program.steps) && !flip.checked))) return;
    busy = true; log.textContent = ''; update();
    try {
      await runner.run(program, preview, get<HTMLInputElement>('[data-words]').value, get<HTMLInputElement>('[data-person]').checked);
      if (!closed) status.textContent = preview ? 'Test done — no robot commands sent.' : 'Program done. Stop requested.';
    } catch (error) { if (!closed) status.textContent = String(error); }
    finally { busy = false; ready.checked = false; if (!closed) update(); }
  };
  ready.onchange = flip.onchange = update;
  test.onclick = () => { void start(true); }; run.onclick = () => { void start(false); };
  get<HTMLButtonElement>('[data-stop]').onclick = stop; get<HTMLButtonElement>('[data-close]').onclick = () => close();
  dialog.oncancel = event => { event.preventDefault(); stop(); };
  document.addEventListener('visibilitychange', hidden); window.addEventListener('pagehide', pagehide);
  document.addEventListener('keydown', key, true);
  const timer = setInterval(update, 150);
  document.body.appendChild(dialog); dialog.showModal();
  return close;
}

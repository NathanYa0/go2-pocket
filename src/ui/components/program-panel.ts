import { hasBackflip, parseProgram, ProgramRunner, type ProgramOptions, type PocketProgram } from '../program-runner';
import { waitForProgramPerson } from '../program-person';
interface Options extends Pick<ProgramOptions, 'begin' | 'device' | 'finish'> {
  available(): boolean;
  unavailableReason?(): string | null;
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
    <p data-info hidden></p>
    <label data-flip-label hidden><input data-flip type="checkbox"> This robot supports backflip; clear space and remote ready. Allow this program's backflip.</label>
    <p>Timed walks use 100% joystick input. In-place turns use the right joystick. Other velocity steps use sport mode. Both request a stop after at most 3 seconds per step. Keep space clear and the physical remote ready. STOP PROGRAM / Space / Escape cancels while Pocket is focused. A broken link can prevent stop delivery.</p>
    <label><input data-ready type="checkbox"> Ready to move the real dog; space is clear and remote is ready.</label>
    <div class="program-run-buttons"><button data-test disabled>Test (no movement)</button><button data-run disabled>Run on Dog</button></div>
    <p data-run-blocked role="status" hidden></p>
    <p data-status role="status">Choose a program. Test never sends robot commands.</p><pre data-log style="white-space:pre-wrap;max-height:180px;overflow:auto"></pre><canvas data-frame hidden style="max-width:100%"></canvas>`;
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
    const reason = busy ? 'A program is already running.'
      : !program ? 'Open a program file first.'
      : program.previewOnly ? 'This file is preview-only. Export a program that supports the real dog.'
      : !options.available() ? options.unavailableReason?.() || 'Robot control connection unavailable. Close this panel and reconnect.'
      : !ready.checked ? 'Check Ready to move when the space is clear and the remote is ready.'
      : hasBackflip(program.steps) && !flip.checked ? 'Confirm the backflip checkbox before running this program.' : '';
    run.disabled = !!reason;
    const blocked = get<HTMLElement>('[data-run-blocked]');
    blocked.textContent = reason ? `Cannot run: ${reason}` : '';
    blocked.hidden = !reason;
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
    get<HTMLElement>('[data-info]').hidden=true;
    get<HTMLCanvasElement>('[data-frame]').hidden=true;
    program = null; ready.checked = flip.checked = false; log.textContent = ''; update();
    try {
      const chosen = file.files?.[0]; if (!chosen) return;
      if (chosen.size > 65536) throw new Error('Program exceeds 64 KB.');
      const parsed = parseProgram(await chosen.text());
      if (closed) return; program = parsed;
      get<HTMLElement>('[data-name]').textContent = program.name;
      get<HTMLElement>('[data-flip-label]').hidden = !hasBackflip(program.steps);
      const info = get<HTMLElement>('[data-info]');
      const actions = new Set<string>();
      function collect(steps: PocketProgram['steps']) {
        for (const step of steps) { actions.add(step.action); collect(step.then ?? []); collect(step.otherwise ?? []); }
      }
      collect(parsed.steps);
      info.textContent = [
        parsed.previewOnly && 'Preview only. Run on Dog is disabled.',
        actions.has('reset') && 'Reset checks the start position. Return manually if needed.',
        actions.has('listen') && 'Listen records the dog microphone. Replay saves the clip to the robot library.',
        actions.has('say') && 'Say plays a named clip from the robot library.',
        actions.has('person_visible') && 'Person check sits first and watches for one second.',
      ].filter(Boolean).join(' ');
      info.hidden = !info.textContent;
      status.textContent = 'Loaded. Press Test first to preview the steps.';
    } catch (error) { status.textContent = String(error); }
    update();
  };
  const start = async (preview: boolean) => {
    if (busy || !program) return;
    if (!preview && (program.previewOnly || !options.available() || !ready.checked || (hasBackflip(program.steps) && !flip.checked))) return;
    get<HTMLCanvasElement>('[data-frame]').hidden=true;
    busy = true; log.textContent = ''; update();
    try {
      await runner.run(program, preview, get<HTMLInputElement>('[data-words]').value, get<HTMLInputElement>('[data-person]').checked);
      if (!closed) status.textContent = preview ? 'Test done — no robot commands sent.' : 'Program finished.';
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
  update();
  return close;
}

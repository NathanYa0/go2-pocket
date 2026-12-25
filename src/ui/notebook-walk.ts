/** Bounded notebook walking on the same controller transport as the joysticks.
 * Input is a fixed joystick deflection, not a calibrated metres/second.
 * Cancellation and expiry stop publishing motion; no delayed tick can restart it.
 */
// 12% was reported to produce little/no walking on the real robot.
// Adjust this one value for notebook walks; full input needs supervised validation.
export const NOTEBOOK_WALK_INPUT = 1.0;

export class NotebookWalkRunner {
  private generation = 0;
  private moving = false;
  private busy = false;
  constructor(private deps: {
    available(): boolean;
    stand(): Promise<void>;
    freeWalk(): void;
    send(forward: number, right: number): void;
    halt(): void;
    now?(): number;
    sleep?(ms: number): Promise<void>;
  }) {}
  cancel(): void {
    this.generation++;
    if (this.moving) { this.moving = false; this.deps.halt(); }
  }
  async run(direction: 'forward' | 'backward', seconds: number): Promise<void> {
    if (!['forward', 'backward'].includes(direction) || !Number.isFinite(seconds) || seconds < .1 || seconds > 3)
      throw new Error('Walk forward/backward for 0.1–3 seconds.');
    return this.drive(direction === 'forward' ? NOTEBOOK_WALK_INPUT : -NOTEBOOK_WALK_INPUT, 0, seconds);
  }
  async turn(yaw: number, seconds: number): Promise<void> {
    if (!Number.isFinite(yaw) || !yaw || Math.abs(yaw)>1.5 || !Number.isFinite(seconds) || seconds<.1 || seconds>3)
      throw new Error('Invalid joystick turn.');
    // Positive yaw is left. Right stick X increases to the right.
    return this.drive(0, -yaw / 1.5, seconds);
  }
  private async drive(forward: number, right: number, seconds: number): Promise<void> {
    if (this.busy) throw new Error('A notebook walk is already running.');
    this.busy = true;
    const epoch = ++this.generation;
    const now = this.deps.now ?? (() => performance.now());
    const sleep = this.deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const check = () => {
      if (epoch !== this.generation || !this.deps.available()) throw new Error('Notebook walk cancelled or disconnected.');
    };
    try {
      check(); await this.deps.stand(); check();
      this.deps.freeWalk();
      await sleep(300); check();
      this.moving = true;
      const end = now() + seconds * 1000;
      while (now() < end) {
        check(); this.deps.send(forward, right);
        await sleep(Math.min(50, Math.max(0, end - now())));
      }
      check();
    } finally {
      if (this.moving) { this.moving = false; this.deps.halt(); }
      this.busy = false;
    }
  }
}

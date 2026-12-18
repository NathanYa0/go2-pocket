/** Debounce detections; require a confirmed empty view before another greeting. */
export class PersonPresence {
  private seenSince: number | null = null;
  private emptySince: number | null = null;
  private triggered = false;
  private lastAt: number | null = null;

  reset(): void {
    this.seenSince = this.emptySince = this.lastAt = null;
    this.triggered = false;
  }

  update(person: boolean, eligible: boolean, at: number): boolean {
    if (!eligible) { this.reset(); return false; }
    // Missing frames cannot count toward either continuous presence or absence.
    if (this.lastAt !== null && (at - this.lastAt > 1500 || at < this.lastAt)) {
      this.seenSince = this.emptySince = null;
    }
    this.lastAt = at;
    if (!person) {
      this.seenSince = null;
      this.emptySince ??= at;
      if (at - this.emptySince >= 2000) this.triggered = false;
      return false;
    }
    this.emptySince = null;
    this.seenSince ??= at;
    // Camera debounce: change 1000 (ms) to change how long a person must remain
    // visible. Separate from app.ts's 100 ms pause AFTER standing confirmation.
    // The panel ends after one greeting even though this helper can rearm.
    if (this.triggered || at - this.seenSince < 1000) return false;
    this.triggered = true;
    return true;
  }
}

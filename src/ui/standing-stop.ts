/** Latches before cancellation so delayed action callbacks cannot restart motion. */
export class StandingStop {
  active = false;
  engage(cancel: () => void, request: (id: number) => void): void {
    this.active = true;
    // Dispatch StopMove even if a UI cleanup fails. Never replace damping with stand.
    try { cancel(); } finally { request(1003); }
    // Do not send StandUp: stopping must not make a resting dog get up.
  }
  resume(): void { this.active = false; }
  permitsSport(id: number): boolean {
    return !this.active || id === 1001 || id === 1003;
  }
}

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';

// Local notebook transport only. Robot authentication stays in Pocket's
// existing WebRTC connection. This broker never accepts Python or raw API ids.
export class NotebookBroker {
  constructor(now = Date.now) {
    this.now = now;
    this.epoch = randomUUID();
    this.enabled = false;
    this.allowBackflip = false;
    this.browserAt = 0;
    this.ownerAt = 0;
    this.owner = null;
    this.pending = null;
    this.state = { person: false, detectorReady: false, standing: false };
  }
  disable(reason = 'Notebook control stopped') {
    this.enabled = false;
    this.allowBackflip = false;
    this.owner = null;
    this.epoch = randomUUID();
    this.pending?.finish({ ok: false, error: reason });
    this.pending = null;
  }
  check() {
    if (this.enabled && (this.now() - this.browserAt > 1500 ||
      (this.owner && this.now() - this.ownerAt > 2000))) this.disable('Connection heartbeat lost');
    if (this.pending && this.now() > this.pending.deadline) this.disable('Command timed out; re-enable in Pocket');
  }
  call(path, body, role) {
    this.check();
    if (role === 'browser') {
      if (path === 'enable') {
        if (this.enabled) throw new Error('Already enabled; stop the existing session first');
        this.disable();
        this.enabled = true;
        this.allowBackflip = body.allowBackflip === true;
        this.browserAt = this.now();
        return { epoch: this.epoch };
      }
      if (path === 'disable') { if (body.epoch === this.epoch) this.disable(); return { ok: true }; }
      if (path === 'poll') {
        this.browserAt = this.now();
        if (body.epoch !== this.epoch) return { enabled: false };
        this.state = { person: body.person === true, detectorReady: body.detectorReady === true, standing: body.standing === true };
        if (body.result && this.pending?.id === body.result.id) {
          this.pending.finish({ ok: body.result.ok === true, error: String(body.result.error || ''), text: typeof body.result.text === 'string' ? body.result.text.slice(0, 2048) : '' });
          this.pending = null;
        }
        const command = this.pending && !this.pending.delivered ?
          { id: this.pending.id, action: this.pending.action, seconds: this.pending.seconds, display_seconds: this.pending.displaySeconds, epoch: this.epoch } : null;
        if (command) this.pending.delivered = true;
        return { enabled: this.enabled, command };
      }
      throw new Error('Unknown browser operation');
    }
    if (path === 'claim') {
      if (!this.enabled) throw new Error('A mentor must enable Notebook control in Pocket first');
      if (this.owner) throw new Error('Another notebook owns this session; stop it first');
      this.owner = randomUUID(); this.ownerAt = this.now();
      return { owner: this.owner, epoch: this.epoch, capabilities: ['stand', 'sit', 'shake', 'laydown', 'stop', 'person_visible', 'wait_for_words', 'walk_forward', 'walk_backward', ...(this.allowBackflip ? ['backflip'] : [])] };
    }
    if (!this.enabled || body.owner !== this.owner || body.epoch !== this.epoch)
      throw new Error('Session stopped or replaced; re-enable in Pocket');
    if (path === 'heartbeat' || path === 'state') {
      this.ownerAt = this.now();
      return this.state;
    }
    if (path === 'command') {
      if (!['stand', 'sit', 'shake', 'laydown', 'stop', 'wait_for_words', 'walk_forward', 'walk_backward', ...(this.allowBackflip ? ['backflip'] : [])].includes(body.action)) throw new Error('Unsupported hardware command; backflip requires explicit session enable');
      if (body.action === 'stop') { this.disable(); return { ok: true }; }
      const walking = body.action === 'walk_forward' || body.action === 'walk_backward';
      const seconds = body.action === 'wait_for_words' || walking ? body.seconds : 0;
      if (walking && (!Number.isFinite(seconds) || seconds < .1 || seconds > 3)) throw new Error('Walking time must be 0.1–3 seconds');
      const displaySeconds = body.display_seconds ?? 5;
      if (body.action === 'wait_for_words' && (!Number.isFinite(displaySeconds) || displaySeconds < 0 || displaySeconds > 60)) throw new Error('Done display time must be 0–60 seconds');
      if (body.action === 'wait_for_words' && (!Number.isInteger(seconds) || seconds < 1 || seconds > 60)) throw new Error('Recording time must be 1–60 seconds');
      if (this.pending) throw new Error('Another command is pending');
      return new Promise(finish => {
        this.pending = { id: randomUUID(), action: body.action, seconds, displaySeconds, deadline: this.now() + (walking ? 12000 : seconds ? (seconds + 75) * 1000 : 10000), delivered: false, finish };
      });
    }
    throw new Error('Unknown notebook operation');
  }
}

export function notebookPlugin(options = {}) {
  return {
    name: 'local-notebook-bridge',
    configureServer(server) {
      if (process.env.GO2_NOTEBOOK_BRIDGE !== '1') return;
      const broker = new NotebookBroker();
      const notebookKey = randomBytes(32).toString('hex');
      const browserKey = randomBytes(32).toString('hex');
      const configFile = options.configFile || resolve('output/notebook-bridge.json');
      let origin = '';
      const timer = setInterval(() => broker.check(), 100);
      server.httpServer.once('listening', () => {
        const address = server.httpServer.address();
        origin = `http://127.0.0.1:${address.port}`;
        mkdirSync(resolve(configFile, '..'), { recursive: true });
        writeFileSync(configFile, JSON.stringify({ url: `${origin}/notebook-bridge`, token: notebookKey }), { mode: 0o600 });
        chmodSync(configFile, 0o600);
      });
      server.httpServer.once('close', () => {
        clearInterval(timer); broker.disable();
        try { unlinkSync(configFile); } catch {}
      });
      server.middlewares.use('/notebook-bridge', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        const fail = (message, status = 400) => { res.statusCode = status; res.end(JSON.stringify({ error: message })); };
        // Also check Host to reject DNS rebinding; never expose a CORS route.
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) || !origin || req.headers.host !== new URL(origin).host ||
          (req.headers.origin && req.headers.origin !== origin)) return fail('Local origin required', 403);
        const path = req.url.split('?')[0].replace(/^\//, '');
        if (path === 'bootstrap' && req.method === 'GET' && req.headers['sec-fetch-site'] === 'same-origin') {
          return res.end(JSON.stringify({ token: browserKey }));
        }
        const auth = req.headers.authorization;
        const role = auth === `Bearer ${browserKey}` ? 'browser' : auth === `Bearer ${notebookKey}` ? 'notebook' : null;
        if (!role || req.method !== 'POST') return fail('Authentication required', 403);
        try {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 4096) return fail('Request too large', 413);
          }
          res.end(JSON.stringify(await broker.call(path, JSON.parse(raw || '{}'), role)));
        } catch (error) { fail(error.message); }
      });
    },
  };
}

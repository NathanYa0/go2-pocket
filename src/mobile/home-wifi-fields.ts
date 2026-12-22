import { Capacitor, registerPlugin } from '@capacitor/core';

interface WifiDetails { ssid: string; password: string }
interface Network { connected: boolean; ssid: string; canReadName: boolean }
interface NetworkNames { ssids: string[] }
const wifi = registerPlugin<{
  current(): Promise<Network>;
  list(): Promise<NetworkNames>;
  saved(options: { ssid?: string }): Promise<WifiDetails>;
  save(options: WifiDetails): Promise<void>;
  forget(options: { ssid: string }): Promise<void>;
}>('HomeWifi');
const codes = registerPlugin<{
  choose(): Promise<WifiDetails>;
  networks(): Promise<NetworkNames>;
}>('WifiCode');

function isHotspot(name: string): boolean {
  if (/^Go2_/i.test(name)) return true;
  try { return name === localStorage.getItem('go2_hotspot_ssid'); }
  catch { return false; }
}

/** Mounted only on the home network form. The caller confirms the BLE change before saving. */
export class HomeWifiFields {
  static attach(ssid: HTMLInputElement, password: HTMLInputElement, reveal: HTMLInputElement) {
    if (Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('HomeWifi')) {
      return new HomeWifiFields(ssid, password, reveal);
    }
  }

  private readonly life = new AbortController();
  private readonly tools = document.createElement('div');
  private readonly rememberLabel = document.createElement('label');
  private readonly remember = document.createElement('input');
  private readonly note = document.createElement('div');
  private readonly pick = document.createElement('button');
  private readonly forget = document.createElement('button');
  private readonly list = document.createElement('button');
  private readonly panel = document.createElement('div');
  private readonly choices = document.createElement('div');
  private readonly screenshot = document.createElement('button');
  private readonly help = document.createElement('div');
  private savedNames: string[] = [];
  private imageNames: string[] = [];
  private listRequest = 0;
  private timer: number;
  private debounce?: number;
  private revision = 0;
  private checking = false;
  private busy = false;
  private edited = false;
  private network?: Network;
  private message = '';
  private asleep = false;

  private constructor(private ssid: HTMLInputElement, private password: HTMLInputElement, private reveal: HTMLInputElement) {
    this.tools.className = 'wifi-tools';
    this.note.dataset.wifiNote = '';
    this.note.setAttribute('aria-live', 'polite');
    this.pick.type = this.forget.type = this.list.type = this.screenshot.type = 'button';
    this.pick.textContent = 'Import QR';
    this.pick.setAttribute('aria-label', 'Import Wi-Fi QR from Photos');
    this.pick.dataset.wifiImport = '';
    this.pick.hidden = !Capacitor.isPluginAvailable('WifiCode');
    this.forget.textContent = 'Forget';
    this.forget.setAttribute('aria-label', 'Forget this saved Wi-Fi network');
    this.forget.dataset.wifiForget = '';
    this.forget.hidden = true;
    this.list.textContent = 'Networks';
    this.list.dataset.wifiList = '';
    this.list.setAttribute('aria-expanded', 'false');
    this.list.onclick = () => this.panel.hidden ? void this.openList() : this.closeList();
    this.tools.append(this.note, this.list, this.pick, this.forget);
    ssid.parentElement!.before(this.tools);
    ssid.placeholder = 'Type a network name';
    this.panel.hidden = true;
    this.panel.dataset.wifiOptions = '';
    this.panel.setAttribute('role', 'group');
    this.panel.setAttribute('aria-label', 'Wi-Fi networks');
    this.screenshot.textContent = 'Choose Wi-Fi screenshot';
    this.screenshot.dataset.wifiScreenshot = '';
    this.screenshot.hidden = this.pick.hidden;
    this.screenshot.onclick = () => void this.readScreenshot();
    this.help.setAttribute('aria-live', 'polite');
    this.panel.append(this.choices, this.help, this.screenshot);
    ssid.parentElement!.after(this.panel);
    this.rememberLabel.className = reveal.parentElement!.className;
    this.remember.type = 'checkbox';
    this.remember.name = 'remember';
    this.remember.checked = true;
    this.rememberLabel.append(this.remember, 'Remember on this iPhone');
    reveal.parentElement!.after(this.rememberLabel);

    const options = { signal: this.life.signal };
    ssid.addEventListener('input', () => {
      this.changeName(ssid.value, true);
    }, options);
    password.addEventListener('input', () => {
      this.edit();
      this.message = '';
      this.render();
    }, options);
    this.pick.onclick = () => void this.action('import');
    this.forget.onclick = () => void this.action('forget');
    const suspend = () => { this.asleep = true; this.mask(); };
    const resume = () => { this.asleep = false; void this.refresh(); };
    window.addEventListener('go2-suspend', suspend, options);
    window.addEventListener('go2-resume', resume, options);
    document.addEventListener('visibilitychange', () => document.hidden ? suspend() : resume(), options);
    this.timer = window.setInterval(() => void this.refresh(), 6000);
    void this.refresh();
  }

  private changeName(name: string, typing: boolean): void {
    this.closeList();
    this.edit();
    this.clearPassword();
    this.forget.hidden = true;
    if (!typing) this.ssid.value = name;
    this.message = '';
    this.render();
    if (!name || isHotspot(name)) return;
    if (typing) this.debounce = window.setTimeout(() => void this.lookup(name), 250);
    else void this.lookup(name);
  }

  private closeList(): void {
    this.listRequest++;
    this.list.setAttribute('aria-expanded', 'false');
    this.panel.hidden = true;
    this.choices.replaceChildren();
  }

  private async openList(): Promise<void> {
    if (this.ssid.disabled || this.busy) return;
    this.list.setAttribute('aria-expanded', 'true');
    this.panel.hidden = false;
    this.help.textContent = this.screenshot.hidden ? 'You can also type a name above.'
      : 'To list nearby networks, take a screenshot of Settings → Wi-Fi and choose it here.';
    this.showNames();
    const request = ++this.listRequest;
    try {
      const { ssids } = await wifi.list();
      if (request !== this.listRequest) return;
      this.savedNames = ssids;
      this.showNames();
    } catch {
      if (request === this.listRequest) this.help.textContent = 'Couldn’t load saved networks. Type a name or choose a screenshot.';
    }
  }

  private showNames(): void {
    if (this.panel.hidden) return;
    this.choices.replaceChildren();
    const seen = new Set<string>();
    const group = (title: string, names: string[]) => {
      const section = document.createElement('div');
      const heading = document.createElement('strong');
      heading.textContent = title;
      section.append(heading);
      for (const name of names) {
        if (!name.trim() || isHotspot(name) || seen.has(name)) continue;
        seen.add(name);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.wifiChoice = '';
        button.textContent = name;
        button.dir = 'auto';
        button.onclick = () => {
          if (this.ssid.disabled || this.busy) return;
          this.changeName(name, false);
          this.list.focus({ preventScroll: true });
        };
        section.append(button);
      }
      if (section.childElementCount > 1) this.choices.append(section);
    };
    if (this.network?.connected && this.network.canReadName) group('Current Wi-Fi', [this.network.ssid]);
    group('From screenshot · Check spelling', this.imageNames);
    group('Saved in Go2 Pocket', this.savedNames);
  }

  private async readScreenshot(): Promise<void> {
    if (this.busy || this.ssid.disabled) return;
    const request = this.listRequest;
    this.busy = true;
    this.screenshot.textContent = 'Reading screenshot…';
    this.setDisabled(false);
    try {
      const { ssids } = await codes.networks();
      if (request !== this.listRequest || !ssids.length) return;
      this.imageNames = ssids.filter(name => !isHotspot(name));
      this.showNames();
      this.help.textContent = this.imageNames.length
        ? 'Tap a name, then check it in the field above.'
        : 'No home networks found. Try another screenshot or type a name.';
    } catch {
      if (request === this.listRequest) this.help.textContent = 'Choose a clear screenshot of Settings → Wi-Fi, or type a name above.';
    } finally {
      this.busy = false;
      this.screenshot.textContent = 'Choose Wi-Fi screenshot';
      this.setDisabled(this.ssid.disabled);
    }
  }

  private mask(): void {
    this.reveal.checked = false;
    this.password.type = 'password';
  }

  private clearPassword(): void {
    this.mask();
    this.password.value = '';
  }

  private edit(): void {
    this.edited = true;
    this.revision++;
    clearTimeout(this.debounce);
  }

  private render(): void {
    const network = this.network;
    const warning = network?.connected === false
      ? 'This iPhone is not connected to Wi-Fi. Join your home network in Settings → Wi-Fi.'
      : network?.ssid && isHotspot(network.ssid) ? 'Your iPhone is on the Go2 hotspot. Use your home Wi-Fi below.'
      : this.edited && network?.ssid && this.ssid.value && this.ssid.value !== network.ssid
        ? 'Your iPhone is on a different network. Check the Wi-Fi name.' : '';
    const hint = this.message || (!this.edited && network?.ssid && network.ssid === this.ssid.value
      ? 'Using this iPhone’s Wi-Fi.' : !this.ssid.value && !warning ? 'Type your Wi-Fi name or tap Networks.' : '');
    this.note.textContent = [warning, hint].filter(Boolean).join(' ');
    this.note.classList.toggle('wifi-warning', !!warning);
  }

  private async refresh(): Promise<void> {
    if (this.checking || this.asleep || document.hidden || this.busy || this.ssid.disabled) return;
    this.checking = true;
    try {
      const network = await wifi.current();
      if (this.life.signal.aborted || this.ssid.disabled || this.busy || this.asleep) return;
      if (this.network?.connected === network.connected && this.network.ssid === network.ssid) return;
      this.network = network;
      this.showNames();
      if (!this.edited) {
        const name = network.connected && network.canReadName && !isHotspot(network.ssid) ? network.ssid : '';
        this.ssid.value = name;
        this.clearPassword();
        this.forget.hidden = true;
        this.message = '';
        this.render();
        await this.lookup(name || undefined);
      }
    } catch {
      this.message = 'Couldn’t check Wi-Fi. Enter your network details below.';
    } finally {
      this.checking = false;
      this.render();
    }
  }

  // Omit the name only for a clearly labelled last-saved suggestion. A new
  // or edited SSID must never inherit a password from a different network.
  private async lookup(name?: string): Promise<void> {
    const revision = ++this.revision;
    try {
      const entry = await wifi.saved(name ? { ssid: name } : {});
      if (revision !== this.revision || this.ssid.disabled || !entry.ssid || isHotspot(entry.ssid)) return;
      if (name && (entry.ssid !== name || this.ssid.value !== name)) return;
      this.mask();
      this.ssid.value = entry.ssid;
      this.password.value = entry.password;
      this.forget.hidden = false;
      this.message = name ? 'Password filled from this iPhone’s Keychain.' : 'Last saved Wi-Fi. Check the network name.';
    } catch {
      if (revision === this.revision) this.message = 'Couldn’t read saved Wi-Fi. Enter the details below.';
    }
    this.render();
  }

  private async action(action: 'import' | 'forget'): Promise<void> {
    if (this.busy || this.ssid.disabled) return;
    this.closeList();
    this.busy = this.pick.disabled = this.forget.disabled = true;
    clearTimeout(this.debounce);
    const revision = ++this.revision;
    try {
      if (action === 'import') {
        const entry = await codes.choose();
        if (!entry.ssid || revision !== this.revision || this.ssid.disabled) return;
        if (isHotspot(entry.ssid)) throw Error();
        this.edit();
        this.mask();
        this.forget.hidden = true;
        this.ssid.value = entry.ssid;
        this.password.value = entry.password;
        this.message = 'Imported from QR. Check the network name before sending.';
      } else {
        await wifi.forget({ ssid: this.ssid.value });
        if (revision !== this.revision) return;
        this.savedNames = this.savedNames.filter(name => name !== this.ssid.value);
        this.edit();
        this.clearPassword();
        this.remember.checked = false;
        this.forget.hidden = true;
        this.message = 'Removed saved details from Go2 Pocket.';
      }
    } catch {
      if (revision === this.revision) this.message = action === 'import'
        ? 'Choose an image with one home Wi-Fi QR code, or enter the details manually.'
        : 'Couldn’t forget this network. Unlock your iPhone and try again.';
    } finally {
      this.busy = false;
      this.pick.disabled = this.forget.disabled = this.ssid.disabled;
      this.render();
    }
  }

  submitting(): void {
    this.closeList();
    this.edit();
    this.clearPassword();
    this.message = '';
    this.render();
  }

  setDisabled(disabled: boolean): void {
    this.remember.disabled = disabled;
    this.screenshot.disabled = this.list.disabled = this.pick.disabled = this.forget.disabled = disabled || this.busy;
  }

  async confirmed(ssid: string, password: string): Promise<boolean> {
    if (this.life.signal.aborted || !this.remember.checked || isHotspot(ssid)) return true;
    try {
      await wifi.save({ ssid, password });
      this.forget.hidden = false;
      this.message = 'Saved in this iPhone’s Keychain.';
      this.render();
      return true;
    } catch { return false; }
  }

  destroy(): void {
    this.life.abort();
    this.closeList();
    this.panel.remove();
    this.ssid.removeAttribute('placeholder');
    clearInterval(this.timer);
    this.edit();
    this.clearPassword();
    this.tools.remove();
    this.rememberLabel.remove();
  }
}

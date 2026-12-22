import { fullRobotSerial, type FoundRobot } from '../../connection/auto-discovery';
import { findDogOnWifi } from '../../connection/wifi-handoff';
import { dogAddress, dogForDevice, findDogService, findSavedDogIp, type DogProfile } from '../../mobile/dog-profiles';
import { setupBluetooth } from '../../mobile/setup-bluetooth';
import { native } from '../../mobile/platform';
import { HomeWifiFields } from '../../mobile/home-wifi-fields';
import { wifiRegionControl } from './wifi-regions';

type Exit = (mode: 'AP' | 'STA-L', robot?: FoundRobot) => void;

/** Always verify the named dog over Bluetooth before accepting Wi-Fi details. */
export class HomeWifiSetup {
  private readonly view = document.createElement('section');
  private readonly life = new AbortController();
  private search?: AbortController;
  private address = '';
  private sn = '';
  private waiting = false;
  private active = !document.hidden;
  private wifiFields?: HomeWifiFields;
  private bluetooth: ReturnType<typeof setupBluetooth>;

  constructor(parent: HTMLElement, private dog: DogProfile, private exit: Exit, hotspotVerified = false, returnMode: 'AP' | 'STA-L' = 'AP') {
    this.bluetooth = setupBluetooth(dog.id);
    this.view.className = 'connection-modal connection-panel home-wifi';
    this.view.innerHTML = `
      <button class="conn-back-link" type="button" data-cancel>‹ Back to Connect</button>
      <p class="pocket-eyebrow">HOME WI-FI SETUP</p>
      <h2 class="conn-title"></h2>
      <ol class="wifi-steps" aria-label="Setup progress">
        <li>${hotspotVerified ? 'Hotspot' : 'Dog'}</li><li>Bluetooth</li><li>Wi-Fi</li><li>Connect</li>
      </ol>
      <section data-step="1">
        <h3>Verify your Go2</h3>
        <p>${hotspotVerified ? 'Hotspot verified.' : 'Setting up over Bluetooth. You can stay on home Wi-Fi.'} Keep your Go2 nearby and Bluetooth on.</p>
        <div data-devices></div>
        <button class="btn-scan" data-scan>Scan again</button>
      </section>
      <section data-step="2" hidden>
        <h3>Home network</h3>
        <p data-verified></p>
        <button type="button" class="btn-scan" data-already>Already on Wi-Fi? Find my dog</button>
        <form autocomplete="off">
          <label>Wi-Fi name (SSID)<input name="ssid" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
          <label>Password<input name="password" type="password" autocapitalize="none" autocorrect="off" spellcheck="false" required autocomplete="off"></label>
          <label class="wifi-check"><input type="checkbox" name="reveal">Show password</label>
          <p>Keep Go2 still. Joining home Wi-Fi turns off its hotspot.</p>
          <button type="submit" class="btn-connect">Switch Go2 to home Wi-Fi</button>
        </form>
        <button class="btn-scan" data-recheck hidden>Verify over Bluetooth again</button>
        <button class="btn-scan" data-check-lan hidden>Check Wi-Fi without resending</button>
      </section>
      <section data-step="3" hidden>
        <h3>Join the same Wi-Fi</h3>
        <p data-save-error hidden>Couldn’t remember Wi-Fi on this iPhone. You can still connect.</p>
        <p data-ready></p>
        <p>Keep this ${native ? 'phone' : 'computer'} on <strong data-ssid></strong> or join it in <b>Wi-Fi settings</b>.</p>
        <div data-result></div>
        <button class="btn-connect" data-retry>Find and connect now</button>
        <button class="btn-scan" data-manual>Enter IP manually</button>
        <button class="btn-scan" data-settings hidden>Open Go2 Pocket settings</button>
      </section>
      <p role="status" aria-live="polite"></p>`;
    parent.append(this.view);
    this.el('h2').textContent = dog.name;
    this.el('.wifi-check').after(wifiRegionControl().wrap);
    this.el('[data-cancel]').onclick = () => exit(this.waiting ? 'STA-L' : returnMode);
    this.el('[data-scan]').onclick = this.el('[data-recheck]').onclick = () => void this.scan();
    this.el('[name=reveal]').onchange = () => {
      this.input('password').type = this.input('reveal').checked ? 'text' : 'password';
    };
    this.el('form').onsubmit = e => { e.preventDefault(); void this.apply(); };
    this.el('[data-check-lan]').onclick = () => this.waitForWifi(false);
    this.el('[data-already]').onclick = () => this.waitForWifi();
    this.el('[data-settings]').onclick = async () => {
      try {
        const { BleClient } = await import('@capacitor-community/bluetooth-le');
        await BleClient.openAppSettings();
      } catch {
        this.status('Open Settings → Privacy & Security → Local Network and enable Go2 Pocket.', true);
      }
    };
    this.el('[data-retry]').onclick = () => void this.discover(true);
    this.el('[data-manual]').onclick = () => exit('STA-L', { ip: '', sn: this.sn });
    const options = { signal: this.life.signal };
    window.addEventListener('go2-suspend', () => this.setActive(false), options);
    window.addEventListener('go2-resume', () => this.setActive(true), options);
    document.addEventListener('visibilitychange', () => this.setActive(!document.hidden), options);
    void this.scan();
  }

  private el<T extends HTMLElement = HTMLElement>(selector: string): T {
    return this.view.querySelector<T>(selector)!;
  }
  private input(name: string): HTMLInputElement { return this.el(`[name=${name}]`); }

  private step(number: number): void {
    this.view.querySelectorAll<HTMLElement>('[data-step]').forEach(el => el.hidden = Number(el.dataset.step) !== number);
    this.view.querySelectorAll('li').forEach((el, i) => {
      el.classList.toggle('done', i < number);
      if (i === number) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
    });
    this.status('');
    this.view.parentElement?.scrollTo(0, 0);
  }

  private status(message: string, error = false): void {
    const status = this.el('[role=status]');
    status.textContent = message;
    status.classList.toggle('wifi-error', error);
  }

  private async scan(): Promise<void> {
    const { signal } = this.life;
    this.wifiFields?.destroy();
    this.wifiFields = undefined;
    this.step(1);
    this.el('[data-devices]').replaceChildren();
    this.el('[data-scan]').hidden = true;
    this.status(`Looking for ${this.dog.name} over Bluetooth…`);
    await this.release();
    this.sn = '';
    try {
      const dogs = await this.bluetooth.scanDogs(signal);
      if (signal.aborted) return;
      const nearby = dogs.map(item => ({ ...item, profile: dogForDevice(item.name) }));
      const matches = nearby.filter(item => this.dog.device
        ? item.profile?.id === this.dog.id : !item.profile);
      if (matches.length === 1) return this.verify(matches[0].address);
      if (!matches.length) {
        const found = nearby.map(item => item.profile?.name).filter(Boolean);
        this.status(`${found.length ? 'Found ' + found.join(', ') + '. ' : ''}${this.dog.name} wasn’t found. Move closer, disconnect other Bluetooth controllers and scan again.`);
      } else if (this.dog.device) {
        this.status(`More than one nearby Go2 is advertising as ${this.dog.name}. Move away from the other robot and scan again.`, true);
      } else {
        this.status(`Choose the Bluetooth device for ${this.dog.name}.`);
        for (const item of matches) {
          const button = document.createElement('button');
          button.className = 'btn-connect';
          button.textContent = item.name;
          button.onclick = () => void this.verify(item.address);
          this.el('[data-devices]').append(button);
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      this.status(native ? 'Could not scan. Allow Bluetooth for Go2 Pocket in phone Settings and try again.'
        : error instanceof Error ? error.message : 'Could not scan. Start scripts/open-go2.sh in iTerm and allow Bluetooth.', true);
    }
    this.el('[data-scan]').hidden = false;
  }

  private async verify(address: string): Promise<void> {
    const { signal } = this.life;
    this.address = address;
    this.el('[data-scan]').hidden = true;
    this.el('[data-devices]').replaceChildren();
    this.status(`Verifying ${this.dog.name} over Bluetooth…`);
    try {
      const sn = await this.bluetooth.identifyDog(address, this.dog.id, signal);
      if (signal.aborted) return;
      const saved = dogAddress(this.dog.id).sn;
      if (!fullRobotSerial(sn) || (saved && sn !== saved)) throw new Error('The serial number does not match this dog. Select the correct Go2.');
      this.sn = sn;
      this.el('[data-already]').hidden = false;
      this.el('[data-verified]').textContent = `Verified over Bluetooth · ${this.dog.name}`;
      this.el('[data-recheck]').hidden = this.el('[data-check-lan]').hidden = true;
      this.step(2);
      this.wifiFields = HomeWifiFields.attach(this.input('ssid'), this.input('password'), this.input('reveal'));
    } catch (err) {
      if (signal.aborted) return;
      this.release();
      this.status(err instanceof Error ? err.message : 'Could not verify Go2.', true);
      this.el('[data-scan]').hidden = false;
    }
  }

  private async apply(): Promise<void> {
    const submit = this.el<HTMLButtonElement>('[type=submit]');
    if (submit.disabled || !this.sn || !this.address || this.waiting || !this.active) return;
    const ssid = this.input('ssid').value;
    const password = this.input('password').value;
    const bytes = (value: string) => new TextEncoder().encode(value).length;
    if (!ssid.trim() || bytes(ssid) > 32 || bytes(password) < 8 || bytes(password) > 63 || /[\0\r\n]/.test(ssid + password)) {
      this.status('Use a Wi-Fi name up to 32 bytes and a password of 8–63 bytes.', true);
      return;
    }
    this.el('[data-check-lan]').hidden = this.el('[data-recheck]').hidden = true;
    this.el('[data-already]').hidden = true;
    this.el('[data-ssid]').textContent = ssid;
    this.wifiFields?.submitting();
    this.input('password').value = '';
    this.input('password').type = 'password';
    this.input('reveal').checked = false;
    const fields = this.view.querySelectorAll<HTMLInputElement>('form input, form select, form button');
    fields.forEach(field => field.disabled = true);
    this.status('Waiting for Go2 to join Wi-Fi. This can take up to a minute…');
    const { signal } = this.life;
    try {
      await this.bluetooth.joinDogWifi({ address: this.address, dogProfileId: this.dog.id, sn: this.sn,
        ssid, password, country: this.el<HTMLSelectElement>('[name=country]').value }, signal);
      if (signal.aborted) return;
      this.el('[data-save-error]').hidden = (await this.wifiFields?.confirmed(ssid, password)) !== false;
      this.el('[data-ssid]').textContent = ssid;
      if (!signal.aborted) this.waitForWifi(true);
    } catch (err) {
      if (signal.aborted) return;
      fields.forEach(field => field.disabled = false);
      this.el('[data-recheck]').hidden = this.el('[data-check-lan]').hidden = false;
      this.status(err instanceof Error ? err.message : 'Go2 did not confirm the change.', true);
    }
  }

  private waitForWifi(confirmed?: boolean): void {
    if (!this.sn || this.waiting) return;
    this.waiting = true;
    this.wifiFields?.destroy();
    this.wifiFields = undefined;
    this.input('password').value = '';
    if (confirmed === undefined) this.el('[data-ssid]').textContent = 'the same Wi-Fi as your dog';
    this.release();
    this.step(3);
    this.el('[data-result]').append(this.el('[role=status]'));
    this.el('[data-ready]').textContent = confirmed === undefined
      ? `Looking for ${this.dog.name} without changing Wi-Fi settings.`
      : confirmed ? 'Go2 accepted the Wi-Fi settings. Checking the connection…' : 'Checking whether Go2 joined Wi-Fi.';
    void this.discover(false);
  }

  private setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.search?.abort();
      this.search = undefined;
    } else if (this.waiting && !this.search) {
      void this.discover(false);
    }
  }

  private async discover(manual: boolean): Promise<void> {
    if (!this.active || document.hidden || !this.waiting || this.life.signal.aborted) return;
    this.search?.abort();
    const task = this.search = new AbortController();
    const retry = this.el<HTMLButtonElement>('[data-retry]');
    retry.disabled = manual;
    this.el('[data-settings]').hidden = true;
    this.status('Checking Wi-Fi…');
    try {
      const robot = native ? await findDogOnWifi(this.sn, task.signal, message => {
        if (!task.signal.aborted) this.status(message);
      }, { manual, findService: (phoneIp, signal) => findDogService(this.dog.id, phoneIp, signal) })
        : { ip: await findSavedDogIp(this.dog.id, task.signal), sn: this.sn };
      if (!robot.ip) throw new Error('Dog not found yet. Keep this computer on the chosen Wi-Fi and press Find and connect now.');
      if (task.signal.aborted || document.hidden || !this.active) return;
      this.exit('STA-L', robot);
    } catch (err) {
      if (task.signal.aborted) return;
      this.status(err instanceof Error ? err.message : 'Could not find Go2. Try again.', true);
      this.el('[data-ready]').textContent = `You can retry finding ${this.dog.name} without sending the Wi-Fi settings again.`;
      this.el('[data-settings]').hidden = !native;
      retry.disabled = false;
      this.search = undefined;
    }
  }

  private async release(): Promise<void> {
    const address = this.address;
    this.address = '';
    if (address) await this.bluetooth.releaseDog(address).catch(() => {});
  }

  destroy(): void {
    this.life.abort();
    this.wifiFields?.destroy();
    this.search?.abort();
    this.release();
    this.input('password').value = '';
    this.view.remove();
  }
}

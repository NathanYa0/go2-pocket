import type { ConnectionMode, ConnectionConfig } from '../types';
import { MODE_LABELS, DEFAULT_AP_IP, DEFAULT_CONNECTION_MODE } from '../connection/modes';
import { checkGo2Address, homeNetworkIp, scanForRobots, type ScanResult } from '../connection/network-scan';
import { Capacitor } from '@capacitor/core';
import { cloudApi, type RobotDevice } from '../api/unitree-cloud';
import { phoneName, wifiSettings } from '../mobile/native-device';
import { desktopAddressHint, desktopDogGreeting, dogAddress, dogProfiles, findSavedDogIp, preferredDog } from '../mobile/dog-profiles';
import { fullRobotSerial, validRobotIp } from '../connection/auto-discovery';

export type ConnectHandler = (config: ConnectionConfig) => void;

/**
 * Connection panel — AP / Local / Remote chooser.
 * Login lives in the Account Manager; this panel only consumes the cached
 * cloudApi session. Remote mode is disabled when logged out (the option
 * label hints to log in via the Account Manager).
 */
export class ConnectionPanel {
  private container: HTMLElement;
  private modeSelect!: HTMLSelectElement;
  private dogSelect!: HTMLSelectElement;
  private ipInput!: HTMLInputElement;
  private connectBtn!: HTMLButtonElement;
  private scanBtn!: HTMLButtonElement;
  private discoveredSn = '';
  private statusEl!: HTMLElement;
  private robotPickerGroup!: HTMLElement;
  private robotSelect!: HTMLSelectElement;
  private remoteHintEl!: HTMLElement;
  private networkHelp!: HTMLElement;
  private setupApBtn!: HTMLButtonElement;
  private setupWifiBtn!: HTMLButtonElement;
  private localIp = '';
  private readonly desktop = !Capacitor.isNativePlatform();
  private previousMode: ConnectionMode = DEFAULT_CONNECTION_MODE;
  private scanGeneration = 0;
  private scanController?: AbortController;
  private destroyed = false;
  private selectedSn = '';
  private devices: RobotDevice[] = [];
  private onConnect: ConnectHandler;
  private onBack: () => void;
  private onAccountManager: () => void;
  private authUnsub: () => void;

  constructor(
    parent: HTMLElement,
    onConnect: ConnectHandler,
    onBack: () => void,
    onAccountManager: () => void,
    onSetupHotspot: () => void = () => {},
    initialMode: ConnectionMode = DEFAULT_CONNECTION_MODE,
  ) {
    this.container = document.createElement('div');
    this.container.className = 'connection-panel';
    this.onConnect = onConnect;
    this.onBack = onBack;
    this.onAccountManager = onAccountManager;
    this.build(onSetupHotspot, initialMode);
    parent.appendChild(this.container);

    // Re-render on login/logout so the Remote option flips between disabled
    // and "show robot picker".
    this.authUnsub = cloudApi.onAuthChange(() => {
      this.refreshDevicesForRemote();
      this.updateVisibility();
    });
  }

  destroy(): void {
    this.scanController?.abort();
    this.destroyed = true;
    this.scanGeneration++;
    this.authUnsub();
    this.container.remove();
  }

  private build(onSetupHotspot: () => void, initialMode: ConnectionMode): void {
    this.container.innerHTML = `
      <div class="conn-back-row">
        <button id="conn-back-btn" class="conn-back-link" type="button">
          <svg class="conn-back-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"></polyline>
          </svg>
          <span>Main page</span>
        </button>
      </div>
      <h2 class="conn-title">Connect to Go2</h2>
      <div class="form-group" id="dog-group" hidden>
        <label for="dog-select">Dog</label>
        <select id="dog-select" aria-describedby="dog-hint"></select>
        <div id="dog-hint" class="conn-remote-hint">Uses this dog’s saved key.</div>
      </div>
      <div class="form-group">
        <label for="mode-select">Connection Mode</label>
        <select id="mode-select"></select>
        <div id="remote-hint" class="conn-remote-hint" style="display:none;"></div>
      </div>
      <div id="network-help" class="pocket-network-help"></div>
      <div class="form-group" id="ip-group">
        <label for="ip-input">Robot IP Address</label>
        <div class="ip-row">
          <input type="text" id="ip-input" placeholder="Auto-detect IP" inputmode="decimal" />
          <button id="scan-btn" class="btn-scan" title="Find Go2 on your network">Find Go2</button>
        </div>
        <div id="scan-results" class="scan-results" style="display:none;"></div>
      </div>
      <div class="form-group" id="robot-picker-group" style="display:none">
        <label>Choose Robot</label>
        <select id="robot-select"><option value="">-- Select robot --</option></select>
      </div>
      <button id="setup-wifi-btn" class="btn-connect pocket-setup-ap" type="button" hidden>Connect &amp; set up home Wi-Fi</button>
      <button id="connect-btn" class="btn-connect">Connect</button>
      <button id="setup-ap-btn" class="btn-scan pocket-setup-ap" type="button" hidden>Set up Go2 hotspot</button>
      <div id="connection-status" class="status" role="status"></div>
    `;

    this.modeSelect = this.container.querySelector('#mode-select')!;
    this.dogSelect = this.container.querySelector('#dog-select')!;
    this.ipInput = this.container.querySelector('#ip-input')!;
    this.connectBtn = this.container.querySelector('#connect-btn')!;
    this.scanBtn = this.container.querySelector('#scan-btn')!;
    this.statusEl = this.container.querySelector('#connection-status')!;
    this.robotPickerGroup = this.container.querySelector('#robot-picker-group')!;
    this.robotSelect = this.container.querySelector('#robot-select')!;
    this.remoteHintEl = this.container.querySelector('#remote-hint')!;
    this.networkHelp = this.container.querySelector('#network-help')!;
    this.setupApBtn = this.container.querySelector('#setup-ap-btn')!;
    this.setupWifiBtn = this.container.querySelector('#setup-wifi-btn')!;
    this.setupWifiBtn.addEventListener('click', () => this.handleConnect(true));
    this.setupApBtn.addEventListener('click', onSetupHotspot);
    const backBtn = this.container.querySelector('#conn-back-btn') as HTMLButtonElement;
    backBtn.addEventListener('click', () => this.onBack());

    for (const [mode, label] of Object.entries(MODE_LABELS)) {
      const option = document.createElement('option');
      option.value = mode;
      option.textContent = label;
      this.modeSelect.appendChild(option);
    }

    if (cloudApi.connectFamily.toLowerCase() === 'go2' && dogProfiles.length) {
      for (const dog of dogProfiles) this.dogSelect.add(new Option(dog.name, dog.id));
      this.dogSelect.add(new Option('Account or manual key', ''));
      const lastDog = preferredDog();
      if (lastDog === null) {
        const placeholder = new Option('Choose a dog', 'choose', true, true);
        placeholder.disabled = true;
        this.dogSelect.add(placeholder, 0);
      } else {
        this.dogSelect.value = lastDog;
      }
      this.dogSelect.addEventListener('change', () => {
        this.resetScan();
        this.restoreAddress();
        this.updateVisibility();
      });
    }
    this.restoreAddress();
    this.ipInput.addEventListener('input', () => {
      // A pending scan belongs to the old value. Never let it overwrite a new address.
      this.resetScan();
      this.discoveredSn = '';
    });

    this.modeSelect.addEventListener('change', () => this.updateVisibility());
    this.connectBtn.addEventListener('click', () => this.handleConnect());

    this.ipInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); this.handleConnect(); }
    });
    this.scanBtn.addEventListener('click', () => this.handleScan());
    this.robotSelect.addEventListener('change', () => {
      this.selectedSn = this.robotSelect.value;
    });

    this.modeSelect.value = initialMode;
    this.refreshDevicesForRemote();
    this.updateVisibility();
  }

  private restoreAddress(): void {
    const hint = this.desktop && cloudApi.connectFamily === 'Go2' ? desktopAddressHint() : '';
    if (this.dogSelect.value) {
      const { ip, sn } = dogAddress(this.dogSelect.value);
      this.ipInput.value = this.localIp = ip || hint;
      this.discoveredSn = sn;
      return;
    }
    this.ipInput.value = this.localIp = this.discoveredSn = '';
    try {
      this.ipInput.value = localStorage.getItem('unitree_last_ip_go2') || '';
      if (this.ipInput.value === DEFAULT_AP_IP) this.ipInput.value = '';
      this.localIp = this.ipInput.value;
      this.discoveredSn = localStorage.getItem('unitree_last_sn_go2') || '';
      const addresses = JSON.parse(localStorage.getItem('unitree_robot_addresses_v1') || '{}');
      if (typeof addresses?.[this.discoveredSn] === 'string') {
        this.ipInput.value = addresses[this.discoveredSn];
        this.localIp = this.ipInput.value;
      }
    } catch { /* ignore */ }
    // Optional local dev hint for Wi-Fi networks that suppress discovery.
    // Never include a development address in a production or native build.
    if (!this.localIp) this.localIp = this.ipInput.value = hint;
  }

  private resetScan(): void {
    this.scanController?.abort();
    this.scanGeneration++;
    this.scanBtn.disabled = false;
    this.scanBtn.textContent = 'Find Go2';
    this.renderScanResults([]);
    this.setStatus('');
  }

  private updateVisibility(): void {
    // A session can end with Remote still selected. Keep an explicit local
    // choice if one was active, otherwise return to the default.
    if (this.modeSelect.value === 'STA-T' && !cloudApi.isLoggedIn) {
      this.modeSelect.value = this.previousMode === 'STA-T' ? DEFAULT_CONNECTION_MODE : this.previousMode;
    }
    const mode = this.modeSelect.value as ConnectionMode;
    const isRemote = mode === 'STA-T';
    const ipGroup = this.container.querySelector('#ip-group') as HTMLElement;
    if (this.previousMode === 'STA-L') this.localIp = this.ipInput.value;
    if (this.previousMode !== mode) this.resetScan();
    this.container.querySelector<HTMLElement>('#dog-group')!.hidden = isRemote || !this.dogSelect.options.length;
    this.container.querySelector<HTMLElement>('#dog-hint')!.hidden = !this.dogSelect.value || this.dogSelect.value === 'choose';
    this.networkHelp.hidden = isRemote;
    this.setupApBtn.hidden = mode !== 'AP';
    this.setupWifiBtn.hidden = this.desktop || mode !== 'AP' || !this.dogSelect.value || this.dogSelect.value === 'choose';
    this.connectBtn.className = this.setupWifiBtn.hidden ? 'btn-connect' : 'btn-scan pocket-setup-ap';
    if (!this.connectBtn.disabled) this.connectBtn.textContent = this.setupWifiBtn.hidden ? 'Connect' : 'Connect for driving only';
    this.scanBtn.hidden = mode === 'AP';
    let hotspotName = 'the Go2 hotspot';
    try { hotspotName = localStorage.getItem('go2_hotspot_ssid') || hotspotName; } catch { /* ignore */ }
    this.networkHelp.textContent = mode === 'AP'
      ? this.setupWifiBtn.hidden
        ? `Join ${hotspotName} in ${this.desktop ? 'your computer’s Wi-Fi settings' : wifiSettings}, then tap Connect.\nCan’t see the hotspot? Set it up below.`
        : `Keep Bluetooth on for setup. You can stay on home Wi-Fi or join your dog’s hotspot in ${wifiSettings}. Driving directly requires the hotspot.`
      : this.desktop && cloudApi.connectFamily === 'Go2'
        ? 'Join the same Wi-Fi as Go2. Enter the Go2 Wi-Fi address from your iPhone or leave it blank to search.'
        : `Connect your ${phoneName} and Go2 to the same home Wi-Fi. If Find Go2 finds nothing, enter the robot IP address directly.`;

    // Keep the login hint visible even when Remote is disabled.
    const remoteOpt = Array.from(this.modeSelect.options).find(o => o.value === 'STA-T');
    if (remoteOpt) {
      if (cloudApi.isLoggedIn) {
        remoteOpt.textContent = MODE_LABELS['STA-T'];
        remoteOpt.disabled = false;
      } else {
        remoteOpt.textContent = `${MODE_LABELS['STA-T']} (log in via Account Manager)`;
        remoteOpt.disabled = true;
      }
    }

    ipGroup.style.display = isRemote || mode === 'AP' ? 'none' : '';
    this.robotPickerGroup.style.display = (isRemote || !this.dogSelect.value) && cloudApi.isLoggedIn && this.devices.length > 1 ? '' : 'none';

    // Inline hint under the mode selector covers the remaining cases:
    // logged-in single-robot ("ready"), logged-in zero-robots ("bind one"),
    // logged-out ("login required").
    if (isRemote) {
      if (!cloudApi.isLoggedIn) {
        this.remoteHintEl.textContent = 'Login required — open Account Manager';
        this.remoteHintEl.style.display = '';
      } else if (this.devices.length === 0) {
        this.remoteHintEl.innerHTML = 'No robots bound to this account. <a href="#" id="open-acct-link">Open Account Manager</a> to bind one.';
        this.remoteHintEl.style.display = '';
        const link = this.remoteHintEl.querySelector('#open-acct-link') as HTMLAnchorElement | null;
        link?.addEventListener('click', (e) => { e.preventDefault(); this.onAccountManager(); });
      } else if (this.devices.length === 1) {
        const d = this.devices[0];
        this.remoteHintEl.textContent = `Robot: ${d.alias || d.sn}`;
        this.remoteHintEl.style.display = '';
        this.selectedSn = d.sn;
      } else {
        this.remoteHintEl.style.display = 'none';
      }
    } else {
      this.remoteHintEl.style.display = 'none';
    }

    if (mode === 'AP') {
      this.ipInput.value = DEFAULT_AP_IP;
      this.ipInput.readOnly = true;
    } else {
      this.ipInput.readOnly = false;
      if (this.previousMode === 'AP') this.ipInput.value = this.localIp;
    }
    this.previousMode = mode;
  }

  /** Fetch the device list when logged in and rebuild the picker.
   *  Called on construct and on login state changes. */
  private refreshDevicesForRemote(): void {
    if (!cloudApi.isLoggedIn) {
      this.devices = [];
      this.populateRobotSelect();
      return;
    }
    void cloudApi.listDevices().then((devices) => {
      if (this.destroyed) return;
      this.devices = devices;
      this.populateRobotSelect();
      this.updateVisibility();
    }).catch(() => { /* leave devices as-is on error */ });
  }

  private populateRobotSelect(): void {
    this.robotSelect.innerHTML = '<option value="">-- Select robot --</option>';
    for (const d of this.devices) {
      const opt = document.createElement('option');
      opt.value = d.sn;
      opt.textContent = `${d.alias || d.sn} — ${d.series} [${d.sn}]`;
      this.robotSelect.appendChild(opt);
    }
    if (this.devices.length === 1) {
      this.robotSelect.value = this.devices[0].sn;
      this.selectedSn = this.devices[0].sn;
      // Keep the identity next to the already-cached key when AP has no internet.
      if (!this.dogSelect.value) this.setSnInputAndPersist(this.selectedSn);
    } else if (this.devices.some(d => d.sn === this.discoveredSn)) {
      this.robotSelect.value = this.discoveredSn;
      this.selectedSn = this.discoveredSn;
    }
  }

  private handleConnect(setupHomeWifi = false): void {
    if (this.connectBtn.disabled || this.scanBtn.disabled) return;
    const mode = this.modeSelect.value as ConnectionMode;

    if (mode === 'STA-T') {
      if (!cloudApi.isLoggedIn) {
        this.setStatus('Login required — open Account Manager', 'error');
        return;
      }
      const sn = this.selectedSn || this.robotSelect.value || (this.devices.length === 1 ? this.devices[0].sn : '');
      if (!sn) {
        this.setStatus('Please select a robot', 'error');
        return;
      }
      this.onConnect({
        mode,
        ip: '',
        token: cloudApi.accessToken,
        serialNumber: sn,
        email: '',
        password: '',
      });
    } else {
      if (this.dogSelect.value === 'choose') {
        this.setStatus('Choose a dog or select “Account or manual key”.', 'error');
        this.dogSelect.focus();
        return;
      }
      const ip = this.ipInput.value.trim();
      // Keep the home IP when connecting to the fixed hotspot address.
      // Remember an address only after authenticated validation in App.
      // The discovered or cloud-bound serial selects Go2's cached device key.
      const typedSn = this.discoveredSn;
      const familyDevs = this.devices.filter((d) => d.series.toUpperCase() === cloudApi.connectFamily.toUpperCase());
      const dogProfileId = this.dogSelect.value;
      const sn = dogProfileId ? typedSn : this.robotSelect.value || typedSn || (familyDevs.length === 1 ? familyDevs[0].sn : '');
      if (!dogProfileId) this.setSnInputAndPersist(sn);
      this.onConnect({
        mode,
        ip,
        dogProfileId: dogProfileId || undefined,
        ...(setupHomeWifi && !this.desktop && mode === 'AP' && dogProfileId ? { setupHomeWifi: true } : {}),
        token: '',
        serialNumber: sn,
        email: '',
        password: '',
      });
    }
  }

  /** Discover Go2 and retain its identity for authenticated local connections. */
  private async handleScan(): Promise<void> {
    if (this.modeSelect.value === 'AP') return;
    if (this.dogSelect.value === 'choose') {
      this.setStatus('Choose a dog first, then tap Find Go2.', 'info');
      this.dogSelect.focus();
      return;
    }
    const generation = ++this.scanGeneration;
    this.scanController?.abort();
    const controller = this.scanController = new AbortController();
    this.scanBtn.disabled = true;
    this.scanBtn.textContent = '...';
    this.setStatus('Scanning network...', 'info');
    this.renderScanResults([]);  // clear stale list

    // Include known identities in addition to a network-wide discovery.
    const targetSns = new Set<string>();
    if (!this.dogSelect.value) {
      for (const d of this.devices) if (d.sn) targetSns.add(d.sn);
    }
    const typedSn = this.dogSelect.value ? dogAddress(this.dogSelect.value).sn : this.discoveredSn;
    if (fullRobotSerial(typedSn)) targetSns.add(typedSn);

    try {
      const ip = this.ipInput.value.trim();
      const dog = dogProfiles.find(d => d.id === this.dogSelect.value);
      if (this.desktop && cloudApi.connectFamily === 'Go2' && homeNetworkIp(ip)) {
        this.setStatus(`Checking ${dog?.name ?? 'Go2'} at ${ip}…`);
        const reachable = dog ? await desktopDogGreeting(dog.id, ip, controller.signal)
          : await checkGo2Address(ip, controller.signal);
        if (generation !== this.scanGeneration) return;
        if (reachable) {
          this.setStatus(dog ? `Verified ${dog.name} at ${ip}. Click Connect.`
            : `Go2 responded at ${ip}. Click Connect to continue.`, 'success');
          return;
        }
        this.setStatus(`No reply at ${ip}. Searching this network…`);
      }
      // Run scans in sequence; they share a single UDP reply port.
      const all: ScanResult[][] = [];
      for (const sn of [...targetSns, undefined]) {
        if (generation !== this.scanGeneration) return;
        all.push(await scanForRobots(cloudApi.connectFamily, undefined, sn, !!this.dogSelect.value));
      }
      const seen = new Map<string, ScanResult>();
      if (generation !== this.scanGeneration) return;
      for (const batch of all) {
        for (const r of batch) {
          if (!validRobotIp(r.ip) || !r.sn || seen.has(r.sn)) continue;
          if (this.dogSelect.value && (!fullRobotSerial(r.sn) || (typedSn && r.sn !== typedSn))) continue;
          seen.set(r.sn, r);
        }
      }
      const results = Array.from(seen.values());
      if (!results.length && dog) {
        this.setStatus(`Checking for ${dog.name} directly on this Wi-Fi…`);
        const ip = await findSavedDogIp(dog.id, controller.signal);
        if (generation !== this.scanGeneration) return;
        if (ip) {
          this.showResolvedRobot(ip, typedSn);
          this.setStatus(`Verified ${dog.name} at ${ip}. Tap Connect.`, 'success');
          return;
        }
      }
      if (results.length === 0) {
        this.setStatus(this.desktop && cloudApi.connectFamily === 'Go2'
          ? ip ? `No Go2 reply at ${ip} or on this network. Check the address and the Mac’s Local Network access.`
            : 'No discovery reply. Type the Go2 Wi-Fi address from the iPhone app, then click Find Go2.'
          : 'Search found no Go2. Check that both devices use the same Wi-Fi, or enter the robot IP address directly.', 'error');
        return;
      }
      // Single hit: populate IP + SN, no list needed.
      if (results.length === 1) {
        const only = results[0];
        this.ipInput.value = only.ip;
        this.setSnInputAndPersist(only.sn || '');
        if (only.ip !== DEFAULT_AP_IP) {
          this.modeSelect.value = 'STA-L';
          this.updateVisibility();
        }
        this.setStatus(`Found robot at ${only.ip} (SN: ${only.sn || 'unknown'})`, 'success');
        return;
      }
      // Multiple hits: show the list and let the user click one.
      this.modeSelect.value = 'STA-L';
      this.updateVisibility();
      this.setStatus(`Found ${results.length} robots — pick one`, 'success');
      this.renderScanResults(results);
    } catch (err) {
      if (generation === this.scanGeneration) this.setStatus('Scan failed: ' + (err instanceof Error ? err.message : 'unknown'), 'error');
    } finally {
      if (generation === this.scanGeneration) {
        this.scanBtn.disabled = false;
        this.scanBtn.textContent = 'Find Go2';
      }
    }
  }

  /** Render the scan-results dropdown. Empty array hides it. The list
   *  caps at ~4 rows tall and scrolls beyond — taller lists keep the
   *  rest of the connection panel from getting pushed off-screen. */
  private renderScanResults(results: ScanResult[]): void {
    const slot = this.container.querySelector('#scan-results') as HTMLElement;
    if (!slot) return;
    slot.innerHTML = '';
    if (results.length === 0) {
      slot.style.display = 'none';
      return;
    }
    slot.style.display = '';
    for (const r of results) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'scan-result-row';
      row.innerHTML = '<span class="scan-result-ip"></span><span class="scan-result-sn"></span>';
      row.children[0].textContent = r.ip;
      row.children[1].textContent = r.sn || 'unknown';
      row.addEventListener('click', () => {
        this.ipInput.value = r.ip;
        this.setSnInputAndPersist(r.sn || '');
        this.setStatus(`Selected ${r.ip} (SN: ${r.sn || 'unknown'})`, 'success');
        this.renderScanResults([]);
      });
      slot.appendChild(row);
    }
  }

  setStatus(text: string, type: 'info' | 'success' | 'error' = 'info'): void {
    this.statusEl.textContent = text;
    this.statusEl.className = `status status-${type}`;
  }

  /** Remember the Go2 selected from network discovery. */
  private setSnInputAndPersist(sn: string): void {
    this.discoveredSn = sn;
    if (!sn || this.dogSelect.value) return;
    try {
      localStorage.setItem(`unitree_last_sn_${cloudApi.connectFamily.toLowerCase()}`, sn);
    } catch { /* ignore */ }
  }

  showResolvedRobot(ip: string, sn: string): void {
    this.ipInput.value = ip;
    this.discoveredSn = sn;
  }

  selectDog(id: string): void {
    if (!dogProfiles.some(dog => dog.id === id)) return;
    this.dogSelect.value = id;
    this.dogSelect.dispatchEvent(new Event('change'));
  }

  setConnecting(connecting: boolean, checkingHotspot = false): void {
    this.connectBtn.disabled = connecting;
    this.scanBtn.disabled = connecting;
    this.modeSelect.disabled = connecting;
    this.ipInput.disabled = connecting;
    this.robotSelect.disabled = connecting;
    this.dogSelect.disabled = connecting;
    this.setupApBtn.disabled = connecting;
    this.setupWifiBtn.disabled = connecting;
    this.setupWifiBtn.textContent = connecting && checkingHotspot ? 'Checking hotspot…' : 'Connect & set up home Wi-Fi';
    this.connectBtn.textContent = connecting && !checkingHotspot ? 'Connecting...' : this.setupWifiBtn.hidden ? 'Connect' : 'Connect for driving only';
  }

  connectNow(): void { this.handleConnect(); }

  setConnected(connected: boolean): void {
    this.connectBtn.textContent = connected ? 'Disconnect' : 'Connect';
    this.connectBtn.disabled = false;
  }
}

# Connecting to the Robot

The UI talks to Go2 and G1 over the same WebRTC handshake the official Unitree mobile app uses. You pick the robot family on the landing page; the Connect screen then offers three transport modes.

<p align="center">
  <img src="../images/landing.png" width="80%" />
</p>

## Family Selection

The landing page has two slots:

- **Account** — which family the cloud client signs as (`AppName: Go2` vs `AppName: G1`). Used for `device/bind/list`, tutorials, firmware listings.
- **Connect** — which family the local/remote WebRTC connector targets.

Both are persisted independently in `localStorage` so you can, for example, log in with a Go2 account and connect to a G1 on LAN.

## Connect Screen

<p align="center">
  <img src="../images/connect_go2.png" width="48%" />
  <img src="../images/connect_g1.png" width="48%" />
</p>

The connection picker opens with **Access Point (direct)** selected.

- **Access Point (direct)** — join the robot’s own Wi-Fi hotspot. The app fills in `192.168.12.1`.
- **Local Network (STA-L)** — robot and client on the same LAN. Fill in the IP, or click **Find Go2** to discover it.
- **Remote** — through Unitree's TURN/relay infrastructure. Requires an Unitree cloud session (Account tab).

The IP/SN inputs are namespaced per family in `localStorage` (`unitree_last_ip_<family>`, `unitree_last_sn_<family>`), so switching Go2 ↔ G1 doesn't trample your last-known IP.

## Network Scan

On the Mac, run `npm run dev` and open the [iPhone preview](http://127.0.0.1:5186/?preview=1).
**Connect Go2** opens the same connection screen as the iPhone in live mode.
Choose your [saved dog](../README.md#get-the-go2-aes-128-key), select
**Local Network** and join the same home Wi-Fi as your dog. The Mac uses
the profiles in the project’s private `.env` on the loopback server.
The Bluetooth wizard for moving a saved dog onto home Wi-Fi requires the iPhone.

If the iPhone app already shows a **Go2 Wi-Fi address**, type it into
**Robot IP Address**. With a dog selected, **Find Go2** checks the robot’s
response against its saved key. With **Account or manual key**, it checks
whether Go2 responds. Only **Connect** starts a driving session.
To prefill the address for a desktop development session,
run `VITE_GO2_IP=192.168.1.42 npm run dev` with your own dog's address.
An address saved from an earlier connection takes priority.

Leave the field blank to search for robots. The Vite server sends Unitree
discovery requests over each eligible LAN adapter so a wired connection
can stay active alongside Wi-Fi. If no robot replies and a dog is selected,
the Mac checks for an authenticated Go2 greeting on its current private
Wi-Fi subnet, limited to the same /24 or smaller as on iPhone. If the
address has changed, clear the old address and click **Find Go2** again.
If the address also fails, check Local
Network access for the app running the dev server on your Mac.

- **Go2** — multicast group `231.1.1.1`, port `10131`. No SN filter, returns every Go2 on the network.
- **G1 < 1.5.1** — group `239.255.1.1`, port `10134`. Broadcast scan returns all G1s.
- **G1 ≥ 1.5.1** — same group/port, but the firmware now filters by SN. The scan does a broadcast first, then a per-SN sweep over devices bound to your cloud account plus any SN you typed manually. Results are deduped by SN.

> Go2 firmware ≥ 1.1.15 also requires the per-device AES-128 key to complete WebRTC SDP exchange — see the AES-128 Key (`data2=3`) section below.

If your account already has the device bound, the SN field auto-populates from the scan; otherwise paste the SN from the back of the robot.

## G1 ≥ 1.5.1 / Go2 ≥ 1.1.15 — AES-128 Key (`data2=3`)

Starting with G1 firmware **1.5.1** (back-ported to Go2 firmware **1.1.15**), the LAN signaling reply (`con_notify`) returns `data2=3`, meaning the embedded RSA public key is wrapped under a **per-device AES-128-GCM key**. Older firmware (G1 < 1.5.1, Go2 < 1.1.15) returns `data2=2` (static GCM key, handled transparently).

On iPhone, [provision named dogs](ios.md#choose-a-dog-by-name) to choose a saved
key on the Connect screen. For Local Network and Access Point connections, an
explicit dog selection uses only that dog's Keychain entry. The name is a
local label and is never sent as the robot's serial number.

Without a named profile, the UI uses the following per-device key flow:

1. **Cloud-primed cache** — when you log in to Account, `device/bind/list` is fetched and every `dev.key` is stored as `(sn → key)` in `localStorage` under `unitree_aes_keys_v1`. Subsequent connects pull from there silently. If `dev.key` is missing for a device, open Account → device tile → **Details** → "Refresh AES Key" and paste the 344-char extData blob from the BT page; the cloud derives the key and persists it on the binding.
2. **Manual prompt** — if no cached key matches, a modal asks for the 32-hex AES key for that SN. The entry is cached for next time.
3. **Retry** — wrong key flushes the cache and reprompts (up to 3 attempts) with a "previous key didn't decrypt" banner so you don't keep entering the same wrong value.

Connection logs (`[g1] AES-128 key from localStorage cache (SN ...)` / `[go2] AES-128 key (prompted) — cached for SN ...`) tell you which path was taken.

## Tutorials

The hub pulls the same tutorial videos the mobile app shows. The query is `tutorial/list?appName=<family>&type=<model>` — `appName` is the family literal (`Go2`/`G1`), not the HTTP `AppName` signing header (which uses `Go2`/`B2` on the cloud side).

## Browser Support

| Browser | Status |
|---------|--------|
| Chrome  | Tested, fully working |
| Firefox | Experimental — WebRTC data channel timing differs |
| Safari  | Not tested |

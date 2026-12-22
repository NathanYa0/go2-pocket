# Go2 Pocket

An independent iPhone and Android app for the Unitree Go2, built with
TypeScript, Three.js, WebRTC and Capacitor. The mobile apps connect directly to
the robot for Drive, actions and camera. The optional automatic room mapper
runs on a Mac and is controlled from the same app interface.

Based on [legion1581/unitree_ui](https://github.com/legion1581/unitree_ui).
This is a community project, not the official Unitree app or SDK.

## Features

- Phone-oriented English interface, landscape driving and foldable layouts.
- Dual joysticks, Stop, stand/lie-down and the robot's action menu.
- Camera video and 3D LiDAR with switchable main/PiP views and zoom gestures.
- Unitree account/device-key login, local Wi-Fi, direct AP and remote connections.
- Native Bluetooth provisioning and Wi-Fi discovery on both platforms.
- Robot audio playback/upload/recording, listen and push-to-talk interfaces.
- LiDAR/SLAM, mapping, navigation, patrol and docking interfaces, subject to
  robot firmware and available hardware.
- Local map storage, import/export and native file sharing.
- Integrated Mac automatic exploration with DimOS, live 3D maps, pause/stop and saved-map viewing.
- Dance 1 with a saved Trick or Treat recording, including audio-loop cleanup.

Robot firmware determines which functions actually work. No automatic charging
dock is included or assumed. API 1029 (New Year greeting) remains blocked after
an unsafe test; restoring the button is not evidence that an action is safe.

## Quick start

Use Node.js 22.18 or later and npm. Native builds additionally require the
platform tools described below.

```sh
git clone https://github.com/coderplay/go2-pocket.git
cd go2-pocket
npm ci
npm run check
npm run build
```

To try the iPhone layout on your Mac, start the local server and open
[Go2 Pocket](http://127.0.0.1:5186/?preview=1).

```sh
npm run dev
```

Choose **Open controls in demo mode** to explore without contacting a
robot. **Connect Go2** opens the live connection screen. Choose your dog
and **Local Network** for home Wi-Fi, or join its hotspot and leave
**Access Point (direct)** selected. On home Wi-Fi, **Find Go2** can
[verify the address](docs/connection.md#network-scan) before you click
**Connect** to start a session.

The optional `server/` helpers are for desktop/browser development. Native
iPhone and Android builds use their own networking and Bluetooth integrations.

## Get the Go2 AES-128 key

Each Go2 on firmware 1.1.15 or later has its own device key
(`aes_128_key`). Use the Unitree account that owns the robot.

1. Visit [Unitree](https://www.unitree.com/) and select **China** as the
   region for this setup. [Create an account or sign in](https://www.unitree.com/cn/login/).
2. Set **both an email address and a password** on that account. If you
   registered with a phone number or SMS code, add the email and set a
   password before continuing. The command below requires both.
3. Sign in to the [official Unitree Go app](https://www.unitree.com/cn/app/go2/)
   with the same account and region. Bind your Go2 if needed and check that
   it appears in your device list. Note its serial number (SN).

On a Mac with internet access, use the
[`unitree_webrtc_connect` key tool](https://github.com/legion1581/unitree_webrtc_connect#fetch-via-the-bundled-cli).
Install the prerequisites once, then replace `you@example.com` with your
Unitree email. Enter your password at the prompt to keep it out of shell history.

```sh
brew install uv portaudio
uvx --python 3.11 --from unitree_webrtc_connect unitree-fetch-aes-key \
  --region cn --device-type Go2 --email you@example.com
```

Find your dog’s **SN** in the output and copy the **32 hexadecimal digits**
in its AES-128 key column. To show only one dog, append
`--sn YOUR_GO2_SERIAL` to the command. If your dog is missing, check that
the account, region and device binding match the official app.

For the iPhone and Mac dog pickers, add the following entries to the project’s
private `.env`. Replace the example name and key placeholder. Use
`DOG2_NAME` and `DOG2_AES_KEY` for a second dog.

```dotenv
DOG1_NAME="Maple"
DOG1_AES_KEY=<paste the 32 hex digits here>
DOG1_DEVICE="Go2_12345"
```

On the Mac, `npm run dev` reads the profiles from `.env` when you open
live mode on `127.0.0.1`. The local server verifies the selected dog and
keeps its saved AES key out of the browser. For each iPhone, follow
[Choose a dog by name](docs/ios.md#choose-a-dog-by-name) to import the
profiles into Keychain. For Mac mapping, set
`UNITREE_AES_KEY` to the selected dog’s key and `IP_ADDRESS` to its IP
in the same `.env`. Keep the key and terminal output private. Never commit
`.env` or put your Unitree password in it.

For desktop Bluetooth fallback, run `scripts/open-go2.sh` from iTerm. It
starts the local Bluetooth service and opens the live dog selector on port
5188. Local Network **Connect** first tries the saved address and Wi-Fi
discovery. If the selected dog cannot be found, Bluetooth setup opens.
The `DOG1_DEVICE` Bluetooth name must match your dog; names alone do not
authenticate it. Setup verifies the saved dog before offering Wi-Fi changes.
Choose **Already on Wi-Fi? Find my dog** to retry without changing settings,
or enter the Wi-Fi details and submit **Switch Go2 to home Wi-Fi**. It then
finds the dog and connects. The current Bluetooth bridge does not expose the
dog's saved SSID/password for display; this flow does not claim to read them.
AP mode remains a direct connection after you join the dog's hotspot yourself.
If dependencies are missing, run `npm run ble:setup` once while online.
Keep iTerm open. No motion commands are sent by setup.

## Automatic room mapping on Mac

The mapping engine source now lives in `vendor/dimos`, with its app integration in
`integrations/dimos`. No separate repository checkout or viewer is required.

```sh
brew install uv portaudio libsndfile git-lfs
npm run mapping:setup
npm run dev
```

Open **Home → Maps**, then **Start new map → Explore** while supervising Go2.
**Stop & Save** finishes the session and adds the map to the app's library.
Keep the robot IP and AES key in your local `.env`. Mapping requires the Mac;
the standalone phone installation cannot launch the Python engine.
See [setup, operation and verification](integrations/dimos/README.md).

## iPhone

Requires macOS, Xcode and an Apple development-signing account.

```sh
npm run ios:sync
npm run ios:open
```

In Xcode, select your team under **Signing & Capabilities**, choose a unique
bundle identifier if needed, select your connected iPhone, then build/run.
See [iPhone build and installation](docs/ios.md), including development-signing
renewal. Signing identities and provisioning profiles are not in this repository.

## Android

Requires Java 21 and Android SDK 37.0 / Build Tools 36.0.0. Configure `JAVA_HOME`
and `ANDROID_HOME` for your own installations.

```sh
npm run android:build
adb install -r output/android/Go2Pocket-debug.apk
```

Alternatively, run `npm run android:open` and build in Android Studio.
See [Android setup, permissions and foldable behavior](docs/android.md).

## Connect to a robot

1. Select your saved dog or sign in to your Unitree account while online
   to load the [device key](#get-the-go2-aes-128-key). Use the matching
   account region (China for a mainland-China account).
2. For Local Network, put the phone and Go2 on the same Wi-Fi. For AP, manually
   join the robot's hotspot in the phone's Wi-Fi settings first.
3. Open Drive, choose the connection mode and connect. AP uses `192.168.12.1`.
4. Use the app's Bluetooth setup page when provisioning is needed. System
   Bluetooth pairing is not required.

Use an open, level test area and have a physical controller available for motion
tests. Preview and automated tests do not execute physical robot movements.

## Source layout

| Path | Contents |
| --- | --- |
| `src/mobile/` | Phone shell, native transports, Bluetooth and mobile styling |
| `src/ui/` | Shared controls, camera, LiDAR, audio, maps and robot features |
| `ios/` | Xcode project and native Swift discovery integration |
| `android/` | Gradle project, Java discovery/routing and Drive presentation |
| `public/` | App icons, robot models, media and other bundled assets |
| `scripts/` | Protocol, media and lifecycle checks; Android build helper |
| `server/` | Optional desktop/browser development helpers |
| `docs/` | Protocol notes, platform setup and known issues |

## Current validation status

- The iPhone build has been installed and launched on a physical iPhone.
- The Android build has connected to a Go2 AP on a Pixel Fold; camera, LiDAR
  and device telemetry were verified on the physical phone.
- The current Android source restores the top toolbar and consolidates native
  rotation/fullscreen sequencing. Seven JVM timing/lifecycle tests pass, but
  this latest change **still needs physical-device validation** for the Pixel
  top-edge touch issue. See [the investigation](docs/android-top-touch-investigation.md).
- Tests cover protocol cryptography, native BLE fixtures, framing, bundled
  audio and dance/audio lifecycle. CI runs the hardware-independent checks.

The repository contains source, not signed iPhone binaries or Android release
keys. Build products, SDK downloads, device logs and local deployment records
are excluded.

## License

The upstream MIT license and original copyright notice are preserved in
[LICENSE](LICENSE).

# iPhone build and installation

The iOS target uses the shared mobile UI, native CoreBluetooth and a Swift UDP
discovery plugin. Video and control data travel directly between phone and Go2.

## Build from a fresh checkout

Requirements: macOS, Xcode, Node.js 22.18+ and npm. Review and accept Apple's
development terms yourself, then sign into your Apple account in Xcode.

```sh
npm ci
npm run check
npm run ios:sync
npm run ios:open
```

Select the App target and your team under **Signing & Capabilities**. Use a
bundle identifier that your account can provision. The repository's default is
`com.mzhou.go2pocket`; it does not grant access to anyone else's signing team.

Connect the phone using a data cable, trust the computer, enable Developer Mode
if requested, and select the physical iPhone as the Xcode run destination.
Build and run. Handle keychain/password/verification prompts directly on your
devices, and trust the developer app in iPhone Settings if prompted.

For an optional local Debug signing override, create the ignored file
`ios/Signing.local.xcconfig`:

```xcconfig
DEVELOPMENT_TEAM = YOUR_TEAM_ID
```

Do not commit certificates, private keys or provisioning profiles.

### Optional current Wi-Fi name

Personal Team builds can detect a Wi-Fi connection but cannot read its name.
For a team with [Access Wi-Fi Information](https://developer.apple.com/help/account/reference/supported-capabilities-ios/),
enable the capability on the App ID and add these settings to the same
Debug override. Use a provisioning profile with that entitlement.

```xcconfig
GO2_WIFI_INFO_ENABLED = YES
CODE_SIGN_ENTITLEMENTS = App/WifiInfo.entitlements
```

These builds ask for precise location permission when the home Wi-Fi form
opens so [iOS can return the SSID](https://developer.apple.com/documentation/networkextension/nehotspotnetwork/fetchcurrent%28completionhandler%3A%29).
The app does not request coordinates. If access is unavailable, setup still
works using the last saved entry or manual input.

## Choose a dog by name

Add one group of variables per dog to the project’s ignored `.env`. Each
name must be distinct. Each key must contain 32 hexadecimal digits. The
optional `DEVICE` value is the full Bluetooth name advertised by that dog.
Use a different device for each dog.

```dotenv
DOG1_NAME="Maple"
DOG1_DEVICE="Go2_12345"
DOG1_AES_KEY=<first dog’s key>
DOG2_NAME="Pepper"
DOG2_DEVICE="Go2_56789"
DOG2_AES_KEY=<second dog’s key>
```

After installing and trusting the development build, unlock the paired iPhone
and run the following commands on the Mac. Use the bundle ID you signed with.
Finish any active robot session first, as the transfer relaunches the app.

```sh
xcrun devicectl list devices
npm run ios:dogs -- --device <iPhone-UDID> --bundle-id <signed-bundle-id>
```

Run this once per authorized phone and again after editing the profiles. Each
transfer replaces the entire list of named dogs on that phone. The command
copies only the profiles into a temporary file inside the app’s container. At
launch, the app removes that file, saves the profiles in the device’s Keychain
and confirms the import with a receipt containing only a request ID and the
number of profiles and device mappings.
The build and `ios:sync` never bundle the keys.

With a device mapping, the Bluetooth screen shows the saved name. Home
Wi-Fi setup picks the matching advertisement automatically. If the wrong
dog is nearby or multiple devices advertise the same identifier, the app
asks you to scan again. A name alone never authorizes Wi-Fi changes.

On a phone that already has the same profiles and keys, add
`--stage-devices` to the transfer command to queue just the names and device
IDs. The app applies them on its next launch if all stored names match.
This command confirms the file transfer only. Run the regular command with
the phone unlocked to refresh keys or verify the Keychain import.

Open **Connect Go2 → Dog** and choose a name. **Access Point (direct)** comes
first and is selected by default. For **Local Network**, leave the IP blank to discover Go2.
If several respond, use **Find Go2** to choose the correct IP and serial.
The app remembers each dog's address after validation. In direct mode, join
the dog's hotspot in Settings first. A mismatched key stops that connection.
Choose **Account or manual key** for the usual login, manual key prompt or
older firmware. **Remote** continues to use your Unitree account.

## Move a Go2 from its hotspot to home Wi-Fi

This flow uses a [saved dog](#choose-a-dog-by-name) and a Go2 with V3 Bluetooth
provisioning. Keep the robot stationary and close to the iPhone. Turn on
Bluetooth and allow Go2 Pocket to access Bluetooth and the local network.

1. Join Go2’s hotspot in **Settings → Wi-Fi**, or stay on home Wi-Fi if the
   hotspot is unavailable. In **Connect Go2**, select your dog and **Access
   Point (direct)**. Tap **Connect & set up home Wi-Fi**.
   If you are already driving over the hotspot, stop driving and open
   **Home → Wi-Fi setup**.
2. On the Go2 hotspot subnet, the app checks the saved key with the robot
   without opening a driving session. A mismatched key stops setup. If the
   hotspot does not respond or you are on another network, the app proceeds
   directly to Bluetooth. If you have no device mapping, choose the matching
   Bluetooth device when several appear. The app verifies the saved key over Bluetooth and reads
   the dog's full serial number before showing the Wi-Fi form.
3. For a dog already configured, tap **Already on Wi-Fi? Find my dog**.
   Otherwise check the [Wi-Fi details](#wi-fi-autofill) shown. Both Wi-Fi forms default
   to China (CN). Change **Advanced → Region** if needed. Tap **Switch Go2 to
   home Wi-Fi** once. This turns off the robot’s hotspot if active. The
   app clears the password field when you submit.
4. If the iPhone doesn’t rejoin that network automatically, select it in
   **Settings → Wi-Fi** and return to Go2 Pocket. The app searches by the
   verified serial number and connects over Local Network. After validation,
   **Home** displays the new IP and the app saves it for that dog.

### Wi-Fi autofill

The guided setup and **Bluetooth & Wi-Fi → Home Wi-Fi** both check the
iPhone’s Wi-Fi connection. If disconnected, join the intended network in
**Settings → Wi-Fi** and return. If iOS shares the current network name,
Go2 Pocket fills it in and looks for an exact match in the app’s Keychain.
When the name is unavailable or you’re on a recognized robot hotspot, check
the suggested **Last saved Wi-Fi** before sending. Editing the network name
clears the old password.

You can always type a name directly in **Wi-Fi name (SSID)**, including a
hidden network. Tap **Networks** to see the current network when available
and other names saved in Go2 Pocket on this iPhone.

[iOS does not provide a general Wi-Fi scan](https://developer.apple.com/documentation/technotes/tn3111-ios-wifi-api-overview).
To use the list shown by the iPhone, open **Settings → Wi-Fi**, wait for
the names to appear and take a screenshot. In Go2 Pocket, tap **Networks →
Choose Wi-Fi screenshot**. The app reads the selected image on-device.
Tap a name under **From screenshot** and check the spelling before sending.
These names reflect the picture and disappear when you leave the form.
The picker does not change the iPhone’s connection or send anything to Go2.

iOS does not give apps the system’s saved Wi-Fi password. The first time on
each iPhone, type the details, paste the password from
[Apple Passwords](https://support.apple.com/en-us/104961), or tap **Import QR**
and select an image of a personal Wi-Fi QR code.
The app reads the selected image on the phone. Treat that image like the
password itself. Importing fills the form without sending anything to Go2.

**Remember on this iPhone** starts checked. After Go2 confirms the change,
the app saves the name and password in this iPhone’s device-only Keychain.
Uncheck it to skip saving. **Forget** deletes this app’s saved entry for
that network. Creating a Go2 hotspot uses a separate password.

### Finding the dog after setup

Bluetooth confirmation alone does not tell the phone the robot’s IP. If
the Bluetooth reply is lost, **Check Wi-Fi without resending** tries the
local network without repeating the change. **Find and connect now** retries
discovery, including on a home network that also uses 192.168.12.x.

The iPhone sends both serial-specific and general Go2 discovery requests on
Wi-Fi. If no matching UDP reply arrives, it checks for the selected dog’s
normal connection service on the current private home network. The fallback
is limited to the phone’s /24 or its actual subnet if smaller. It validates
the robot’s greeting with the selected key on the phone. It sends neither
the saved key nor Wi-Fi credentials. The app excludes 192.168.12.1, the
hotspot address, from home discovery. After closing setup, select the dog
and use **Local Network → Find Go2** to retry without Bluetooth.

If automatic discovery fails, use your router’s connected devices list to
check whether Go2 received an address. Use **Enter IP manually** with the
robot’s address. The iPhone IP in the status message belongs to the phone.
Guest networks or client isolation can prevent communication even if both
devices have joined the network.

If discovery never finds the dog, check **Settings → Privacy & Security →
Local Network → Go2 Pocket** on the iPhone. If the switch is missing, allow
access when iOS asks. **Connect for driving only** still needs the iPhone
to join the Go2 hotspot even if iOS labels it as having no internet.

## Renew an expired development installation

A free Personal Team development profile expires after seven days. To renew,
sign into Xcode, connect the same iPhone and build/run again with automatic
signing. Install over the existing app using the same bundle identifier and
team to retain its data; do not uninstall it first.

For an existing build's signing renewal, rebuilding the Xcode project is enough.
Run `npm run ios:sync` first only when you intend to install updated web assets.
If iOS asks to verify the developer again, open **Settings → General → VPN &
Device Management** and follow its Trust/Verify instructions with internet
access available.

## Connectivity permissions

- Allow local network access to discover/connect to Go2.
- Allow Bluetooth when using in-app provisioning or BLE remote support.
- Microphone permission is used for recording and push-to-talk.
- For AP mode, manually join Go2's hotspot in Settings → Wi-Fi before connecting.
- Sign in and cache the device key before joining an AP without internet.

The native app does not require a desktop BLE server or proxy to remain running.

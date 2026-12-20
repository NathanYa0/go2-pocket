# Notebook control through Pocket

For **Download for Go2 Pocket → Open Program**, see [Program files](../program-files.md).
That workflow runs downloaded programs without Jupyter and does not need the
Notebook bridge below.

Students keep the same Python reaction in simulation and on the real dog:

```python
def greet():
    dog.sit()  # Stand is confirmed first, then Sit is requested.

reaction = dog.on_person_seen(greet)
# Later:
dog.stop_code()
```

This is a local laptop feature. The existing Pocket WebRTC connection owns
the robot. No Python is uploaded to the robot or executed by Pocket.

1. In Pocket's repository run `npm run dev:notebook`.
2. Open the printed **127.0.0.1** URL, connect Go2 normally, and open **Notebook**.
3. With a mentor beside the robot, press **Enable notebook control**. Keep
   this page visible. Wait for the person detector if using camera events.
4. In the local MuJoCo-Go2 notebook kernel, set `GO2_ALLOW_REAL=1` and
   `GO2_POCKET_BRIDGE_FILE` to the absolute path of this repository's
   `output/notebook-bridge.json`. Then create `Go2(sim=False)`.
5. Run the same reaction cell used in simulation. To stop, use the panel's
   red **STOP PROGRAM**, press **Space / Escape** with Pocket focused, or use
   `dog.stop_code()`. The example script also handles **Control+C** in Terminal.
   Stop cancels active walking and revokes the script session, so a loop cannot
   send another movement command. It does not forcibly terminate Python itself.
   Resume controls and explicitly
   enable a new session before connecting a new `Go2(sim=False)`.

The JSON file is a local credential, created with owner-only permissions and
deleted on normal shutdown. Do not commit, share or paste its contents. The
broker rejects other origins and non-loopback hosts and allows one notebook
owner. The regular app and production iOS build have no notebook bridge.
Never set `GO2_ALLOW_REAL=1` on the shared classroom server.

## What transfers

`stand`, `sit`, `shake`, `laydown`, `stop`, `wait_for_words`, and any-person visibility/events.
See [Timed voice commands](TIMED-VOICE.md) for recording and the Test.ipynb example.
`dog.capabilities()` reports the supported commands. Sit, shake and laydown
use normal StandUp (1004), fresh stationary standing telemetry, then a 0.1 s
pause before the action. The response means the action request was sent; it
does not confirm that the physical action finished. Stop uses Pocket's
existing StopMove latch and pauses audio; it never forces StandUp.

Person events have **no name, distance, location or count**. One second of
continuous detection fires a no-argument function once per registration.
There is no queue of people. Run `on_person_seen` again for another greeting.
Simulation uses a simple forward cone: a person within 2.5 metres and
45 degrees either side of the dog’s heading. It needs no camera processing
or LiDAR, and walls do not block it. Change `SIM_PERSON_TRIGGER_DISTANCE`
and `SIM_PERSON_TRIGGER_FOV_DEGREES` in `go2/reactions.py` to adjust the
distance and full cone width. The real dog uses Pocket’s camera detector; the
callback code is unchanged, but it does not measure a real person’s distance.

Unbounded walking (`move` / `forward`), reset/teleportation, odometry, LiDAR, image export and raw audio/playback
transfer are explicitly unsupported in this hardware bridge. Maps and
positions do not transfer. These require further integration and physical
validation before being enabled for students. The existing Pocket controls
remain available outside notebook mode.

## Cancellation and extension

Backflip is optional: check **Allow backflips for this session** before enabling
Notebook control, then reconnect Python. It appears in `dog.capabilities()`
only for that session. `dog.backflip()` establishes stationary standing, then
sends the existing Pocket Back Flip request (2043, `{"data":true}`). Confirm
support on the connected dog's model/firmware first, with clear space and a
mentor holding the remote. This integration has not been physically tested.
The reply confirms a request was sent, not a completed flip. Stop cancels
pending requests but cannot guarantee aborting an airborne flip. New sessions
default to backflips disabled. Test.ipynb uses Shake by default.

The broker in `scripts/notebook-broker.mjs` permits only named actions. A
notebook heartbeat expires after 2 s; browser heartbeat after 1.5 s. Pending
commands time out after 10 s. Stop, close, backgrounding, or connection loss
revokes the session and cancels delayed standing actions. The browser issues
Stop when it observes revocation. If the browser/robot link itself has died,
software cannot guarantee delivery: keep the physical remote available.

To add an action, implement and test both backends, extend the broker
allowlist and capabilities, and map the name in `App.showNotebook`. Keep the
standing runner, cancellation, ownership and timeout checks. Never accept
arbitrary sport IDs or raw Python. Match the notebook API, not the simulator's
internal coordinates or entity labels. Use fake hardware first, then a
separate supervised hardware validation; no physical validation was performed
as part of this implementation.

Checks: `npm run check:notebook`, `npm run check:voice`,
`npm run check:stop`, `npm run check:person`, and `npm run build`.

## Migration Test

Open `Migration Test.ipynb` and run it cell by cell. It stands, walks forward
for one second, backward for one second, and records for three seconds. If
the words contain `laydown` (spaces ignored), it lies down.

`walk_forward(seconds=1)` and `walk_backward(seconds=1)` work in both backends.
They accept 0.1–3 seconds and stop automatically without revoking the notebook
session. Simulation uses 0.2 m/s; hardware uses a fixed small joystick input
(±1.0, full joystick input), after stationary standing and Free Walk. This is joystick input, not
metres per second; physical distance can differ. The earlier ±0.12 input was
reported to produce little/no movement. Validate the increased input with a
supervised one-second run before using longer durations.
Completion sends zero controller input and StopMove; Stop/disconnect cancels
the loop. A broken link can prevent stop delivery. Hardware remains untested.

For transfer, run `npm run dev:notebook` in Pocket on the laptop, connect Go2,
enable Notebook control, and change the notebook's `REAL_DOG` switch to True.
The notebook includes the bridge-file setup and step-by-step instructions.
The same action cells run through the bridge; no Python is uploaded to Go2.

#!/bin/zsh
# Double-click this file on this Mac. Wi-Fi connects to Go2; internet is not used.
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
python3 - "$0" "$@" <<'PY'
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
if '--test' not in sys.argv[2:]:
    # The shell supplies Python source through stdin. Read interactive menu
    # answers from the terminal instead of that already-consumed heredoc.
    sys.stdin = open('/dev/tty', 'r')
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, ProxyHandler

# YOUR PROGRAM — change the seconds here (0.1 to 3 per walk).
# Every walk automatically stops before the next line starts.
PROGRAM = [
    ("walk_forward", 1),
    ("stop", 0),
    ("walk_backward", 1),
    ("stop", 0),
]


def validate(program):
    if not 1 <= len(program) <= 20:
        raise ValueError("Use 1–20 steps.")
    total = 0
    for action, seconds in program:
        if action not in ("walk_forward", "walk_backward", "stop"):
            raise ValueError("Use walk_forward, walk_backward, or stop.")
        if action == "stop":
            if seconds != 0: raise ValueError("Stop needs a duration of 0.")
        elif type(seconds) not in (int, float) or not .1 <= seconds <= 3:
            raise ValueError("Walking must last 0.1–3 seconds.")
        total += seconds
    if total > 15: raise ValueError("Keep total walking time at 15 seconds or less.")


def execute(program, command, check):
    validate(program)
    for i, (action, seconds) in enumerate(program, 1):
        check()
        print(f"Step {i}/{len(program)}: {action.replace('_', ' ')}" +
              (f" — {seconds:g} seconds" if seconds else ""), flush=True)
        if action == "stop":
            # The timed walk has already sent zero input + StopMove. An
            # intermediate stop must not revoke the bridge session.
            continue
        command(action, seconds)


def preview():
    print("TEST ONLY: no connection to the dog and no movement commands.\n")
    execute(PROGRAM, lambda action, seconds: time.sleep(seconds), lambda: None)
    print("Preview finished.")


opener = build_opener(ProxyHandler({}))  # All requests stay on this laptop.


def read_config(repo):
    config = json.loads((repo / "output/notebook-bridge.json").read_text())
    u = urlsplit(config['url'])
    if (u.scheme != 'http' or u.hostname != '127.0.0.1' or u.username or
            u.password or u.query or u.fragment or u.path != '/notebook-bridge'):
        raise RuntimeError("Invalid local Pocket bridge address.")
    return config


def ensure_pocket(repo):
    try:
        config = read_config(repo)
        with opener.open(config['url'].removesuffix('/notebook-bridge'), timeout=2) as r:
            if r.status == 200: return config
    except Exception:
        pass
    node = shutil.which('node')
    vite = repo / 'node_modules/vite/bin/vite.js'
    if not node or not vite.is_file():
        raise RuntimeError("Pocket is not installed on this Mac. Prepare it while online first; this script never downloads dependencies.")
    (repo/'output').mkdir(exist_ok=True)
    before = time.time()
    with (repo/'output/offline-program-server.log').open('ab') as log:
        process = subprocess.Popen([node, str(vite), '--host', '127.0.0.1',
            '--port', '5186', '--strictPort'], cwd=repo,
            env={**os.environ, 'GO2_NOTEBOOK_BRIDGE':'1'},
            stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Pocket did not start. Check output/offline-program-server.log; another app may be using port 5186.")
        try:
            path = repo/'output/notebook-bridge.json'
            if path.stat().st_mtime >= before:
                config = read_config(repo)
                with opener.open(config['url'].removesuffix('/notebook-bridge'), timeout=1) as r:
                    if r.status == 200: return config
        except Exception:
            pass
        time.sleep(.2)
    raise RuntimeError("Pocket took too long to start. No robot command was sent.")


class Connection:
    def __init__(self, config):
        self.config = config
        self.session = {}
        self.done = threading.Event()
        self.failure = None
        self.session = self.request('claim')
        self.thread = threading.Thread(target=self.heartbeat, daemon=True)
        self.thread.start()

    def request(self, path, **body):
        request = Request(self.config['url']+'/'+path,
            data=json.dumps({**self.session, **body}).encode(),
            headers={'Authorization':'Bearer '+self.config['token'], 'Content-Type':'application/json'})
        try:
            with opener.open(request, timeout=14 if path == 'command' else 2) as response:
                result = json.load(response)
        except HTTPError as error:
            try: message = json.loads(error.read()).get('error', 'Pocket rejected the command')
            except Exception: message = 'Pocket rejected the command'
            raise RuntimeError(message) from None
        if result.get('ok') is False: raise RuntimeError(result.get('error') or 'Command failed')
        return result

    def heartbeat(self):
        while not self.done.wait(.3):
            try: self.request('heartbeat')
            except Exception as error:
                self.failure = error
                self.done.set()

    def check(self):
        if self.done.is_set(): raise RuntimeError("Connection ended. Use the remote if the dog is still moving.")

    def command(self, action, seconds):
        self.check()
        if action not in self.session.get('capabilities', []):
            raise RuntimeError("Update Pocket before using timed walking.")
        self.request('command', action=action, seconds=seconds)
        self.check()

    def stop(self):
        try:
            self.request('command', action='stop')
            print("Stop requested. Notebook control has ended.")
        except Exception:
            print("Could not confirm Stop delivery. USE THE PHYSICAL REMOTE if needed.")
        finally:
            self.done.set()
            self.thread.join(timeout=3)


def main():
    validate(PROGRAM)
    if '--test' in sys.argv[2:]:
        preview(); return
    print("OFFLINE DOG PROGRAM\n1 — Test (no robot movement)\n2 — Run on the real dog")
    choice = input("Choose 1 or 2: ").strip()
    if choice == '1': preview(); return
    if choice != '2': print("Cancelled."); return
    here = Path(sys.argv[1]).resolve().parent
    candidates = [here.parent, here, Path.home()/'dev/git/go2-pocket']
    repo = next((p for p in candidates if (p/'scripts/notebook-broker.mjs').is_file()), None)
    if repo is None: raise RuntimeError("Cannot find your installed go2-pocket folder.")
    config = ensure_pocket(repo)
    url = config['url'].removesuffix('/notebook-bridge')+'/?desktop=1'
    subprocess.run(['open', url], check=False)
    print("\n1. Join Go2_64802 in your Mac's Wi-Fi menu. 'No Internet' is normal.")
    print("2. In Pocket choose Access Point (Direct), then Connect.")
    print("3. Open Notebook and press Enable notebook control. Keep Pocket visible.")
    print("4. Clear the space in front AND behind the dog; hold its remote.")
    print("Press Ctrl+C here or STOP and close in Pocket to cancel.")
    if input("\nType RUN when you are ready for the dog to move: ").strip() != 'RUN':
        print("Cancelled. No robot commands sent."); return
    connection = Connection(config)
    try:
        execute(PROGRAM, connection.command, connection.check)
        print("Program finished.")
    finally:
        connection.stop()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print("\nCancelled. Keep the remote ready if the robot link was lost.")
    except Exception as error:
        print("Stopped:", error)
    if '--test' not in sys.argv[2:]:
        try: input("\nPress Return to close this window.")
        except (KeyboardInterrupt, EOFError): pass
PY

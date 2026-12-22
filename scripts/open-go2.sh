#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_dir"
url='http://127.0.0.1:5188/?connect=1'

if lsof -nP -iTCP:5188 -sTCP:LISTEN >/dev/null 2>&1; then
  echo 'Port 5188 is already in use. Stop its server with Control+C, then run this script again.'
  exit 1
fi

echo 'Starting Go2 Pocket with the saved dog selector.'
echo 'Keep this iTerm window open; you can minimize it. Press Control+C to stop.'
echo "$url"
echo "Diagnostic logs: $project_dir/output/diagnostics/"

# Bluetooth setup uses the existing local bridge. Start it in the same
# iTerm context as Vite so macOS can request Bluetooth access normally.
ble_pid=''
if ! lsof -nP -iTCP:5051 -sTCP:LISTEN >/dev/null 2>&1; then
  if [[ -x .venv/ble/bin/python ]] && .venv/ble/bin/python -c 'import bleak, fastapi, uvicorn, Crypto' >/dev/null 2>&1; then
    .venv/ble/bin/python server/ble_server.py &
    ble_pid=$!
    echo 'Starting Bluetooth setup service.'
  else
    echo 'Bluetooth setup needs dependencies. Run npm run ble:setup once with internet, then rerun this script.'
  fi
fi

# Open the browser only after the local server answers. This does not
# connect to a dog or send any robot commands.
(
  for ((attempt = 0; attempt < 60; attempt++)); do
    if curl --noproxy '*' --silent --fail --max-time 1 --output /dev/null "$url"; then
      open "$url"
      exit 0
    fi
    sleep 1
  done
  echo 'The server has not started yet. Check the messages above.'
) &
browser_waiter=$!
cleanup() {
  kill "$browser_waiter" 2>/dev/null || true
  if [[ -n "$ble_pid" ]]; then kill "$ble_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT

npm run dev -- --port 5188 --strictPort

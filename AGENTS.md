# Local launch and verification

- When the user asks for the current desktop preview with saved dogs, use the Vite development server (`npm run dev`), not `npm run preview`. The `.env` dog-list API is registered through `configureServer`, and the desktop profile loader requires `import.meta.env.DEV`.
- Open `http://127.0.0.1:<actual-port>/?connect=1` for the saved-dog connection screen. `?preview=1` is demo mode: it intentionally skips loading desktop dog profiles and blocks robot API calls. The phone-shaped desktop layout and demo mode are separate concepts.
- After pulling changes, read the changed launch instructions and restart the relevant server when its configuration or middleware changed. Do not assume rebuilding `dist` updates server behavior.
- Before reporting that the requested preview works, verify the requested UI behavior in a browser. For dog selection, verify that the visible dropdown contains the configured dog names. A passing build or HTTP 200 alone does not verify this feature.
- Keep `.env` credentials private. Verify public dog names only. Do not connect to or move a robot merely to test the selector.
- This procedure was recorded after a static preview server and demo URL were repeatedly opened despite the user requesting the new saved-dog connection UI.
- On this Mac, the user-launched iTerm server successfully reached the robot while agent-launched Node/Terminal attempts returned EHOSTUNREACH. Use `scripts/open-go2.sh` from iTerm; do not claim a restart solved reachability without checking the server-to-robot request.
- Development-server diagnostic sessions are saved in `output/diagnostics/*.jsonl` (ignored by Git). Inspect the latest session for startup context, public dog-profile count, discovery outcomes, request status/timing, and sanitized transport error codes. These are server/network diagnostics, not recordings of the camera, microphone, or all browser events. Do not enable broad payload logging to investigate connectivity.

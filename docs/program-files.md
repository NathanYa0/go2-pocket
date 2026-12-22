# Download from simulation, run in Pocket

The two notebooks in `examples/feature-tour` contain the exporter themselves.
No helper file is needed when downloading a notebook. Each test cell shows its
action code and creates **Test in simulation**. To export ALL tests together,
save the notebook and right-click its file → **Export to Go2 Pocket (all tests)**.
The menu saves open edits and compiles all supported action cells in notebook
order into one file. The export dialog confirms the number of tests and warns
about included backflips. Unsupported code fails visibly; no action cell is
silently dropped. The menu is installed by the updated Go2 lab launcher.

The download is one `.go2program` file: versioned JSON containing named,
bounded actions and reactions. Pocket never executes uploaded Python or JS.
Unsupported source produces an error; the exporter does not guess how to
translate arbitrary Python. Notebook creation/testing uses Jupyter; running
the downloaded program in Pocket does not use Jupyter or Python.

## On this Mac

1. In a notebook, run Setup, then one test cell. Test in simulation if desired.
2. Save the notebook, right-click its file → **Export to Go2 Pocket (all tests)**,
   review the combined tests, then click **Download program**.
3. Keep the working Terminal-started Pocket server running. If stopped:

   ```bash
   cd /Users/nathanyao/dev/git/go2-pocket
   ./node_modules/.bin/vite --host 127.0.0.1 --port 5187 --strictPort
   ```

4. Connect the Mac to Go2's hotspot. Open **http://127.0.0.1:5187**, select
   **Access Point (direct)**, and connect. Open **Drive → Open Program**.
5. Select the downloaded file. **Test (no movement)** previews its sequence
   using the editable pretend words/person inputs. It does not record audio,
   detect people, or send robot commands.
6. With space clear and the physical remote ready, check the ready box and
   click **Run on Dog**. Optional backflips require a separate checkbox and
   confirmed robot model/firmware support. Do not infer support from simulation.
7. Watch the step/status log. **STOP PROGRAM**, Space, or Escape (Pocket focused)
   cancels execution. Close the panel and Resume controls before a new run.

There is no Notebook enable step and no bridge credentials for program files.
The installed Pocket app runs the interpreter and uses its existing connection.
Movement can run without internet. Speech and person detection need their local
engines/model files prepared; a network connection is not a substitute for this.

## Supported source and limits

Stand, sit, shake, laydown, backflip; timed forward/backward walks; waits; stop;
`words = dog.wait_for_words(seconds=3)`; substring if/elif/else on `words.lower()`
(optional `.replace(" ", "")`); `when_person(greet, seconds=20)` with a simple
no-argument greeting function; and bounded `for ... in range(1..3)` loops.
Print statements can show plain text and words. The exported app supplies its
own step log. `stop` ends a program instead of pausing and continuing it.

Limits: 64 steps, nesting depth 4, 64 KB input, at most 15 seconds total walking,
0.1–3 seconds per walk, 0.1–10 seconds per wait, 1–15 whole seconds recording,
and up to 30 seconds waiting for a person. A conservative static time budget
and a 180-second runtime deadline prevent unbounded programs. Walking uses
the existing configured joystick input, currently 100%; this is not a
calibrated metres-per-second command. Trick requests do not confirm completion;
the examples include settling waits before stopping or sending another action.

Named motions retain Pocket's standing confirmation. Timed walking retains
zero-input/StopMove cleanup. Stop, failed actions, completion, hidden page,
navigation, and observed connection loss cancel future program steps and request
Stop. No old program resumes automatically. Software cannot deliver Stop over
a broken link or guarantee aborting an airborne flip: retain the physical remote.

## Validation

`npm run check:program` is an independent fake-hardware runner check.
For the actual notebook download/import check, use the Go2 Python environment:

```bash
/Users/nathanyao/dev/git/MuJoCo-Go2/.venv/bin/python scripts/check-feature-tour.py
npm run check:program-browser
```

The right-click menu integration is checked with
`node scripts/check-notebook-export-menu.mjs` in an isolated Jupyter server.
These checks compile the notebook cells, download both whole programs, import
program bytes, preview with zero robot calls, and test
file validation, readiness/backflip opt-in, and Stop during a pending action.
They do not constitute supervised physical validation.

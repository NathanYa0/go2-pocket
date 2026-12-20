"""Preview by default; --run uses the local Pocket notebook bridge.

Each timed walk automatically halts. An explicit stop step marks that halt;
the final stop_code ends the real-dog session. No unrestricted Python from
the JSON file is evaluated. Ctrl+C cancels and requests Stop.
"""
import argparse
import json
import math
import os
from pathlib import Path
import time


def load_program(path):
    if path.stat().st_size > 16384:
        raise ValueError("Program file is too large (maximum 16 KB)")
    program = json.loads(path.read_text())
    if not isinstance(program, dict) or program.get("version") != 1:
        raise ValueError("Expected a version 1 program")
    steps = program.get("steps")
    if not isinstance(steps, list) or not 1 <= len(steps) <= 20:
        raise ValueError("Use 1–20 steps")
    total = 0
    for step in steps:
        if not isinstance(step, dict):
            raise ValueError("Each step must be an object")
        action = step.get("action")
        if action not in ("walk_forward", "walk_backward", "stop"):
            raise ValueError("Allowed actions: walk_forward, walk_backward, stop")
        if action == "stop":
            if set(step) != {"action"}:
                raise ValueError("A stop step only has an action")
        else:
            seconds = step.get("seconds")
            if (set(step) != {"action", "seconds"} or type(seconds) not in (int, float)
                    or not math.isfinite(seconds) or not .1 <= seconds <= 3):
                raise ValueError("Each walk needs seconds between 0.1 and 3")
            total += seconds
    if total > 15:
        raise ValueError("Maximum total walking time is 15 seconds")
    return program


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", nargs="?", type=Path,
                        default=Path(__file__).with_name("workshop-walk-test.json"))
    parser.add_argument("--run", action="store_true", help="Execute on the real dog; default is preview only")
    args = parser.parse_args()
    program = load_program(args.file)
    dog = None
    print("REAL DOG" if args.run else "TEST ONLY — no robot commands", flush=True)
    try:
        if args.run:
            bridge = Path(__file__).resolve().parents[1] / "output/notebook-bridge.json"
            if not bridge.is_file():
                raise RuntimeError("Start Pocket with npm run dev:notebook, connect Go2, and enable Notebook control first")
            os.environ["GO2_ALLOW_REAL"] = "1"
            os.environ["GO2_POCKET_BRIDGE_FILE"] = str(bridge)
            from go2 import Go2
            dog = Go2(sim=False)
            needed = {s["action"] for s in program["steps"] if s["action"] != "stop"}
            if not needed.issubset(dog.capabilities()):
                raise RuntimeError("This Pocket version does not support the program's walking commands")
        for number, step in enumerate(program["steps"], 1):
            action = step["action"]
            seconds = step.get("seconds", 0)
            print(f"Step {number}/{len(program['steps'])}: {action}" + (f" for {seconds:g} seconds" if seconds else ""), flush=True)
            if dog and action != "stop":
                getattr(dog, action)(seconds=seconds)
            elif not dog:
                time.sleep(seconds)
            # Timed walks already send zero input + StopMove before returning.
            # Do not call stop_code here: it revokes the session, preventing
            # the next step. Always revoke the session in finally below.
        print("Finished.", flush=True)
    finally:
        if dog:
            dog.stop_code()
            print("Stop requested; notebook session ended.", flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("Cancelled. A disconnected link can prevent stop delivery; use the remote.")
        raise SystemExit(130)
    except Exception as error:
        print(f"Stopped: {error}")
        raise SystemExit(1)

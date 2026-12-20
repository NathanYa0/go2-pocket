"""One program for simulation and Go2 Pocket. Default: preview, no movement.

Use --sim for the simulator or --run for the connected real dog.
Timed walks stop automatically; dog.stop() would end the Pocket session.
"""
import argparse
import os
from pathlib import Path
import time


def program(dog, pause=time.sleep):
    print("1/6 Stand", flush=True)
    dog.stand()
    print("2/6 Walk forward for 1 second", flush=True)
    dog.walk_forward(seconds=1)  # Automatically stops before returning.
    print("3/6 Stopped — pause for 1 second", flush=True)
    pause(1)
    print("4/6 Walk backward for 1 second", flush=True)
    dog.walk_backward(seconds=1)  # Automatically stops before returning.
    print("5/6 Stopped — pause for 1 second", flush=True)
    pause(1)
    print("6/6 Shake", flush=True)
    dog.shake()
    # Real hardware acknowledges the request, not completion of the trick.
    pause(5)


class Preview:
    def stand(self): pass
    def walk_forward(self, seconds): pass
    def walk_backward(self, seconds): pass
    def shake(self): pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--sim', action='store_true')
    mode.add_argument('--run', action='store_true')
    parser.add_argument('--bridge', type=Path, default=Path(__file__).resolve().parents[1] / 'output/notebook-bridge.json')
    args = parser.parse_args()
    if not args.sim and not args.run:
        print('PREVIEW ONLY — no robot or simulator commands')
        program(Preview(), pause=lambda seconds: None)
        return
    if args.run:
        if not args.bridge.is_file():
            parser.error('Start Pocket with notebook control enabled first.')
        print('Keep Pocket visible, clear space in front and behind Go2, and keep its remote ready.')
        if input('Type RUN to move the real dog: ').strip() != 'RUN':
            print('Cancelled; no connection or motion requested.')
            return
        os.environ['GO2_ALLOW_REAL'] = '1'
        os.environ['GO2_POCKET_BRIDGE_FILE'] = str(args.bridge.resolve())
    from go2 import Go2
    # Use the browser simulator; the native macOS viewer needs a different
    # Python launcher and is not needed for this transferable program.
    sim_url = os.environ.get('GO2_SIM_URL', 'http://127.0.0.1:8399')
    dog = Go2(sim=not args.run, url=sim_url if args.sim else None)
    try:
        if args.run:
            needed = {'stand', 'walk_forward', 'walk_backward', 'shake'}
            if not needed.issubset(dog.capabilities()):
                raise RuntimeError('Pocket does not support all required actions.')
        program(dog)
    finally:
        dog.stop_code()
        print('Stop requested; program session ended.', flush=True)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('Cancelled. If disconnected, use the physical remote to stop Go2.')
        raise SystemExit(130)
    except Exception as error:
        print(f'Stopped: {error}')
        raise SystemExit(1)

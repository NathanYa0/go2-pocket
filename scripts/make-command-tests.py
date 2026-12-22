"""Run using MuJoCo-Go2's venv. Compile only. Never connect to hardware."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import ast
import inspect
import json
from go2 import Go2
from go2.pocket_export import export_notebook

root = Path(__file__).resolve().parents[1] / "examples" / "command-tests"
root.mkdir(exist_ok=True)
cases = [
    ("Sensors-and-close", """dog.capabilities()
print(dog.pose())
print(dog.velocity())
dog.camera()
dog.wait(3)
dog.lidar()
dog.close()
dog.shake()""", "Read the connection, position and speed. The camera snapshot gives way to a LiDAR view after three seconds. Close ends the file before Shake and keeps Pocket connected. Missing sensors may end this test early."),
    ("Poses-and-stop", """dog.reset()
dog.stand()
dog.wait(2)
dog.shake()
dog.wait(4)
dog.sit()
dog.wait(3)
dog.laydown()
dog.wait(3)
dog.stop()
dog.shake()""", "Check the starting pose, stand, shake once, sit and lie down. Pocket may stand between poses. The second shake must never happen."),
    ("Voice-and-visitors", """dog.stand()
words = dog.wait_for_words(seconds=3)
if "sit" in words.lower():
    dog.sit()
    dog.wait(3)
dog.stand()
print(dog.person_visible())
dog.stand()
def greet():
    dog.shake()
    dog.wait(4)
dog.on_person_seen(greet)""", "Try SIT, situation and silence. Only the first two trigger the voice sit. The following person check always sits, watches for one second and logs true or false. Stand again, then sit and wait up to 20 seconds for a visitor. Expect one immediate greeting on detection. Also try an empty room."),
    ("Record-and-play", """dog.listen(3)
dog.say_again()
dog.wait(4)
dog.hush()
dog.say("dog_song.mp3")
dog.wait(2)
dog.hush()""", "Record three seconds with permission. Replay saves the recording in the robot library. Stop playback, play dog_song.mp3 for two seconds, then stop audio. The second clip must exist in the library. Change the clip field to match your file if needed."),
    ("Move-and-reset", """dog.forward(0.3)
dog.wait(0.6)
dog.turn(0.5)
dog.wait(0.6)
dog.move(vy=0.25)
dog.wait(0.6)
dog.reset()""", "Move forward, turn left, then step left. Pocket requests a stop after each 0.6 second segment. Reset checks position and heading. Expect a manual return message when away from the start. It never drives back automatically."),
    ("Timed-walk-and-cancel", """dog.walk_forward(0.4)
dog.wait(2)
dog.walk_backward(0.4)
dog.stop_code()
dog.shake()""", "Full joystick input. Clear space in both directions. Walk forward for 0.4 seconds, pause for two seconds and walk backward for 0.4 seconds. Cancel prevents the shake. Equal times do not guarantee a return to the start."),
    ("PREVIEW-ONLY-Backflip", "dog.backflip()", "Preview only. Run on Dog stays disabled even after checking both boxes."),
]
seen = set()
files = []
guide = ['# Go2 command checks', '', 'Open Program → choose one file → Test (no movement). Preview only shows steps. Real runs require an updated app, clear space, an adult operator with the physical remote and the readiness check. End one run before starting another. A lost link can block Stop. Never run the backflip file on the robot.', '', 'All real results are pending. Record pass, fail or unavailable for each device. A request in the log does not prove physical motion. The source below shows what the simulator exports. Pocket adaptations are described beside each test.', '']
for i,(name,code,expect) in enumerate(cases,1):
    title = f'{i:02}-{name}'
    seen.update(n.func.attr for n in ast.walk(ast.parse(code)) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and isinstance(n.func.value,ast.Name) and n.func.value.id=='dog')
    result = export_notebook(title,dict(nbformat=4,cells=[dict(cell_type='code',source=code)]))
    if result['backflip']:
        # Legacy readers reject v2 instead of ignoring the preview flag.
        result['program']['version'] = 2
        result['program']['previewOnly'] = True
    file = root / result['filename']
    file.write_text(json.dumps(result['program'],indent=2)+'\n')
    files.append(file)
    guide.extend([f'## {title}',expect,'','```python',code,'```',''])
public = {k for k,v in inspect.getmembers(Go2,inspect.isfunction) if not k.startswith('_')}
public.discard("automap")
assert seen==public, (public-seen, seen-public)
readme=root/'README.md'
readme.write_text('\n'.join(guide))
with ZipFile(root.parent/'Go2-command-tests.zip','w',ZIP_DEFLATED) as z:
    for file in [readme,*files]:
        z.write(file,file.name)
print(len(files),'programs cover',len(public),'public Go2 commands')

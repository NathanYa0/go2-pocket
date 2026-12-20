"""Every visible test must export its actual source, without hardware commands."""
import ast
import json
from pathlib import Path
import tempfile
from unittest.mock import patch
from go2.pocket_export import export_notebook
ROOT=Path(__file__).resolve().parents[1]
folder=ROOT/'examples/feature-tour'
notebooks=sorted(folder.glob('*.ipynb'))
assert len(notebooks)==2 and not list(folder.glob('*.py'))
programs=[]
whole_programs=[]
for path in notebooks:
    # A downloaded notebook has no companion files or __file__ global.
    nb=json.loads(path.read_text());namespace={}
    for cell in nb['cells']:
        if cell['cell_type']!='code':continue
        source=''.join(cell['source']);compile(source,path.name,'exec')
        if not ast.parse(source).body: continue
        if cell['id']=='setup':exec(source,namespace)
        else:
            call=ast.parse(source).body[0].value
            name,code=[ast.literal_eval(x) for x in call.args]
            programs.append(namespace['export_program'](name,code))
    compiler=namespace['export_program']
    for bad in ['dog.move(vx=1)', 'while True:\n    dog.walk_forward(1)', 'import os', 'dog.walk_forward(4)', 'dog.wait(999)', 'dog.stand(speed=1)', 'if True:\n    dog.sit()', 'print(dog.backflip())']:
        try:compiler('bad',bad)
        except (ValueError,SyntaxError):pass
        else:raise AssertionError('Unsupported code was accepted: '+bad)
    changed=compiler('Changed','dog.walk_forward(seconds=2)')
    assert changed['steps'][0]['seconds']==2, 'Exports must reflect edits, not presets'
    print('PASS:',path.name)
    whole=export_notebook(path.stem,nb)
    assert whole['tests']==3
    whole_programs.append(whole['program'])
assert len(programs)==6
# Fixture for the TypeScript validator and browser file-import tests.
fixture=Path(tempfile.gettempdir())/'go2-exported-programs.json'
fixture.write_text(json.dumps(programs))
(Path(tempfile.gettempdir())/'go2-whole-programs.json').write_text(json.dumps(whole_programs))
print('PASS: six programs exported from notebook cells; unsupported Python rejected; changed timings preserved. No real hardware used.')

# Running a cell starts immediately and always cleans up, without hardware.
from unittest.mock import MagicMock
for failure in (None, RuntimeError("test failure"), KeyboardInterrupt()):
    fake=MagicMock()
    if failure: fake.stand.side_effect=failure
    shown=[]
    with patch('go2.Go2', return_value=fake) as factory, patch('IPython.display.display', side_effect=shown.append):
        try: namespace['show_program']('Immediate', 'dog.stand()')
        except KeyboardInterrupt: pass
        factory.assert_called_once()
        assert factory.call_args.kwargs['sim'] is True
        fake.stand.assert_called_once()
        fake.stop_code.assert_called_once()
        fake.close.assert_called_once()
        assert any('right-click' in value.data for value in shown)
print('PASS: cell runs immediately in simulation and cleans up on success, failure, and interruption.')

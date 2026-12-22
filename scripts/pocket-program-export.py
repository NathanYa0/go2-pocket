"""Embedded in the notebooks: compile a small, explicit Python subset to data.
No Python from the downloaded file is executed by Go2 Pocket.
"""
import ast
import base64
import html
import json
import re


def export_program(name, source):
    tree = ast.parse(source)
    callbacks = {}
    steps_seen = 0
    # Resolve student constants in saved cell order. Never execute notebook code.
    values = {}
    reserved = {'dog', 'words', 'range', 'print', 'when_person', 'Go2'}

    def fail(node, message):
        raise ValueError(f'Cannot export line {getattr(node, "lineno", "?")}: {message}')

    def literal(node):
        if isinstance(node, ast.Name):
            if node.id not in values:
                fail(node, f'define {node.id} before using it')
            return values[node.id]
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            value = literal(node.operand)
            if type(value) not in (int, float):
                fail(node, 'use a number after the sign')
            return -value if isinstance(node.op, ast.USub) else value
        try:
            value = ast.literal_eval(node)
        except (ValueError, TypeError):
            fail(node, 'use a plain number or word here')
        return value

    def arguments(call, keys, positional=None):
        result = {}
        if call.args:
            if len(call.args) != 1 or not positional:
                fail(call, 'unsupported positional arguments')
            result[positional] = literal(call.args[0])
        for arg in call.keywords:
            if arg.arg not in keys or arg.arg in result:
                fail(call, 'unsupported or duplicate argument')
            result[arg.arg] = literal(arg.value)
        return result

    def dog_call(node):
        return isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id == 'dog'

    def duration(node, value, maximum, integer=False):
        if type(value) not in (int, float) or not .1 <= value <= maximum or (integer and value != int(value)):
            fail(node, f'time must be between 0.1 and {maximum} seconds' + (' and a whole number' if integer else ''))
        return value

    def word_condition(node):
        if (isinstance(node, ast.Compare) and len(node.ops) == 1
                and isinstance(node.ops[0], ast.Eq) and isinstance(node.left, ast.Call)):
            # Keep microphone comparisons dynamic. Reuse the lower() validation.
            match = ast.Compare(left=node.comparators[0], ops=[ast.In()], comparators=[node.left])
            needle, compact, _ = word_condition(match)
            return needle, compact, True
        if not (isinstance(node, ast.Compare) and len(node.ops) == 1 and isinstance(node.ops[0], ast.In) and len(node.comparators) == 1):
            fail(node, 'use if "word" in words.lower()')
        needle = literal(node.left)
        if not isinstance(needle, str) or not needle.strip() or len(needle) > 80:
            fail(node, 'use a nonempty word of at most 80 characters')
        rhs = node.comparators[0]
        compact = False
        if isinstance(rhs, ast.Call) and isinstance(rhs.func, ast.Attribute) and rhs.func.attr == 'replace':
            if len(rhs.args) != 2 or rhs.keywords or [literal(a) for a in rhs.args] != [' ', '']:
                fail(rhs, 'only replace(" ", "") is supported')
            compact = True
            rhs = rhs.func.value
        if not (isinstance(rhs, ast.Call) and not rhs.args and not rhs.keywords and isinstance(rhs.func, ast.Attribute) and rhs.func.attr == 'lower' and isinstance(rhs.func.value, ast.Name) and rhs.func.value.id == 'words'):
            fail(rhs, 'use words.lower(), optionally followed by .replace(" ", "")')
        return needle, compact, False

    def compile_block(nodes, depth=0):
        nonlocal steps_seen
        if depth > 4:
            raise ValueError('Program nesting is too deep.')
        output = []
        index = 0
        while index < len(nodes):
            node = nodes[index]
            index += 1
            # Readouts become named log entries. No variables or expressions
            # from a notebook are evaluated on the phone.
            reads = ('pose','velocity','capabilities','lidar','camera','person_visible','listen')
            if isinstance(node, ast.Assign) and dog_call(node.value) and node.value.func.attr in reads:
                if len(node.targets)!=1 or not isinstance(node.targets[0],ast.Name) or node.targets[0].id in reserved or node.targets[0].id in values:
                    fail(node, 'use a single result name')
                # The manual prints these values immediately. Pocket shows the
                # corresponding readout with the step. Match only the exact AST.
                name = node.targets[0].id
                displays = {
                    'pose': f'print({name}.x, {name}.y, {name}.yaw)',
                    'camera': f'print({name}.shape)',
                    'lidar': f'print({name}.nearest())',
                }
                display = displays.get(node.value.func.attr)
                if display and index < len(nodes) and ast.dump(nodes[index]) == ast.dump(ast.parse(display).body[0]):
                    index += 1
                node = ast.Expr(value=node.value)
            if isinstance(node,ast.Expr) and isinstance(node.value,ast.Call):
                call=node.value
                if isinstance(call.func,ast.Name) and call.func.id=='print' and len(call.args)==1 and not call.keywords and dog_call(call.args[0]) and call.args[0].func.attr in reads:
                    node=ast.Expr(value=call.args[0])
            if isinstance(node, ast.FunctionDef):
                if node.name in callbacks or node.name in values or node.name in reserved or node.decorator_list or node.args.args or node.args.kwonlyargs or node.args.vararg or node.args.kwarg:
                    fail(node, 'use a unique greeting function with no arguments')
                callbacks[node.name] = node.body
                continue
            if isinstance(node, ast.For):
                if not isinstance(node.target, ast.Name) or node.target.id in reserved or node.target.id in callbacks or node.target.id in values:
                    fail(node, 'use a fresh loop variable')
                call = node.iter
                if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == 'range' and len(call.args) == 1 and not call.keywords and not node.orelse):
                    fail(node, 'only for ... in range(1), range(2), or range(3) is supported')
                count = literal(call.args[0])
                if type(count) is not int or not 1 <= count <= 3:
                    fail(node, 'repeat between 1 and 3 times')
                for i in range(count):
                    values[node.target.id] = i
                    output.extend(compile_block(node.body, depth + 1))
                del values[node.target.id]
                continue
            if isinstance(node, ast.If):
                test = node.test
                if (isinstance(test, ast.Compare) and len(test.ops) == 1
                        and isinstance(test.ops[0], (ast.Eq, ast.NotEq))
                        and not isinstance(test.left, ast.Call)):
                    equal = literal(test.left) == literal(test.comparators[0])
                    # Validate both sides even when the answer is known.
                    yes = compile_block(node.body, depth + 1)
                    no = compile_block(node.orelse, depth + 1)
                    output.extend(yes if equal == isinstance(test.ops[0], ast.Eq) else no)
                else:
                    needle, compact, exact = word_condition(test)
                    step = dict(action='if_words', contains=needle, compact=compact,
                                then=compile_block(node.body, depth + 1),
                                otherwise=compile_block(node.orelse, depth + 1))
                    if exact:
                        step['exact'] = True
                    output.append(step)
            elif isinstance(node, ast.Assign):
                if len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and node.targets[0].id != 'words':
                    name = node.targets[0].id
                    if depth or name in reserved or name in callbacks:
                        fail(node, 'define a student variable at the top level with a fresh name')
                    value = literal(node.value)
                    if type(value) not in (int, float, str, bool):
                        fail(node, 'assign a number, text, or True/False')
                    values[name] = value
                    continue
                if not (len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and node.targets[0].id == 'words' and dog_call(node.value) and node.value.func.attr == 'wait_for_words'):
                    fail(node, 'only words = dog.wait_for_words(seconds=...) is supported')
                args = arguments(node.value, ['seconds'], 'seconds')
                output.append({'action':'words','seconds':duration(node, args.get('seconds',3),15,True)})
            elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
                call = node.value
                if isinstance(call.func, ast.Name) and call.func.id == 'when_person':
                    if len(call.args) != 1 or not isinstance(call.args[0], ast.Name) or call.args[0].id not in callbacks:
                        fail(call, 'use when_person(greet, seconds=20) after defining greet')
                    if any(k.arg != 'seconds' for k in call.keywords) or len(call.keywords)>1:
                        fail(call, 'only seconds is supported')
                    seconds = duration(call, literal(call.keywords[0].value) if call.keywords else 20,30)
                    output.append({'action':'person','seconds':seconds,'then':compile_block(callbacks[call.args[0].id], depth+1)})
                elif isinstance(call.func, ast.Name) and call.func.id == 'print':
                    if call.keywords or any(not isinstance(a, (ast.Constant, ast.Name)) or (isinstance(a, ast.Name) and a.id != 'words' and a.id not in values) for a in call.args):
                        fail(call, 'print only plain text or words')
                    continue  # Pocket supplies its own current-step log.
                elif dog_call(call):
                    action = call.func.attr
                    if action in ('move','forward','turn'):
                        # A sustained velocity is portable only as a bounded segment.
                        names = {'move':['vx','vy','wz'], 'forward':['speed'], 'turn':['rate']}[action]
                        if len(call.args)>len(names): fail(call,'too many motion arguments')
                        velocities = dict(zip(names, map(literal,call.args)))
                        for kw in call.keywords:
                            if kw.arg not in names or kw.arg in velocities: fail(call,'invalid motion argument')
                            velocities[kw.arg]=literal(kw.value)
                        axes = [velocities.get('vx',velocities.get('speed',.4 if action=='forward' else 0)),
                                velocities.get('vy',0),velocities.get('wz',velocities.get('rate',.8 if action=='turn' else 0))]
                        for v,limit in zip(axes,(1,.6,1.5)):
                            if type(v) not in (int,float) or not -limit<=v<=limit: fail(call,'velocity outside simulator limits')
                        nxt=nodes[index] if index<len(nodes) else None
                        if not isinstance(nxt,ast.Expr) or not dog_call(nxt.value) or nxt.value.func.attr!='wait':
                            fail(call,'follow motion with dog.wait(0.1 to 3 seconds)')
                        seconds=duration(nxt,arguments(nxt.value,['seconds'],'seconds').get('seconds'),3)
                        index+=1
                        output.append(dict(action='move',vx=axes[0],vy=axes[1],wz=axes[2],seconds=seconds))
                    elif action=='on_person_seen':
                        if len(call.args)!=1 or call.keywords or not isinstance(call.args[0],ast.Name) or call.args[0].id not in callbacks:
                            fail(call,'define a named callback before on_person_seen')
                        output.append(dict(action='person',seconds=20,then=compile_block(callbacks[call.args[0].id],depth+1)))
                    elif action=='say':
                        name_arg=arguments(call,['audio'],'audio').get('audio')
                        if not isinstance(name_arg,str) or not re.fullmatch(r'[^/\\\x00-\x1f]{1,100}',name_arg) or not name_arg.strip():
                            fail(call,'use an audio name from the dog library')
                        output.append(dict(action='say',clip=name_arg))
                    elif action=='listen':
                        t=duration(call,arguments(call,['seconds'],'seconds').get('seconds',3),15)
                        if t<1: fail(call,'record at least 1 second')
                        output.append(dict(action=action,seconds=t))
                    elif action=='wait_for_words':
                        output.append(dict(action='words',seconds=duration(call,arguments(call,['seconds'],'seconds').get('seconds',3),15,True)))
                    elif action in ('reset','close','hush','say_again','pose','velocity','camera','lidar','capabilities','person_visible'):
                        arguments(call,[])
                        output.append(dict(action=action))
                    elif action in ('stand','sit','shake','laydown','backflip','stop','stop_code'):
                        arguments(call, [])
                        output.append({'action':'stop' if action == 'stop_code' else action})
                    elif action in ('wait','walk_forward','walk_backward'):
                        args = arguments(call, ['seconds'], 'seconds')
                        seconds = duration(call,args.get('seconds',1),10 if action == 'wait' else 3)
                        output.append({'action':action,'seconds':seconds})
                    else:
                        fail(call, f'{action} is not supported by program files')
                else:
                    fail(call, 'unsupported function call')
            else:
                fail(node, 'unsupported Python; use the example action calls, word conditions and bounded loops')
            steps_seen += 1
            if steps_seen > 64:
                fail(node, 'use at most 64 steps')
        return output

    steps = compile_block(tree.body)
    def totals(items):
        walking = 0
        budget = 0
        for item in items:
            a=item['action']; t=item.get('seconds',0)
            budget+=t
            if a in ('move','walk_forward','walk_backward'): walking+=t
            if a in ('move','stand','sit','shake','laydown','backflip','walk_forward','walk_backward'): budget+=8
            for branch in ('then','otherwise'):
                w,b=totals(item.get(branch,[]));walking+=w;budget+=b
        return walking,budget
    walking,budget=totals(steps)
    if not steps or walking>15 or budget>180:
        raise ValueError('Use a nonempty program, at most 15 seconds walking and 180 seconds overall.')
    if not isinstance(name,str) or not name.strip() or len(name)>100:
        raise ValueError('Choose a short program name.')
    return {'format':'go2-pocket-program','version':1,'name':name,'steps':steps}


def show_program(name, source, world=None):
    """Run the edited cell immediately on the simulated dog."""
    from IPython.display import display, HTML
    export_program(name, source)  # Validate before moving the simulated dog.
    display(HTML('<p>Running on the simulated dog. To export all tests, save and right-click the notebook → <b>Export to Go2 Pocket (all tests)</b>.</p>'))
    import os
    from urllib.request import urlopen
    from urllib.parse import quote
    from go2 import Go2
    dog=None
    try:
        url=os.environ.get('GO2_SIM_URL','http://127.0.0.1:8399').rstrip('/')
        if world:
            with urlopen(url+'/world/load?name='+quote(world,safe=''),timeout=15) as response: response.read()
        dog=Go2(sim=True,url=url)
        def when_person(callback,seconds=20):
            reaction=dog.on_person_seen(callback)
            if not reaction.finished.wait(timeout=seconds):
                reaction.stop(); print('No greeting before timeout.')
            if reaction.error: raise reaction.error
        exec(compile(source,'<student simulation program>','exec'),{'dog':dog,'when_person':when_person})
        print('Simulation test finished.')
    except Exception as error:
        print('Stopped:',error)
    finally:
        if dog:
            try: dog.stop_code()
            finally: dog.close()

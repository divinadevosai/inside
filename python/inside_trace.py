"""Inside's Python tracer.

    python3 inside_trace.py app.py [args...]      (the `inside` command runs this for you)
    python3 inside_trace.py -m package [args...]

Runs a Python program with sys.settrace and writes the same events Inside's viewer reads for
JavaScript (see src/runtime.js): call, ret, err, leave, set, log and fn, one JSON batch per line,
to the file in INSIDE_TRACE_FILE. Standard library only.

Only the project's own files are traced (under INSIDE_ROOT, not site-packages or the standard
library). Like the Node adapter it has limits so a hot loop can't flood the run: each call keeps
its first 50 variable changes, each function its first 5,000 calls.
"""

import atexit
import builtins
import collections
import json
import math
import os
import runpy
import sys
import threading
import time

OUT = os.environ.get('INSIDE_TRACE_FILE')
ROOT = os.path.realpath(os.environ.get('INSIDE_ROOT') or os.getcwd())
SELF = os.path.realpath(__file__)
SETS = 50
PER_FN = 5000
GEN = 0x20 | 0x80 | 0x200  # CO_GENERATOR | CO_COROUTINE | CO_ASYNC_GENERATOR

# a deque: append and popleft are thread-safe, so the background writer never loses an event
events = collections.deque()
lock = threading.Lock()
fn_ids = {}  # code object -> function id
fn_calls = {}  # function id -> calls recorded
quiet_fns = set()
frames = {}  # id(frame) -> call state, while the call is live
calls = 0


def push(e):
    events.append(e)


# ---------- previews: plain JSON-safe copies of values, cut short ----------

def preview(v, depth=0, seen=None):
    if v is None or isinstance(v, bool):
        return v
    if isinstance(v, int):
        return v if abs(v) < 2 ** 53 else {'$': str(v)}
    if isinstance(v, float):
        return v if math.isfinite(v) else {'$': repr(v)}
    if isinstance(v, str):
        return v if len(v) <= 200 else v[:200] + '…'
    if isinstance(v, (bytes, bytearray)):
        return {'$': repr(v[:60]) + ('…' if len(v) > 60 else '')}
    if callable(v) and not isinstance(v, type) and hasattr(v, '__name__'):
        return {'$': f'ƒ {getattr(v, "__qualname__", v.__name__)}()'}
    if isinstance(v, BaseException):
        return {'$': f'{type(v).__name__}: {v}'}
    seen = seen or set()
    if id(v) in seen:
        return {'$': '[circular]'}
    if depth >= 3:
        return {'$': f'{type(v).__name__}({len(v)})' if hasattr(v, '__len__') else '{…}'}
    seen = seen | {id(v)}
    try:
        if isinstance(v, (list, tuple)):
            out = [preview(x, depth + 1, seen) for x in v[:30]]
            if len(v) > 30:
                out.append({'$': f'… {len(v) - 30} more'})
            return out
        if isinstance(v, (set, frozenset)):
            return {'$set': [preview(x, depth + 1, seen) for x in list(v)[:30]]}
        if isinstance(v, dict):
            out = {}
            for i, (k, x) in enumerate(v.items()):
                if i >= 20:
                    out['…'] = {'$': 'more keys'}
                    break
                out[str(k)] = preview(x, depth + 1, seen)
            return out
        attrs = getattr(v, '__dict__', None)
        if isinstance(attrs, dict) and not isinstance(v, type):
            out = {k: preview(x, depth + 1, seen) for k, x in list(attrs.items())[:20] if not k.startswith('__')}
            out['$class'] = type(v).__name__
            return out
    except Exception:
        pass
    try:
        r = repr(v)
    except Exception:
        r = f'<{type(v).__name__}>'
    return {'$': r if len(r) <= 120 else r[:120] + '…'}


# ---------- which files are the project's own ----------

traced_files = {}


def traced(filename):
    hit = traced_files.get(filename)
    if hit is None:
        path = os.path.realpath(filename) if filename and not filename.startswith('<') else ''
        hit = bool(path) and path.startswith(ROOT + os.sep) and path != SELF and not any(
            part in path for part in (os.sep + 'site-packages' + os.sep, os.sep + 'dist-packages' + os.sep, os.sep + '.venv' + os.sep, os.sep + 'venv' + os.sep, os.sep + 'node_modules' + os.sep)
        )
        traced_files[filename] = hit
    return hit


def fn_id(code, frame=None):
    i = fn_ids.get(code)
    if i is None:
        i = len(fn_ids)
        fn_ids[code] = i
        nargs = code.co_argcount + code.co_kwonlyargcount + bool(code.co_flags & 0x04) + bool(code.co_flags & 0x08)
        names = list(code.co_varnames[:nargs])
        if code.co_flags & 0x04:  # *args
            names[code.co_argcount + code.co_kwonlyargcount] = '*' + names[code.co_argcount + code.co_kwonlyargcount]
        if code.co_flags & 0x08:  # **kwargs
            names[-1] = '**' + names[-1]
        try:
            end = max(line for _, _, line in code.co_lines() if line is not None)
        except (AttributeError, ValueError):
            end = code.co_firstlineno
        name = getattr(code, 'co_qualname', None)
        if name is None:
            # Python 3.10 and earlier don't record the class: work it out from self or cls on the first call
            name = code.co_name
            first = code.co_varnames[0] if code.co_argcount else None
            if frame is not None and first in ('self', 'cls'):
                owner = frame.f_locals.get(first)
                owner = owner if isinstance(owner, type) else type(owner)
                name = f'{owner.__name__}.{name}'
        if name == '<module>':
            name = 'module ' + os.path.basename(code.co_filename)
        push({'k': 'fn', 'id': i, 'name': name, 'file': os.path.relpath(os.path.realpath(code.co_filename), ROOT), 'line': code.co_firstlineno, 'endLine': end, 'params': names, 'async': bool(code.co_flags & 0x80)})
    return i


# ---------- the trace functions ----------

def parent_of(frame):
    """The call number of the nearest recorded call up the stack (0 = the program)."""
    f = frame.f_back
    while f is not None:
        st = frames.get(id(f))
        if st is not None:
            return st['c'] if st['c'] > 0 else st['parent']
        f = f.f_back
    return 0


def is_yield(frame):
    """Is this 'return' event a generator or coroutine pausing (yield / await), rather than finishing?"""
    try:
        co = frame.f_code.co_code
        i = frame.f_lasti
        if OP[co[i]] in YIELDS:
            return True  # Python 3.12 and earlier: the yield itself
        # Python 3.13+: the RESUME just after the yield
        if OP[co[i]] == 'RESUME' and i >= 2 and OP[co[i - 2]] in YIELDS:
            return True
        # Python 3.10 and earlier, paused in `await` / `yield from`: one instruction before the YIELD_FROM,
        # which it steps back to so it can run it again on resume
        return i + 2 < len(co) and OP[co[i + 2]] == 'YIELD_FROM'
    except Exception:
        return False


import dis  # noqa: E402

OP = dis.opname
# YIELD_FROM is how Python 3.10 and earlier pause for `await` and `yield from`
YIELDS = ('YIELD_VALUE', 'INSTRUMENTED_YIELD_VALUE', 'YIELD_FROM')
# exceptions Python uses for control flow (a generator or coroutine finishing), not errors
CONTROL = (StopIteration, StopAsyncIteration, GeneratorExit)


def on_call(frame):
    global calls
    code = frame.f_code
    fid = fn_id(code, frame)
    n = fn_calls.get(fid, 0) + 1
    fn_calls[fid] = n
    parent = parent_of(frame)
    if n > PER_FN:
        if fid not in quiet_fns:
            quiet_fns.add(fid)
            push({'k': 'note', 'fn': fid, 'text': f'called over {PER_FN:,} times: later calls run as normal but aren\'t drawn'})
        frames[id(frame)] = {'c': -1, 'parent': parent}
        return
    calls += 1
    c = calls
    nargs = code.co_argcount + code.co_kwonlyargcount + bool(code.co_flags & 0x04) + bool(code.co_flags & 0x08)
    loc = frame.f_locals
    args = [preview(loc.get(name)) for name in code.co_varnames[:nargs]] if code.co_name != '<module>' else []
    push({'k': 'call', 'c': c, 'fn': fid, 'parent': parent, 'args': args, 'at': int(time.time() * 1000)})
    frames[id(frame)] = {'c': c, 'parent': parent, 'start': time.perf_counter(), 'snap': snapshot(loc), 'line': frame.f_lineno, 'sets': 0, 'extra': 0, 'exc': False}


def snapshot(loc):
    out = {}
    for k, v in loc.items():
        try:
            out[k] = (id(v), v if isinstance(v, (int, float, str, bool, type(None))) else None)
        except Exception:
            pass
    return out


def changes(st, frame):
    """Variables rebound since the last line ran: reported against that line."""
    loc = frame.f_locals
    snap = st['snap']
    line = st['line']
    for k, v in loc.items():
        if k.startswith('__') and k.endswith('__'):
            continue
        old = snap.get(k)
        same = old is not None and old[0] == id(v) and (old[1] is None or old[1] == v)
        if not same:
            if st['sets'] < SETS:
                st['sets'] += 1
                push({'k': 'set', 'c': st['c'], 'name': k, 'line': line, 'value': preview(v)})
            else:
                st['extra'] += 1
    st['snap'] = snapshot(loc)


def finish(frame, st, value, threw):
    c = st['c']
    if c < 0:
        return
    changes(st, frame)
    if not threw:
        push({'k': 'ret', 'c': c, 'value': preview(value)})
    if st['extra']:
        push({'k': 'set', 'c': c, 'name': '…', 'line': 0, 'value': {'$': f"+{st['extra']:,} more changes not recorded"}})
    push({'k': 'leave', 'c': c, 'ms': (time.perf_counter() - st['start']) * 1000})


def local_trace(frame, event, arg):
    st = frames.get(id(frame))
    if st is None:
        return local_trace
    if event == 'line':
        if st['c'] > 0:
            changes(st, frame)
            st['line'] = frame.f_lineno
        st['exc'] = False
    elif event == 'exception':
        exc_type, exc, tb = arg
        if isinstance(exc, CONTROL) or (isinstance(exc_type, type) and issubclass(exc_type, CONTROL)):
            return local_trace
        # an exception passing through counts once, in the frame where it was raised
        if st['c'] > 0 and not getattr(exc, '__inside__', False):
            try:
                exc.__inside__ = True
            except Exception:
                pass
            push({'k': 'err', 'c': st['c'], 'error': preview(exc), 'line': frame.f_lineno, 'file': os.path.realpath(frame.f_code.co_filename)})
        st['exc'] = True
    elif event == 'return':
        if frame.f_code.co_flags & GEN and not st['exc'] and is_yield(frame):
            return local_trace  # paused at a yield or await: the same call carries on when it's resumed
        frames.pop(id(frame), None)
        finish(frame, st, arg, st['exc'])
    return local_trace


def global_trace(frame, event, arg):
    if event != 'call' or not traced(frame.f_code.co_filename):
        return None
    code = frame.f_code
    if not code.co_flags & 0x01 and code.co_name != '<module>':
        return None  # a class body: it defines things rather than being called
    if id(frame) in frames:
        return local_trace  # a generator or coroutine being resumed
    with lock:
        on_call(frame)
    return local_trace


# ---------- output ----------

write_lock = threading.Lock()


def flush():
    # one writer at a time: the final flush at exit waits for a background write already under way,
    # which would otherwise be cut off when Python stops its threads
    with write_lock:
        batch = []
        try:
            while True:
                batch.append(events.popleft())
        except IndexError:
            pass
        if not batch or not OUT:
            return
        try:
            with open(OUT, 'a', encoding='utf-8') as f:
                for i in range(0, len(batch), 2000):
                    f.write(json.dumps(batch[i:i + 2000], ensure_ascii=False, default=str) + '\n')
        except Exception:
            pass  # recording must never break the program being watched


def flusher():
    while True:
        time.sleep(0.06)
        flush()


def main():
    if len(sys.argv) < 2:
        print(__doc__.strip(), file=sys.stderr)
        sys.exit(2)
    as_module = sys.argv[1] == '-m'
    target = sys.argv[2] if as_module else sys.argv[1]
    sys.argv = sys.argv[2:] if as_module else sys.argv[1:]
    if not as_module:
        sys.path.insert(0, os.path.dirname(os.path.abspath(target)))

    # print() still prints, and also lands in the room it came from
    real_print = builtins.print

    def print_(*args, **kwargs):
        try:
            if kwargs.get('file') in (None, sys.stdout, sys.stderr):
                f = sys._getframe(1)
                c = 0
                while f is not None:
                    st = frames.get(id(f))
                    if st is not None:
                        c = st['c'] if st['c'] > 0 else st['parent']
                        break
                    f = f.f_back
                text = (kwargs.get('sep') or ' ').join(str(a) for a in args)
                push({'k': 'log', 'c': c, 'text': text if len(text) <= 500 else text[:500] + '…', 'level': 'error' if kwargs.get('file') is sys.stderr else 'log'})
        except Exception:
            pass
        real_print(*args, **kwargs)

    builtins.print = print_
    threading.Thread(target=flusher, daemon=True).start()
    atexit.register(flush)

    hook = sys.excepthook

    def excepthook(t, e, tb):
        if not getattr(e, '__inside__', False):
            push({'k': 'err', 'c': 0, 'error': preview(e)})
        hook(t, e, tb)

    sys.excepthook = excepthook
    threading.settrace(global_trace)
    sys.settrace(global_trace)
    try:
        if as_module:
            runpy.run_module(target, run_name='__main__', alter_sys=True)
        else:
            runpy.run_path(target, run_name='__main__')
    except SystemExit:
        raise
    except BaseException as e:
        sys.settrace(None)
        threading.settrace(None)
        if not getattr(e, '__inside__', False):
            push({'k': 'err', 'c': 0, 'error': preview(e)})
        # print the traceback the way plain Python would, without Inside's own frames on top
        tb = e.__traceback__
        while tb is not None and (os.path.realpath(tb.tb_frame.f_code.co_filename) == SELF or 'runpy' in tb.tb_frame.f_code.co_filename):
            tb = tb.tb_next
        import traceback
        traceback.print_exception(type(e), e, tb)
        sys.exit(1)
    finally:
        sys.settrace(None)
        threading.settrace(None)


if __name__ == '__main__':
    main()

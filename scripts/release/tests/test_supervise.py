#!/usr/bin/env python3
"""Tests how supervise.py tells stuck from slow, on a made-up clock, so no result depends on this machine's speed.

  test_supervise.py --list     prints the case names
  test_supervise.py CASE       runs one; exit status 0 when it passes

Each case runs the real Supervisor loop on a real child. Only the clock, and mostly the CPU readings, are made up.
"""
import contextlib
import importlib.util
import io
import os
import subprocess
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('supervise', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'supervise.py'))
supervise = importlib.util.module_from_spec(spec)
spec.loader.exec_module(supervise)

WINDOW = 10  # the no-progress window, in steps of the made-up clock
IDLE_CHILD = ['sleep', 'infinity']


def check(condition, message):
    if not condition:
        sys.exit('FAILED: ' + message)


class Clock:
    """Moves one step per reading. At its last step it asks the supervisor to stop, then stands still."""

    def __init__(self, last):
        self.now, self.last, self.supervisor = -1, last, None

    def __call__(self):
        self.now = min(self.now + 1, self.last)
        if self.now == self.last:
            self.supervisor.request_stop()
        return self.now


def run(last, sampler, service=False):
    """(exit status, what was reported) of an idle child, with the clock running to step LAST."""
    supervise.POLL = 0  # nothing to wait for: the clock moves by itself
    clock = Clock(last)
    clock.supervisor = supervise.Supervisor('child', '', service, IDLE_CHILD, stall=WINDOW, clock=clock, sampler=sampler)
    said = io.StringIO()
    with contextlib.redirect_stderr(said):
        status = clock.supervisor.run()
    return status, said.getvalue()


def no_cpu_use():
    return {1: 5}


def growing_cpu_use():
    readings = iter(range(10 ** 9))
    return lambda: {1: next(readings)}


def output_is_progress():
    """The child prints a line just before each window would end, for five windows."""
    read_end, write_end = os.pipe()
    os.dup2(read_end, 0)  # the child's input

    class LineClock:
        now, line, supervisor = 0, 0, None

        def __call__(self):
            # Moves only once the last line has come through, however long that takes.
            if self.line == 0 or b'line %d\n' % self.line in self.supervisor.tail:
                self.line += 1
                if self.line > 1:
                    self.now += WINDOW - 1
                if self.line <= 6:
                    os.write(write_end, b'line %d\n' % self.line)
                elif self.line == 7:
                    os.close(write_end)  # the child ends by itself
            return self.now

    clock = LineClock()
    clock.supervisor = supervisor = supervise.Supervisor('child', '', False, ['cat'], stall=WINDOW, clock=clock, sampler=no_cpu_use)
    # The constructor does not read the clock, so the first reading is the loop's.
    status = supervisor.run()
    check(status == 0, f'exit status {status}, not the child\'s own 0')
    check(clock.now >= 5 * (WINDOW - 1), 'the clock did not pass several windows')


def cpu_use_is_progress():
    status, said = run(5 * WINDOW, growing_cpu_use())
    check((status, said) == (0, ''), f'{status}: {said}')


def real_cpu_use_is_read():
    """The child says when it has used CPU by its own count; the reading from /proc must show it."""
    code = 'import os, sys\nwhile sum(os.times()[:2]) < 0.2: pass\nprint("used", flush=True)\nsys.stdin.read()'
    child = subprocess.Popen([sys.executable, '-c', code], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    check(child.stdout.readline() == b'used\n', 'the child failed')
    ticks = supervise.cpu_use().get(child.pid)
    child.stdin.close()
    child.wait()
    check(ticks is not None and ticks >= 0.1 * os.sysconf('SC_CLK_TCK'), f'read {ticks} ticks')


def unreadable_cpu_use_is_not_stuck():
    status, said = run(5 * WINDOW, dict)
    check((status, said) == (0, ''), f'{status}: {said}')


def stuck_after_one_whole_window():
    # The first reading, at step 1, is what later ones are compared with; the window runs from there.
    status, said = run(WINDOW, no_cpu_use)
    check((status, said) == (0, ''), f'called stuck too early: {status}: {said}')
    status, said = run(WINDOW + 1, no_cpu_use)
    check(status == supervise.STUCK, f'exit status {status}')
    check(f'child: no output and no CPU use for {WINDOW} seconds' in said, said)
    check('(sleep)' in said, 'the report does not name the process: ' + said)


def only_cpu_use_gives_one_notice():
    status, said = run(6 * WINDOW - 1, growing_cpu_use())
    check((status, said) == (0, ''), f'noticed too early: {status}: {said}')
    status, said = run(12 * WINDOW - 1, growing_cpu_use())
    check(status == 0, f'exit status {status}')
    check(said.count('maybe stuck: only CPU use') == 1 and said.count('\n') == 1, said)


def idle_service_is_never_stuck():
    status, said = run(20 * WINDOW, no_cpu_use, service=True)
    check((status, said) == (0, ''), f'{status}: {said}')


CASES = {case.__name__: case for case in (
    output_is_progress, cpu_use_is_progress, real_cpu_use_is_read, unreadable_cpu_use_is_not_stuck,
    stuck_after_one_whole_window, only_cpu_use_gives_one_notice, idle_service_is_never_stuck)}

if __name__ == '__main__':
    if sys.argv[1:] == ['--list']:
        print('\n'.join(CASES))
    elif len(sys.argv) == 2 and sys.argv[1] in CASES:
        CASES[sys.argv[1]]()
    else:
        sys.exit('usage: test_supervise.py --list | CASE')

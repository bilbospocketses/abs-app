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


def run(last, sampler, service=False, ready=None):
    """(exit status, what was reported) of an idle child, with the clock running to step LAST."""
    supervise.POLL = 0  # nothing to wait for: the clock moves by itself
    clock = Clock(last)
    clock.supervisor = supervise.Supervisor('child', '', service, IDLE_CHILD, stall=WINDOW, clock=clock, sampler=sampler, ready=ready)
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


def service_must_get_ready():
    status, said = run(20 * WINDOW, no_cpu_use, ready=lambda: False)
    check(status == supervise.STUCK and 'no output and no CPU use' in said, f'never ready: {status}: {said}')
    asked = iter(range(10 ** 9))
    status, said = run(20 * WINDOW, no_cpu_use, ready=lambda: next(asked) >= WINDOW // 2)
    check((status, said) == (0, ''), f'ready in time, then idle: {status}: {said}')


def no_child_left():
    try:
        os.waitpid(-1, os.WNOHANG)
    except ChildProcessError:
        return True
    return False


def child_ends_when_the_supervisor_fails():
    """Whatever breaks, the child must not outlive its supervisor."""
    def broken():
        raise ValueError('made-up fault')

    status, said = run(20 * WINDOW, broken)
    check(status == supervise.FAILED, f'exit status {status}')
    check('made-up fault' in said, said)
    check(no_child_left(), 'the child is still there')
    supervisor = supervise.Supervisor('child', '', False, IDLE_CHILD, stall=WINDOW)
    supervisor.selector.register = lambda *_: broken()  # fails right after the child has started
    with contextlib.redirect_stderr(io.StringIO()):
        status = supervisor.run()
    check(status == supervise.FAILED and no_child_left(), f'failed at the start: {status}')


def unreadable_process_entries_are_skipped():
    child = subprocess.Popen(IDLE_CHILD)
    names, real_open = os.listdir, open
    supervise.os.listdir = lambda path: names(path) + ['999999991', '999999992']
    supervise.open = lambda path, **options: (
        io.StringIO('') if '999999991' in path else io.StringIO('1 (cut) S') if '999999992' in path else real_open(path, **options))
    try:
        found = supervise.descendants()
    finally:
        supervise.os.listdir = names
        del supervise.open
        child.kill()
        child.wait()
    check(child.pid in found, 'the healthy child is missing')


def unwritable_record_does_not_save_the_child():
    supervise.POLL = 0
    clock = Clock(WINDOW + 1)
    clock.supervisor = supervise.Supervisor('child', '/nonexistent/record', False, IDLE_CHILD, stall=WINDOW, clock=clock, sampler=no_cpu_use)
    said = io.StringIO()
    with contextlib.redirect_stderr(said):
        status = clock.supervisor.run()
    check(status == supervise.STUCK and no_child_left(), f'{status}: {said.getvalue()}')
    check('/nonexistent/record' in said.getvalue(), 'nobody hears that the record is missing')


def unproven_end_is_reported():
    """The kernel never reports the end, until both waits are over on the made-up clock."""
    supervise.POLL = 0
    supervise.USUAL_WINDOW = 2 * WINDOW  # on the made-up clock
    clock = Clock(10 ** 6)
    supervisor = clock.supervisor = supervise.Supervisor('child', '', False, IDLE_CHILD, stall=WINDOW, clock=clock, sampler=no_cpu_use)
    supervisor.reap = lambda: None
    supervisor.request_stop()
    said = io.StringIO()
    with contextlib.redirect_stderr(said):
        status = supervisor.run()
    del supervisor.reap
    os.waitpid(supervisor.child.pid, 0)
    check(status == supervise.NOT_PROVEN, f'exit status {status}')
    check('still running after the kill, end not proven' in said.getvalue(), said.getvalue())


CASES = {case.__name__: case for case in (
    output_is_progress, cpu_use_is_progress, real_cpu_use_is_read, unreadable_cpu_use_is_not_stuck,
    stuck_after_one_whole_window, only_cpu_use_gives_one_notice, idle_service_is_never_stuck,
    service_must_get_ready, child_ends_when_the_supervisor_fails, unreadable_process_entries_are_skipped,
    unwritable_record_does_not_save_the_child, unproven_end_is_reported)}

if __name__ == '__main__':
    if sys.argv[1:] == ['--list']:
        print('\n'.join(CASES))
    elif len(sys.argv) == 2 and sys.argv[1] in CASES:
        CASES[sys.argv[1]]()
    else:
        sys.exit('usage: test_supervise.py --list | CASE')

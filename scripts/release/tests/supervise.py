#!/usr/bin/env python3
"""Runs an outside program (emulator, adb, ...), ends it if it gets stuck, and proves that it ended.

  supervise.py --label TEXT [--record FILE] [--service | --service-port PORT] -- COMMAND...

Stuck means: for RELEASE_STALL_SECONDS (default 300) no output and no CPU use, by the program or anything it
started. Slow work is never cut off; long silent work only gets a notice. With --service the program may also be
idle, and runs until this script gets SIGTERM. With --service-port that holds once the port on this machine answers;
until then the program must make progress like any other.

Everything the program starts stays a descendant of this script, even when it detaches itself, so each end is
confirmed by the kernel (waitpid), not guessed from a process list. Exit status: the program's own; 0 after a
requested end; 124 when it was stuck; 125 when its end could not be proven; 126 when this script itself failed, after
it ended the program. The last three are also written to --record.

For tests: RELEASE_STALL_LABEL limits RELEASE_STALL_SECONDS to the program with that label, and RELEASE_STOP_SECONDS
(default 300) is how long a program that was asked to end may take before it is forced.
"""
import contextlib
import ctypes
import os
import selectors
import signal
import socket
import subprocess
import sys
import time

STUCK, NOT_PROVEN, FAILED = 124, 125, 126
PR_SET_CHILD_SUBREAPER = 36
POLL = 0.1
USUAL_WINDOW = 300.0  # seconds


def fail(message):
    print('supervise.py: ' + message, file=sys.stderr)
    sys.exit(2)


def arguments(argv):
    label, record, service, ready = '', '', False, None
    while argv and argv[0] != '--':
        option = argv.pop(0)
        if option == '--service':
            service = True
        elif option == '--service-port' and argv and argv[0].isdigit():
            port = int(argv.pop(0))
            ready = lambda: port_answers(port)
        elif option in ('--label', '--record') and argv:
            value = argv.pop(0)
            label, record = (value, record) if option == '--label' else (label, value)
        else:
            fail('unknown option ' + option)
    if not label or len(argv) < 2:
        fail('usage: supervise.py --label TEXT [--record FILE] [--service | --service-port PORT] -- COMMAND...')
    return label, record, service, argv[1:], ready


def port_answers(port):
    with socket.socket() as probe:
        return probe.connect_ex(('127.0.0.1', port)) == 0


def descendants():
    """{pid: (parent, state, CPU ticks, command)} of every process below this one that can be read."""
    table = {}
    for name in os.listdir('/proc'):
        if name.isdigit():
            try:
                with open(f'/proc/{name}/stat', encoding='utf-8', errors='replace') as f:
                    text = f.read()
                fields = text[text.rindex(')') + 2:].split()
                ticks = sum(int(fields[i]) for i in range(11, 15))
                table[int(name)] = (int(fields[1]), fields[0], ticks, text[text.index('('):text.rindex(')') + 1])
            except (OSError, ValueError, IndexError):
                continue  # it ended meanwhile, or its entry was cut short
    found, parents = {}, {os.getpid()}
    while parents:
        level = {pid: row for pid, row in table.items() if row[0] in parents and pid not in found}
        found.update(level)
        parents = set(level)
    return found


def cpu_use():
    """{pid: CPU ticks} of everything below this process. Empty means unknown."""
    return {pid: row[2] for pid, row in descendants().items()}


def stall_window(label):
    if os.environ.get('RELEASE_STALL_LABEL', label) != label:
        return USUAL_WINDOW
    return float(os.environ.get('RELEASE_STALL_SECONDS', USUAL_WINDOW))


class Supervisor:
    def __init__(self, label, record, service, command, ready=None, stall=None, clock=time.monotonic, sampler=cpu_use):
        self.label, self.record, self.service = label, record, service
        self.stall = stall_window(label) if stall is None else stall
        self.stop_wait = float(os.environ.get('RELEASE_STOP_SECONDS', USUAL_WINDOW))
        self.clock, self.sampler, self.ready, self.command = clock, sampler, ready, command
        self.child = None
        self.status = None  # the program's own exit status, once the kernel has given it
        self.all_ended = False
        self.stop_requested = False
        self.tail = b''
        for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(number, self.request_stop)
        if ctypes.CDLL(None, use_errno=True).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
            fail('the kernel does not let this script hold detached processes')
        self.selector = selectors.DefaultSelector()

    def start(self):
        try:
            self.child = subprocess.Popen(self.command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        except OSError as error:
            fail(f'cannot start {self.command[0]}: {error.strerror}')

    def attach(self):
        for pipe, target in ((self.child.stdout, 1), (self.child.stderr, 2)):
            os.set_blocking(pipe.fileno(), False)
            self.selector.register(pipe, selectors.EVENT_READ, target)

    def request_stop(self, *_):
        self.stop_requested = True

    def forward(self, wait):
        """Passes output on. True when there was some."""
        seen = False
        for key, _ in self.selector.select(wait):
            try:
                data = os.read(key.fd, 65536)
            except BlockingIOError:
                continue  # nothing there after all
            if not data:
                self.selector.unregister(key.fileobj)
                continue
            seen = True
            self.tail = (self.tail + data)[-1500:]
            try:
                while data:
                    data = data[os.write(key.data, data):]
            except OSError:
                pass  # the reader has what it wants, or the log is full; the program is still watched to its end
        return seen

    def reap(self):
        """Collects every process the kernel reports as ended."""
        while not self.all_ended:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                self.all_ended = True
                return
            if pid == 0:
                return
            if pid == self.child.pid:
                self.status = self.child.returncode = os.waitstatus_to_exitcode(status)

    def report(self, reason):
        try:
            tree = '\n'.join(f'    {pid} (parent {row[0]}) {row[1]} {row[3]}' for pid, row in descendants().items())
        except Exception as error:
            tree = f'    unknown: {error!r}'
        text = f'{self.label}: {reason}\n  processes:\n{tree or "    none"}\n  last output:\n'
        text += ''.join(f'    {line}\n' for line in self.tail.decode(errors='replace').splitlines()[-10:])
        if self.record:
            try:
                with open(self.record, 'a', encoding='utf-8') as f:
                    f.write(text)
            except OSError as error:
                text += f'  not recorded: {error}\n'
        with contextlib.suppress(OSError):
            print(text, file=sys.stderr, end='', flush=True)

    def tell(self, number, told):
        """Sends the signal to everything below this process that has not had it yet."""
        try:
            pids = set(descendants())
        except Exception:
            pids = set()
        for pid in (pids | {self.child.pid}) - told:  # also reaches what is started in the meantime
            told.add(pid)
            # The child itself is not collected yet while its status is missing, so its number is still its own.
            if pid in pids or self.status is None:
                with contextlib.suppress(OSError):  # it ended meanwhile, or may not be signaled: the wait decides
                    os.kill(pid, number)

    def end_everything(self):
        """Asks, then forces. The program is already done or stuck here, so CPU use no longer buys it time.
        The wait for the kernel's proof after the kill is always the usual one: shortened, it could be wrong."""
        for number, wait in ((signal.SIGTERM, self.stop_wait), (signal.SIGKILL, USUAL_WINDOW)):
            deadline = self.clock() + wait
            told = set()
            while True:
                self.reap()
                if self.all_ended:
                    return True
                if self.clock() >= deadline:
                    break
                self.tell(number, told)
                with contextlib.suppress(Exception):  # losing output must not stop this
                    self.forward(POLL)
        self.report('still running after the kill, end not proven')
        return False

    def watch(self):
        """Until the program has ended, was asked to end, or is stuck. True when it is stuck."""
        last_output = last_progress = last_notice = self.clock()
        usage, next_sample = None, 0.0
        while self.status is None and not self.stop_requested:
            now = self.clock()
            if self.forward(POLL):
                last_output = last_progress = last_notice = now
            if now >= next_sample:
                next_sample = now + min(1.0, self.stall / 4)
                if self.ready and self.ready():
                    self.service, self.ready = True, None
                sample = self.sampler()
                # An empty sample is unknown, not zero: never evidence that the program is stuck.
                if not sample or sample != usage:
                    usage, last_progress = sample, now
            self.reap()
            if self.service or self.status is not None:
                continue
            if now - last_progress >= self.stall:
                self.report(f'no output and no CPU use for {self.stall:g} seconds')
                return True
            if now - last_notice >= 6 * self.stall:
                last_notice = now
                print(f'{self.label}: maybe stuck: only CPU use, no output for {now - last_output:.0f} seconds',
                      file=sys.stderr, flush=True)
        return False

    def run(self):
        self.start()
        stuck = failed = False
        try:
            self.attach()
            stuck = self.watch()
        except BaseException as error:  # whatever it is, the program must not outlive this script
            failed = True
            self.report(f'supervise.py failed: {error!r}')
        ended = self.end_everything()
        with contextlib.suppress(Exception):
            while self.forward(0):
                pass
        if not ended:
            return NOT_PROVEN
        if failed:
            return FAILED
        if stuck:
            return STUCK
        if self.status is None or self.stop_requested:
            return 0
        return self.status if self.status >= 0 else 128 - self.status


if __name__ == '__main__':
    code = Supervisor(*arguments(sys.argv[1:])).run()
    sys.stdout.flush()
    os._exit(code)  # no interpreter clean-up that could wait for anything

"""Bound the packaged Mac update test and identify every fixture consumer."""
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path


def log(*fields):
    print("Update check", round(time.monotonic(), 3), *fields, flush=True)


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def run():
    if sys.platform != 'darwin' or os.environ.get('GITHUB_ACTIONS') != 'true':
        raise SystemExit('Disposable Mac runner required')
    binary, payload, output, scenario = sys.argv[1:]
    data = Path(payload).parent
    owner = str(uuid.uuid4())
    trace = data / ('probe-' + owner)
    ticket = data / ('handoff-' + owner)
    env = dict(os.environ, CONCENTUS_TEST_OWNER=owner)
    # The child waits on stdin until its PID-specific file is ready. exec keeps
    # this PID across the launch. A restored app cannot pick up another ticket.
    launcher = "import os,sys; assert sys.stdin.readline()=='GO\\n'; os.execl(sys.argv[1],sys.argv[1],'--desktop-update-smoke')"
    processes = data / 'probe-processes'
    processes.write_text('')
    start = time.monotonic()
    with open(output, 'wb') as out:
        app = subprocess.Popen([sys.executable, '-c', launcher, binary], env=env,
                               stdout=out, stdin=subprocess.PIPE)
        ticket = Path(str(ticket) + '-' + str(app.pid))
        try:
            Path(payload).rename(ticket)
            log(scenario, 'launched', app.pid)
            app.communicate(b'GO\n', timeout=260)
        except BaseException:
            log(scenario, 'failed or timed out', app.poll(), 'ticket present', ticket.exists())
            if app.poll() is None:
                app.kill()
                app.wait(timeout=5)
            raise
    text = Path(output).read_text()
    print(text, end='', flush=True)
    if app.returncode or ticket.exists() or not trace.exists():
        raise SystemExit(f'{scenario}: handoff incomplete (exit {app.returncode})')
    claims = trace.read_text().splitlines()
    if len(claims) != 1:
        raise SystemExit('Expected one consumer')
    parent, service = map(int, claims[0].split())
    if parent != app.pid:
        raise SystemExit('The wrong process claimed the update')
    deadline = time.monotonic() + 12
    pairs = [tuple(map(int, row.split())) for row in processes.read_text().splitlines()]
    receipts = list(data.glob('probe-child-*'))
    if scenario == 'upgrade' and len(receipts) != 1:
        raise SystemExit('Missing upgraded app process evidence')
    for item in receipts:
        pairs.append(tuple(map(int, item.read_text().split())))
        item.unlink()
    if (parent, service) not in pairs or (scenario == 'rollback' and len(pairs) < 2):
        raise SystemExit('Missing service lifecycle evidence')
    for pid in {pid for pair in pairs for pid in pair}:
        while alive(pid) and time.monotonic() < deadline:
            time.sleep(.05)
        if alive(pid):
            raise SystemExit(f'Process {pid} remained alive after the app exited')
    log(scenario, 'all fixture processes gone', pairs)
    processes.unlink()
    log(scenario, 'consumer', service, 'exited, elapsed', round(time.monotonic()-start, 3))
    trace.unlink()


if __name__ == '__main__':
    run()

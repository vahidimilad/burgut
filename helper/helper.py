#!/usr/bin/env python3
"""Burgut helper: runs on a server, tells Burgut how it is, and does only what this server allows.

It calls Burgut; nothing can call it, and it opens no port. It reports how the server is. Only when the owner of
this server allowed it with "burgut-helper allow", it also reads and searches the logs of Docker services (logs),
restarts a Docker service (restart), sends the errors it finds in the logs, with personal details hidden (errors), puts
apps online and takes care of their backups and timed jobs (publish), and opens a command window for an owner (shell).
Burgut cannot change this file or its settings. It is replaced only by "burgut-helper update", which takes it from a
release on GitHub and checks it there, never from Burgut: a Burgut in the wrong hands cannot get more than this server
allows. Only the first install ("curl .../helper/install.sh | sudo bash") trusts the Burgut it comes from.
Needs only Python 3.9 or newer, and openssl for backups.
"""
import ast
import base64
import codecs
import collections
import gzip
import hashlib
import hmac
import http.client
import ipaddress
import io
import json
import os
import queue
import re
import select
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

VERSION = '0.6.0'
REPO = os.environ.get('BURGUT_REPO', 'vahidimilad/burgut')  # where releases come from
GUARD = os.environ.get('BURGUT_GUARD', '/run/burgut-guard')  # written every minute by burgut-guard.service when the firewall rules are in place
CONFIG = os.environ.get('BURGUT_CONFIG', '/etc/burgut/helper.json')
DOCKER = os.environ.get('BURGUT_DOCKER', '/var/run/docker.sock')
STATE = os.environ.get('BURGUT_STATE', '/var/lib/burgut')  # what is published here
CAN = ('logs', 'restart', 'errors', 'publish', 'shell')
NEEDS = {'logs': 'logs', 'search': 'logs', 'restart': 'restart', 'deploy': 'publish', 'undeploy': 'publish', 'backup': 'publish', 'job': 'publish', 'shell': 'shell'}  # what each task must be allowed
NAME = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}')
REPORT_S, LOG_LINES, LOG_BYTES = 60, 300, 200_000
SEARCH_LINES, SEARCH_S, MORE = 500, 30, 6


# ---- Settings ----

def load():
    with open(CONFIG, encoding='utf8') as f:
        return json.load(f)


def save(config):
    os.makedirs(os.path.dirname(CONFIG), mode=0o700, exist_ok=True)
    new = CONFIG + '.new'
    with os.fdopen(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf8') as f:
        json.dump(config, f, indent=2)
        f.write('\n')
    os.replace(new, CONFIG)


def clean_url(text):
    u = urllib.parse.urlsplit(text)
    if not (u.scheme == 'https' or (u.scheme == 'http' and u.hostname in ('localhost', '127.0.0.1'))) or not u.hostname or u.username:
        raise SystemExit('The address must start with https://')
    return f'{u.scheme}://{u.netloc}'


# ---- Talking to Burgut ----

class NoRedirect(urllib.request.HTTPRedirectHandler):
    """The key goes to the one address in the settings and nowhere else."""
    def redirect_request(self, *args):
        return None


WEB = urllib.request.build_opener(NoRedirect)


def post(url, path, body, key=None, timeout=30):
    headers = {'Content-Type': 'application/json', 'User-Agent': 'burgut-helper'}
    if key:
        headers['Authorization'] = 'Bearer ' + key
    req = urllib.request.Request(url + path, json.dumps(body).encode(), headers, method='POST')
    with WEB.open(req, timeout=timeout) as r:
        return json.loads(r.read(100_000))


# ---- Docker ----

class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, timeout, path=None):
        super().__init__('localhost', timeout=timeout)
        self.path = path or DOCKER

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class Refused(RuntimeError):
    """Docker said no."""
    def __init__(self, status, data=b''):
        try:
            said = str(json.loads(data)['message'])[:300]
        except (ValueError, KeyError, TypeError):
            said = ''
        super().__init__(f'Docker answered {status}' + (f': {said}' if said else ''))
        self.status = status


def docker(method, path, timeout=10, most=8_000_000, body=None):
    c = UnixHTTP(timeout)
    try:
        c.request(method, path, None if body is None else json.dumps(body), {} if body is None else {'Content-Type': 'application/json'})
        r = c.getresponse()
        data = r.read(most)
        if r.status >= 400:
            raise Refused(r.status, data)
        return data
    finally:
        c.close()


def label(text):
    """Asks Docker only for what carries this label."""
    return 'filters=' + urllib.parse.quote(json.dumps({'label': [text]}))


def epoch(text):
    """Docker's times look like 2026-12-20T05:37:43.123456789Z."""
    m = re.match(r'(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)', text or '')
    if not m or m.group(1) == '0001':
        return 0
    import calendar
    return calendar.timegm(tuple(int(x) for x in m.groups()) + (0, 0, 0)) * 1000


def names():
    """container → what it belongs to: its app, or itself. The copies of an app get new names with every release."""
    all_names = {c['Names'][0].lstrip('/'): c.get('Labels') for c in json.loads(docker('GET', '/containers/json?all=1')) if c.get('Names')}
    return {name: app_of(name, labels) or name for name, labels in all_names.items()}


def app_of(name, labels):
    """The app a container belongs to. An image can bring labels of its own, so the name, which only we choose, must fit."""
    app, release = ((labels or {}).get(k) or '' for k in (APP, RELEASE))
    return app if SLUG.fullmatch(app) and re.fullmatch(r'[0-9]{1,10}', release) and re.fullmatch(f'vd-{app}-{release}-[0-9]+', name) else None


last_cpu, last_net, events_at = {}, {}, int(time.time())


def killed():
    """How often each container ran out of its memory since the last time. Docker starts it again at once, so its state does not tell."""
    global events_at
    until, found = int(time.time()), collections.Counter()
    if until > events_at:
        ask = urllib.parse.quote(json.dumps({'type': ['container'], 'event': ['oom']}))
        for row in docker('GET', f'/events?since={events_at}&until={until}&filters={ask}').splitlines():
            found[json.loads(row).get('Actor', {}).get('ID')] += 1
        events_at = until
    return found


def services():
    out, oom = [], killed()
    for c in json.loads(docker('GET', '/containers/json?all=1'))[:200]:
        cid, name = c['Id'], c['Names'][0].lstrip('/') if c.get('Names') else ''
        try:
            info = json.loads(docker('GET', f'/containers/{cid}/json'))
        except RuntimeError:
            continue  # removed meanwhile
        state = info['State']
        s = {
            'name': name, 'image': info['Config']['Image'], 'state': state['Status'], 'health': (state.get('Health') or {}).get('Status', ''),
            'since': epoch(state['StartedAt'] if state['Status'] == 'running' else state.get('FinishedAt')), 'exit': state.get('ExitCode', 0),
            'keep': info['HostConfig'].get('RestartPolicy', {}).get('Name') in ('always', 'unless-stopped', 'on-failure'),
            'limit': info['HostConfig'].get('Memory') or 0, 'busy': 0, 'memory': 0, 'came': 0, 'went': 0, 'restarts': info.get('RestartCount', 0), 'oom': oom[cid],
        }
        labels = info['Config'].get('Labels') or {}
        if app_of(name, labels):
            s['app'], s['release'], s['image'] = labels[APP], int(labels[RELEASE]), labels.get(FROM) or s['image']
        if state['Status'] == 'running':
            try:
                x = json.loads(docker('GET', f'/containers/{cid}/stats?stream=false&one-shot=true'))
                mine, machine = x['cpu_stats']['cpu_usage']['total_usage'], x['cpu_stats'].get('system_cpu_usage') or 0
                before = last_cpu.get(cid)
                if before and machine > before[1]:
                    s['busy'] = max(0, (mine - before[0]) / (machine - before[1]))
                last_cpu[cid] = (mine, machine)
                m = x.get('memory_stats') or {}
                s['memory'] = max(0, m.get('usage', 0) - (m.get('stats') or {}).get('inactive_file', 0))
                cards, at = list((x.get('networks') or {}).values()), time.monotonic()
                net, was = [sum(n[k] for n in cards) for k in ('rx_bytes', 'tx_bytes')], last_net.get(cid)
                if was and at > was[1]:
                    s['came'], s['went'] = (max(0, (a - b) / (at - was[1])) for a, b in zip(net, was[0]))
                last_net[cid] = (net, at)
            except (RuntimeError, KeyError):
                pass
        out.append(s)
    for cid in set(last_cpu) - {c['Id'] for c in json.loads(docker('GET', '/containers/json?all=1'))}:
        last_cpu.pop(cid, None)
        last_net.pop(cid, None)
    return out


def stamp(seconds):
    """The way Docker writes times, so that they can be compared as text."""
    return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(seconds)) + f'.{int(seconds % 1 * 1e9):09d}Z'


def pieces(r):
    """Docker's answer as (output, bytes). Without a terminal each piece comes after 8 bytes that say how long it is."""
    head = r.read(8)
    if not (len(head) == 8 and head[0] <= 2 and head[1:4] == b'\0\0\0'):
        while head:
            yield 0, head
            head = r.read(65536)
        return
    while len(head) == 8:
        left = int.from_bytes(head[4:], 'big')
        while left > 0:
            part = r.read(min(left, 65536))
            if not part:
                return
            left -= len(part)
            yield head[0], part
        head = r.read(8)


def lines(name, since=None, until=None, tail='all', ends=None):
    """(time, text) of each line of a log, oldest first. It reads bit by bit, so a long log needs no memory."""
    ask = f'/containers/{name}/logs?stdout=1&stderr=1&timestamps=1&tail={tail}'
    ask += f'&since={since:.9f}' if since else ''
    ask += f'&until={until:.9f}' if until else ''
    c = UnixHTTP(10)
    try:
        c.request('GET', ask)
        r = c.getresponse()
        if r.status >= 400:
            raise RuntimeError(f'Docker answered {r.status}')
        rest = {}
        for kind, part in pieces(r):
            if ends and time.monotonic() > ends:
                raise TimeoutError
            *whole, last = (rest.get(kind, b'') + part).split(b'\n')
            rest[kind] = last[:100_000]
            for row in whole:
                at, _, text = row.decode('utf8', 'replace').partition(' ')
                yield at, text.rstrip('\r')
        for row in rest.values():
            if row:
                at, _, text = row.decode('utf8', 'replace').partition(' ')
                yield at, text
    finally:
        c.close()


def logs(name):
    return '\n'.join(f'{at} {text}' for at, text in lines(name, tail=LOG_LINES))[-LOG_BYTES:]


def search(word, service, since, until):
    """The newest lines with a word in them, from one service or all. Nothing is kept."""
    word, ends, early, found = word.lower(), time.monotonic() + SEARCH_S, False, []
    for name in sorted(n for n, of in names().items() if service in (None, n, of)):
        mine = collections.deque(maxlen=SEARCH_LINES + 1)
        try:
            for at, text in lines(name, since, until, ends=ends):
                if word in text.lower():
                    mine.append((at, name, text[:2000]))
        except TimeoutError:
            early = True
        except RuntimeError:
            pass  # this service keeps no log, or was removed meanwhile
        found.extend(mine)
    found.sort()
    out, size = [], 0
    for at, name, text in reversed(found[-SEARCH_LINES:]):
        size += len(text.encode()) + 60
        if size > LOG_BYTES:
            break
        out.append(f'{at} {name}: {text}')
    return json.dumps({'text': '\n'.join(reversed(out)), 'early': early, 'more': len(out) < len(found)})


# ---- Errors in the logs ----

BAD_LEVELS = ('error', 'err', 'fatal', 'critical', 'crit', 'panic', 'emerg', 'emergency', 'alert', 'severe')
FINE = re.compile(r'^.{0,60}?(\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING)\b|\[(trace|debug|info|notice|warn|warning)\])')
LEVEL = re.compile(r'\b(?:level|lvl|severity)=["\']?(\w+)')
NOT_ONE = re.compile(r'(?i)\b(0|no|without)\s+(errors?|failures?|failed|exceptions?)\b|\berrors?\s*[:=]\s*(0|null|none|false|\[\])(?=\W|$)')
BAD = re.compile(r'\b(ERROR|FATAL|CRITICAL|PANIC|SEVERE)\b|(?i:\b(error|fatal|panic|exception|crit|emerg)\b\s*[:\]])|\b\w+(Error|Exception)\b|^(?i:\W*(error|fatal|panic|unhandled|uncaught)\b)|(?i:\bfailed\b)|" 5\d\d ')


def wrong(text):
    """What an error line says, or None when the line is not about an error."""
    if text[:1] == '{':
        try:
            d = json.loads(text)
        except (ValueError, RecursionError):
            d = None
        level = next((d[k] for k in ('level', 'severity', 'lvl') if k in d), None) if isinstance(d, dict) else None
        if level is not None:
            if not (level >= 50 if isinstance(level, (int, float)) else str(level).lower() in BAD_LEVELS):
                return None
            said = []
            for k in ('msg', 'message', 'error', 'err'):
                v = d.get(k)
                v = ': '.join(str(v[x]) for x in ('type', 'name', 'message') if v.get(x)) if isinstance(v, dict) else str(v or '')
                if v and v not in said:
                    said.append(v)
            return ': '.join(said) or 'An error without words'
    text = text[:4000]
    level = LEVEL.search(text)
    if level:
        return text if level.group(1).lower() in BAD_LEVELS else None
    return text if BAD.search(text) and not FINE.search(text) and not NOT_ONE.search(text) else None


SECRET = r'[\w-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|session|signature)'
HIDE = [(re.compile(a), b) for a, b in (
    (r'://[^/\s@]+@', '://[hidden]@'),
    (r'(?i)\b((?:set-)?cookie|(?:proxy-)?authorization)(["\']?\s*[:=]).*', r'\1\2 [hidden]'),
    (r'(?i)\b(bearer|basic)\s+[\w.~+/=-]{6,}', r'\1 [hidden]'),
    (r'(?i)\b(' + SECRET + r'["\']?\s*[:=]\s*)("[^"]*"|\'[^\']*\'|[^\s,;&}]+)', r'\1[hidden]'),
    (r'\?[^\s"\'<>)]*=[^\s"\'<>)]*', '?[hidden]'),
    (r'[^\s@"\'<>=:,;()\[\]{}]+@[\w.-]*\w\.[A-Za-z]{2,}', '[email]'),
    (r'(?<![\w:])(?:[0-9a-fA-F]{0,4}:){3,7}[0-9a-fA-F]{0,4}(?![\w:])', '[ip]'),
    (r'\b\d{1,3}(?:\.\d{1,3}){3}\b', '[ip]'),
    (r'/(home|Users)/[^/\s:"\']+', r'/\1/[name]'),
    (r'\b[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d\b', '[postal code]'),
    (r'-?\d{1,3}\.\d{3,}', '[number]'),
    (r'(?<!\w)\+?\(?\d(?:[ ().-]{0,2}\d){6,}(?!\w)', '[number]'),
    (r'\d{6,}', '[number]'),
)]


def hide(text):
    """Takes out what can tell who somebody is or open a door. Names and free text cannot be recognised."""
    text = re.sub(r'[A-Za-z0-9_+=-]{20,}', lambda m: '[key]' if re.search(r'\d', m[0]) and re.search(r'[A-Za-z]', m[0]) else m[0], text[:1000])
    for what, instead in HIDE:
        text = what.sub(instead, text)
    return text


def shape(text):
    """The same for the same kind of error: without its numbers and quoted words."""
    text = re.sub(r'"[^"]*"|\'[^\']*\'|`[^`]*`', '"…"', text)
    return re.sub(r'\[(?:number|key|ip|email|hidden|postal code)\]|0x[0-9a-f]+|\b(?=[a-f]*\d)[0-9a-f]{8,}\b|\d+', '#', text)[:300]


class Errors:
    """Reads what the logs gained since the last time and groups the errors. They wait here until Burgut has them."""
    def __init__(self):
        self.since, self.found = time.time(), {}

    def stop(self):
        self.__init__()

    def scan(self):
        until, ends = time.time() - 1, time.monotonic() + 20
        a, b = stamp(self.since), stamp(until)
        for name, of in sorted(names().items()):
            if not NAME.fullmatch(name) or not NAME.fullmatch(of):
                continue
            try:
                self.read(of, ((at, text) for at, text in lines(name, self.since, until, 20_000, ends) if a <= at < b))
            except (RuntimeError, OSError):
                pass  # no log, removed meanwhile, or far too much in it
        self.since = until

    def read(self, service, rows):
        last, trace, seen = None, None, 0
        for at, text in rows:
            if trace is not None:  # Python says where first, and what last
                if text[:1].isspace() or not text:
                    trace.append(text)
                    del trace[:-MORE]
                    continue
                last, trace, where = None, None, trace[-MORE:]
                text = text if wrong(text) else 'Error: ' + text
            elif text.startswith('Traceback (most recent call last)'):
                trace = []
                continue
            elif last is not None and (text[:1].isspace() or text.startswith('Caused by')):
                if len(last) < MORE and text.strip():
                    last.append(hide(text)[:200])
                continue
            else:
                where = []
            said, last = wrong(text), None
            if not said or not said.strip():
                continue
            seen += 1
            if seen > 2000:
                return
            said = hide(said).strip()[:300]
            ms, key = epoch(at), (service, shape(said))
            e = self.found.get(key)
            if e:
                e['n'] += 1
                e['last'] = ms
            elif len(self.found) < 100:
                last = [hide(x)[:200] for x in where if x.strip()]
                self.found[key] = {'service': service, 'shape': key[1], 'text': said, 'more': last, 'n': 1, 'first': ms, 'last': ms}


# ---- The machine ----

def read(path):
    with open(path, encoding='utf8') as f:
        return f.read()


def cpu():
    n = [int(x) for x in read('/proc/stat').split('\n', 1)[0].split()[1:9]]
    return sum(n), n[3] + n[4]  # all, idle


def network():
    came = went = 0
    for row in read('/proc/net/dev').splitlines()[2:]:
        name, _, rest = row.partition(':')
        if not re.match(r'(lo|docker|veth|br-|vdn|virbr)', name.strip()):
            f = rest.split()
            came, went = came + int(f[0]), went + int(f[8])
    return came, went


class Machine:
    def __init__(self):
        self.cpu, self.net, self.at = cpu(), network(), time.monotonic()

    def look(self):
        now_cpu, now_net, at = cpu(), network(), time.monotonic()
        took, total = max(at - self.at, 0.001), now_cpu[0] - self.cpu[0]
        busy = 1 - (now_cpu[1] - self.cpu[1]) / total if total > 0 else 0
        came, went = (max(0, (a - b) / took) for a, b in zip(now_net, self.net))
        self.cpu, self.net, self.at = now_cpu, now_net, at
        mem = {k: int(v.split()[0]) * 1024 for k, v in (r.split(':', 1) for r in read('/proc/meminfo').splitlines())}
        disk = os.statvfs('/')
        try:
            system = re.search(r'^PRETTY_NAME="?([^"\n]*)', read('/etc/os-release'), re.M).group(1)
        except (OSError, AttributeError):
            system = 'Linux'
        return {
            'os': system, 'kernel': os.uname().release, 'cores': os.cpu_count() or 1, 'upSince': int((time.time() - float(read('/proc/uptime').split()[0])) * 1000),
            'busy': min(1, max(0, busy)), 'came': came, 'went': went,
            'memory': {'used': mem['MemTotal'] - mem['MemAvailable'], 'total': mem['MemTotal']},
            'disk': {'used': (disk.f_blocks - disk.f_bfree) * disk.f_frsize, 'total': (disk.f_blocks - disk.f_bfree + disk.f_bavail) * disk.f_frsize},
        }


def address(family, far):
    """The address this server uses on the internet. Nothing is sent: choosing the way out is enough."""
    try:
        with socket.socket(family, socket.SOCK_DGRAM) as s:
            s.connect((far, 53))
            return s.getsockname()[0]
    except OSError:
        return ''


def report(machine, config, errors, publisher):
    r = {'helper': VERSION, 'allow': [a for a in CAN if a in config.get('allow', [])], **machine.look(), 'docker': 'no', 'services': [],
         'doing': sorted(publisher.doing), 'care': publisher.results(),
         'ip': address(socket.AF_INET, '192.0.2.1'), 'ip6': address(socket.AF_INET6, '2001:db8::1')}
    if os.path.exists(DOCKER):
        try:
            r['services'], r['apps'], r['docker'] = services(), publisher.look(), 'yes'
        except (OSError, RuntimeError, ValueError, http.client.HTTPException):
            r['docker'] = 'failed'
    if 'publish' in r['allow']:
        r['guard'] = guard_state()
        if r['guard'] != 'ok':
            r['note'] = 'The firewall rules for apps are not in place, so this server starts no apps or jobs. Run there: sudo systemctl start burgut-guard'
    if 'errors' not in r['allow']:
        errors.stop()
    elif r['docker'] == 'yes':
        try:
            errors.scan()
        except (OSError, RuntimeError, ValueError, http.client.HTTPException):
            pass  # what was not read now is read next time
        r['errors'] = list(errors.found.values())
    return r


# ---- Publishing ----

APP, RELEASE, FROM, DOOR = 'burgut.app', 'burgut.release', 'burgut.image', 'burgut.door'
SLUG = re.compile(r'[a-z](?:[a-z0-9-]{0,28}[a-z0-9])?')
# How apps of one group reach each other. The web server is in all these networks, so no app may take a name it looks for:
# not Burgut's own, not a copy of another app, and nothing with a dot, such as an address on the internet.
ALIAS = re.compile(r'(?!(?i:vd-|burgut))[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}')
SETTING = re.compile(r'[A-Za-z_][A-Za-z0-9_.-]{0,127}')
DOMAIN = re.compile(r'(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])')
WORD = r'[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*'
IMAGE = re.compile(r'((?:[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,200}[a-zA-Z0-9])?(?::\d{1,5})?/)?' + WORD + '(?:/' + WORD + r')*)(?::(\w[\w.-]{0,127}))?')
DIGEST = re.compile(r'sha256:[0-9a-f]{64}')
FOLDER = re.compile(r'(?:/(?!\.{1,2}(?:/|$))[A-Za-z0-9._-]+){1,12}')
CHECK = re.compile(r'/[A-Za-z0-9._~/%?=&-]{0,200}')
# What most images need to start as root and go on as somebody else. Nothing that reaches outside the container.
CAPS = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'KILL', 'NET_BIND_SERVICE', 'SETGID', 'SETUID']
DOOR_IMAGE, OWN_DOOR, DECK_DOOR, SOCKET = 'caddy:2.11-alpine', 'burgut-door', 'burgut-caddy-1', 'unix//run/door/admin.sock'
DOOR_FILE = '{\n\tadmin ' + SOCKET + '\n\tmetrics {\n\t\tper_host\n\t}\n}\nimport /etc/caddy/sites/*.caddy\n'
READY_S, PULL_S = 120, 900
TIMES = ('0.005', '0.01', '0.025', '0.05', '0.1', '0.25', '0.5', '1', '2.5', '5', '10', '+Inf')
PORTS = ('80/tcp', '443/tcp', '443/udp')
# The web server counts each status apart, so an app that invents hundreds of them would fill its memory. Rare ones become the plain one of their kind.
USUAL = {200, 201, 202, 203, 204, 205, 206, 207, 300, 301, 302, 303, 304, 307, 308, 400, 401, 402, 403, 404, 405, 406, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417,
         422, 423, 424, 425, 426, 428, 429, 431, 451, 500, 501, 502, 503, 504, 505, 507, 508}
ODD = ''.join(f"\t\t@odd{k} status {' '.join(str(n) for n in range(k * 100, k * 100 + 100) if n not in USUAL)}{' 6xx 7xx 8xx 9xx' if k == 5 else ''}\n\t\treplace_status @odd{k} {to}\n"
              for k, to in ((2, 200), (3, 502), (4, 400), (5, 500)))


class Failed(Exception):
    """A step did not work, in words for the owner."""


def wanted(d):
    """What Burgut wants published: only what we know, and everything checked. There is no way to ask for folders of
    this server, its network, or more rights."""
    def need(ok, what):
        if not ok:
            raise ValueError(f'This cannot be published: {what}.')

    def words(v, pattern):
        return isinstance(v, str) and pattern.fullmatch(v) is not None

    def whole(v, low, high):
        return isinstance(v, int) and not isinstance(v, bool) and low <= v <= high

    def text(v, most):
        return isinstance(v, str) and len(v) <= most and '\0' not in v
    need(isinstance(d, dict), 'nothing was said')
    g = d.get
    need(words(g('app'), SLUG) and words(g('group'), SLUG) and words(g('alias'), ALIAS), 'the name')
    need(whole(g('release'), 1, 10 ** 9), 'the release')
    need(words(g('image'), IMAGE) and len(g('image')) <= 300, 'the image')
    need(g('digest') is None or words(g('digest'), DIGEST), 'the version of the image')
    need(whole(g('copies'), 0, 10), 'the number of copies')
    need(whole(g('port'), 0, 65535), 'the port')
    need(whole(g('memory'), 16, 1_000_000), 'the memory limit')
    need(isinstance(g('cpu'), (int, float)) and 0.05 <= g('cpu') <= 256, 'the processor limit')
    need(g('check') is None or words(g('check'), CHECK), 'the page to check')
    for k, most in (('domains', 20), ('env', 200), ('volumes', 10), ('command', 100)):
        need(isinstance(g(k), list) and len(g(k)) <= most, k)
    need(all(words(x, DOMAIN) for x in g('domains')), 'an address')
    need(all(text(x, 4000) for x in g('command')), 'the command')
    need(all(isinstance(e, list) and len(e) == 3 and words(e[0], SETTING) and text(e[1], 20_000) for e in g('env')), 'a setting')
    need(all(isinstance(v, list) and len(v) == 2 and words(v[0], SLUG) and words(v[1], FOLDER) for v in g('volumes')), 'a folder')
    need(not g('volumes') or g('copies') <= 1, 'several copies cannot share a folder')
    login = g('login')
    need(login is None or (isinstance(login, list) and len(login) == 2 and all(text(x, 5000) for x in login)), 'the registry login')
    back = g('restore')
    if back is not None:
        need(isinstance(back, dict) and words(back.get('name'), COPY) and g('volumes') and g('copies') == 1, 'the backup')
        back = {**wanted_copy({**back, 'app': g('app'), 'drop': []}), 'name': back['name']}
    return {'restore': back, **{k: g(k) for k in ('app', 'group', 'alias', 'release', 'image', 'digest', 'copies', 'port', 'memory', 'cpu', 'check', 'domains', 'env', 'volumes', 'command', 'login')}}


def write(path, text):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    with os.fdopen(os.open(path + '.new', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf8') as f:
        f.write(text)
    os.replace(path + '.new', path)


def drop(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def app_file(app):
    return f'{STATE}/apps/{app}.json'


def kept_file(app):
    """Which volumes an app had that was removed without its files."""
    return f'{STATE}/kept/{app}.json'


def site_file(app):
    return f'{STATE}/sites/{app}.caddy'


def published():
    """app → {release, group, domains, copies, digest, images, next}. `next` is there while a release is on its way."""
    out = {}
    try:
        files = sorted(os.listdir(f'{STATE}/apps'))
    except FileNotFoundError:
        return out
    for name in files:
        if name.endswith('.json'):
            out[name[:-5]] = json.loads(read(f'{STATE}/apps/{name}'))
    return out


def containers(text):
    return json.loads(docker('GET', f'/containers/json?all=1&{label(text)}'))


def of_app(app):
    return [c for c in containers(f'{APP}={app}') if app_of(c['Names'][0].lstrip('/'), c['Labels']) == app]


def stop(cid):
    try:
        docker('POST', f'/containers/{cid}/stop?t=10', timeout=40)
    except Refused as err:
        if err.status != 404:
            raise


def remove(cid):
    try:
        docker('DELETE', f'/containers/{cid}?force=1&v=1', timeout=40)
    except Refused as err:
        if err.status not in (404, 409):
            raise


def image_of(ref):
    try:
        return json.loads(docker('GET', f'/images/{ref}/json'))
    except Refused as err:
        if err.status == 404:
            return None
        raise


def pull(d):
    """Gets the image and returns what Docker knows about it. An earlier release is named by its digest, so it is exactly that one."""
    repo, tag = IMAGE.fullmatch(d['image']).groups()
    if d['digest']:
        have = image_of(f"{repo}@{d['digest']}") or image_of(d['digest'])
        if have:
            return have
    there = {x['Id'] for x in json.loads(docker('GET', '/images/json?all=1'))}
    disk = os.statvfs('/')
    if disk.f_bavail * disk.f_frsize < 500_000_000:
        raise Failed('The disk of the server is nearly full.')
    headers = {}
    if d['login']:
        host = repo.split('/')[0] if '/' in repo else ''
        host = host if re.search(r'[.:]|^localhost$', host) else 'https://index.docker.io/v1/'
        headers['X-Registry-Auth'] = base64.urlsafe_b64encode(json.dumps({'username': d['login'][0], 'password': d['login'][1], 'serveraddress': host}).encode()).decode()
    version = d['digest'] or tag or 'latest'
    said, c, ends = '', UnixHTTP(120), time.monotonic() + PULL_S
    try:
        c.request('POST', '/images/create?' + urllib.parse.urlencode({'fromImage': repo, 'tag': version}), headers=headers)
        r = c.getresponse()
        if r.status >= 400:
            said = str(Refused(r.status, r.read(100_000)))
        else:
            for row in r:  # Docker tells its progress, and also a failure, line by line
                if row.strip():
                    said = json.loads(row).get('error') or said
                if time.monotonic() > ends:
                    raise Failed('Getting the image took longer than 15 minutes.')
    finally:
        c.close()
    have = image_of(f"{repo}{'@' if d['digest'] else ':'}{version}")
    if said:
        # An image built or loaded on the server itself is in no registry. Any other failure must not quietly start an old copy.
        if have and not d['login'] and re.search(r'not found|does not exist|access denied', said) and 'unauthorized' not in said:
            return have
        raise Failed(f'The image could not be fetched. {said[:300]}')
    if not have:
        raise Failed('The image could not be fetched.')
    return {**have, 'ours': have['Id'] not in there}


def drop_image(cid, repo, tag):
    """Takes away an image we fetched, and only the names we gave it. Whatever somebody else named too stays."""
    have = image_of(cid)
    if have and tag and any(same_name(x, f'{repo}:{tag}') for x in have.get('RepoTags') or []):
        docker('DELETE', f'/images/{repo}:{tag}', timeout=60)
        have = image_of(cid)
    if have and not have.get('RepoTags'):
        for ref in have.get('RepoDigests') or []:
            if same_name(ref.split('@')[0], repo):
                docker('DELETE', f'/images/{ref}', timeout=60)


def same_name(a, b):
    """nginx and docker.io/library/nginx are the same."""
    return re.sub(r'^(docker\.io/)?(library/)?', '', a) == re.sub(r'^(docker\.io/)?(library/)?', '', b)


def digest_of(image, repo):
    """The name of exactly this image: in its registry, or on this server when it is in none."""
    for x in image.get('RepoDigests') or []:
        name, _, digest = x.partition('@')
        if same_name(name, repo) and DIGEST.fullmatch(digest):
            return digest
    return image['Id']


def port_of(d, image):
    if d['port'] or not (d['domains'] or d['check']):
        return d['port']
    has = sorted(int(p.split('/')[0]) for p in (image['Config'].get('ExposedPorts') or {}) if p.endswith('/tcp'))
    if len(has) != 1:
        raise Failed(f"Say which port the app listens on: the image {'has ' + ', '.join(map(str, has)) if has else 'does not tell'}.")
    return has[0]


def network_of(group):
    return f'vd-net-{group}'


def make_network(group):
    name = network_of(group)
    try:
        net = json.loads(docker('GET', f'/networks/{name}'))
    except Refused as err:
        if err.status != 404:
            raise
        docker('POST', '/networks/create', body={
            'Name': name, 'Driver': 'bridge', 'Labels': {'burgut.group': group},
            # The rules of guard.sh are for every network card whose name starts with vdn. Linux allows 15 letters.
            'Options': {'com.docker.network.bridge.name': 'vdn' + hashlib.sha256(group.encode()).hexdigest()[:12]}})
        return
    if 'burgut.group' not in (net.get('Labels') or {}):
        raise Failed(f'There is already another network named {name}.')


def labels_for(d, image):
    """Ours, and an empty value for every label of the image that means something to Burgut or to Docker Compose."""
    has = (image.get('Config') or {}).get('Labels') or {}
    if len(json.dumps(has)) > 64_000:
        raise Failed('The labels of this image are too long.')
    return {**{k: '' for k in has if k.lower().startswith(('burgut.', 'com.docker.'))}, APP: d['app'], RELEASE: str(d['release']), FROM: d['image']}


def create(d, image, i):
    net, name, memory = network_of(d['group']), f"vd-{d['app']}-{d['release']}-{i}", d['memory'] * 1024 * 1024
    body = {
        'Image': image['Id'], 'Env': [f'{k}={v}' for k, v, _ in d['env']], 'Labels': labels_for(d, image),
        'HostConfig': {
            'NetworkMode': net, 'RestartPolicy': {'Name': 'no'},  # only once it works: a failure must show
            'Memory': memory, 'MemorySwap': memory, 'NanoCpus': int(d['cpu'] * 1e9), 'PidsLimit': 512, 'Init': True,
            'CapDrop': ['ALL'], 'CapAdd': CAPS, 'SecurityOpt': ['no-new-privileges:true'], 'LogConfig': {'Type': 'json-file', 'Config': {'max-size': '10m', 'max-file': '3'}},
            'Mounts': [{'Type': 'volume', 'Source': d['real'][v], 'Target': path, 'VolumeOptions': {'Labels': {APP: d['app']}, 'NoCopy': v in d['fresh']}} for v, path in d['volumes']],
        },
        'NetworkingConfig': {'EndpointsConfig': {net: {'Aliases': [d['alias']]}}},
    }
    if d['command']:
        body['Cmd'] = d['command']
    return json.loads(docker('POST', f'/containers/create?name={name}', timeout=60, body=body))['Id']


def answers(ip, port, path):
    """None when it answers, else why not."""
    try:
        if not path:
            socket.create_connection((ip, port), timeout=3).close()
            return None
        c = http.client.HTTPConnection(ip, port, timeout=5)
        c.connect()
        line = c.sock  # an answer that never ends must not hold up every other release
        ends = threading.Timer(8, lambda: quietly(line.shutdown, socket.SHUT_RDWR))
        ends.daemon = True
        ends.start()
        try:
            c.request('GET', path, headers={'User-Agent': 'Burgut'})
            status = c.getresponse().status
        finally:
            ends.cancel()
            c.close()
        return None if status < 400 else f'{path} answers with error {status}'
    except (OSError, http.client.HTTPException):
        return f'nothing answers on port {port}. The app must listen on 0.0.0.0, not only on 127.0.0.1'


def ready(cid, d, port):
    """Waits until a new copy works."""
    began = time.monotonic()
    while True:
        info = json.loads(docker('GET', f'/containers/{cid}/json'))
        state = info['State']
        if not state['Running']:
            raise Failed(f"It needs more than {d['memory']} MB of memory, so it was stopped." if state.get('OOMKilled') else f"It stopped right after it started, with code {state.get('ExitCode')}.")
        health, why, took = (state.get('Health') or {}).get('Status'), None, time.monotonic() - began
        if health == 'unhealthy':
            raise Failed('Its own health check says it does not work.')
        if health == 'starting':
            why = 'its own health check is not ready'
        elif port:
            why = answers(info['NetworkSettings']['Networks'][network_of(d['group'])]['IPAddress'], port, d['check'])
        elif not health and took < 5:
            why = 'it has only just started'
        if not why:
            return
        if took > READY_S:
            raise Failed(f'It was not ready after {READY_S} seconds: {why}.')
        time.sleep(0.5)


def last_lines(cid, d, most=15):
    """What a copy that failed wrote last, without personal details and without its own secrets."""
    try:
        said = '\n'.join(text for _, text in lines(cid, tail=most))
    except (RuntimeError, OSError):
        return ''
    for secret in sorted({x for _, v, hidden in d['env'] if hidden for x in spellings(v) if len(x) >= 4}, key=len, reverse=True):
        said = said.replace(secret, '[hidden]')
    return '\n'.join(hide(x)[:300] for x in said.split('\n'))[-2500:]


def spellings(secret):
    """How a secret can look in a log: as it is, inside JSON or an address, or only some lines of a long key."""
    rows = [x.strip() for x in secret.splitlines()] if '\n' in secret else []
    plain = [secret, secret.strip(), secret.replace('\r\n', '\n')] + [x for x in rows if len(x) >= 8]
    return {y for x in plain for y in (x, json.dumps(x)[1:-1], json.dumps(x, ensure_ascii=False)[1:-1], urllib.parse.quote(x, safe=''), urllib.parse.quote(x), urllib.parse.quote_plus(x), repr(x)[1:-1])}


# The door is the one web server in front of all apps. On Burgut's own server it is the one Burgut uses.

door_lock = threading.Lock()  # a release and the report may both look for it


def find_door(make):
    with door_lock:
        return look_for_door(make)


def look_for_door(make):
    doors = [c for c in containers(f'{DOOR}=1') if {f'/{OWN_DOOR}', f'/{DECK_DOOR}'} & set(c['Names'])]  # an image can have the label too
    up = next((c for c in doors if c['State'] == 'running'), None)
    if up or not make:
        return up and up['Id']
    own = next((c for c in doors if f'/{OWN_DOOR}' in c['Names']), None)
    if doors and not own:
        raise Failed('The web server of Burgut does not run.')
    for folder in ('sites', 'door'):
        os.makedirs(f'{STATE}/{folder}', mode=0o700, exist_ok=True)
    if not own:
        write(f'{STATE}/Caddyfile', DOOR_FILE)
        image_of(DOOR_IMAGE) or pull({'image': DOOR_IMAGE, 'digest': None, 'login': None})
        own = json.loads(docker('POST', f'/containers/create?name={OWN_DOOR}', timeout=60, body={
            'Image': DOOR_IMAGE, 'Labels': {DOOR: '1'}, 'ExposedPorts': {p: {} for p in PORTS},
            'HostConfig': {
                'RestartPolicy': {'Name': 'unless-stopped'}, 'ReadonlyRootfs': True, 'CapDrop': ['ALL'], 'CapAdd': ['NET_BIND_SERVICE'], 'SecurityOpt': ['no-new-privileges:true'],
                'PidsLimit': 200, 'Memory': 128 * 1024 * 1024, 'LogConfig': {'Type': 'json-file', 'Config': {'max-size': '10m', 'max-file': '3'}},
                'PortBindings': {p: [{'HostPort': p.split('/')[0]}] for p in PORTS},
                'Binds': [f'{STATE}/Caddyfile:/etc/caddy/Caddyfile:ro', f'{STATE}/sites:/etc/caddy/sites:ro', f'{STATE}/door:/run/door', 'burgut-door-data:/data', 'burgut-door-config:/config'],
            }}))
    try:
        docker('POST', f"/containers/{own['Id']}/start", timeout=40)
    except Refused as err:
        if re.search('port is already|address already in use', str(err)):
            raise Failed('Another program on this server already uses port 80 or 443. Stop it first: apps need these ports.') from None
        raise
    return own['Id']


def join_door(door, groups):
    on = json.loads(docker('GET', f'/containers/{door}/json'))['NetworkSettings']['Networks']
    for net in {network_of(g) for g in groups} - set(on):
        try:
            docker('POST', f'/networks/{net}/connect', body={'Container': door})
        except Refused as err:
            if err.status != 403:  # it is already there
                raise


def reload_door(door):
    """Takes on the site files. When one of them is wrong, the door keeps what it had."""
    for left in range(20, -1, -1):
        made = json.loads(docker('POST', f'/containers/{door}/exec', body={'AttachStdout': True, 'AttachStderr': True, 'Cmd': ['caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--address', SOCKET]}))['Id']
        said = docker('POST', f'/exec/{made}/start', timeout=40, body={'Detach': False, 'Tty': False})
        if json.loads(docker('GET', f'/exec/{made}/json')).get('ExitCode') == 0:
            return
        if not left or not re.search(rb'connection refused|no such file', said):  # a door that only just started
            print(said.decode('utf8', 'replace')[-600:], flush=True)
            raise Failed('The web server did not take the new address.')
        time.sleep(0.5)


def site(d, port):
    """Only checked names and numbers go in here."""
    copies = [f"vd-{d['app']}-{d['release']}-{i + 1}:{port}" for i in range(d['copies'])]
    skip = '\t\tfail_duration 10s\n' if len(copies) > 1 else ''  # one copy that stumbled is still the only one
    return f"{', '.join(d['domains'])} {{\n\tencode zstd gzip\n\treverse_proxy {' '.join(copies)} {{\n\t\tlb_policy least_conn\n\t\tlb_try_duration 5s\n{skip}{ODD}\t}}\n}}\n"


class Visits:
    """How many requests each app got, how they ended and how long they took. The door counts them; nobody writes down who came."""
    ROW = re.compile(r'^caddy_http_request_duration_seconds_bucket\{([^}]*)\} (\S+)$', re.M)

    def __init__(self):
        self.last, self.found = None, {}

    def read(self, apps):
        c = UnixHTTP(5, f'{STATE}/door/admin.sock')
        try:
            c.request('GET', '/metrics')
            text = c.getresponse().read(8_000_000).decode('utf8', 'replace')
        except OSError:
            return  # no door yet
        finally:
            c.close()
        self.count(text, {x: app for app, a in apps.items() for x in a.get('domains', [])})

    def count(self, text, apps):
        for app in set(apps.values()):
            self.found.setdefault(app, {'n': 0, 'wrong': 0, 'bad': 0, 'times': [0] * len(TIMES)})
        now = {}
        for row in self.ROW.finditer(text):
            k = dict(re.findall(r'(\w+)="([^"]*)"', row[1]))
            if k.get('handler') == 'subroute' and k.get('le') in TIMES:  # the outermost part of a site, so each request once
                now[(k.get('host'), k.get('code', ''), k.get('method'), k.get('server'), k['le'])] = int(float(row[2]))
        for key, v in now.items() if self.last is not None else ():
            f, was = self.found.get(apps.get(key[0])), self.last.get(key, 0)
            new = v - was if v >= was else v  # the door started again from nothing
            if not f or not new:
                continue
            f['times'][TIMES.index(key[4])] += new  # each step also holds all faster ones; take() takes them apart
            if key[4] == '+Inf':
                f['n'] += new
                f['bad'] += new if key[1][:1] == '5' else 0
                f['wrong'] += new if key[1][:1] == '4' else 0
        self.last = now

    def take(self, app):
        f = self.found.get(app)
        return f and {**f, 'times': [max(0, n - (f['times'][i - 1] if i else 0)) for i, n in enumerate(f['times'])]}


def quietly(step, *args, **more):
    """For tidying up: it must not undo a release that works."""
    try:
        return step(*args, **more)
    except Exception as err:
        print(f'after publishing: {err}', flush=True)


def may_publish():
    """Asked again right before each step: the owner of this server may have taken it back a moment ago."""
    return 'publish' in load().get('allow', [])


GUARD_S = 180


def guard_state():
    """Whether the firewall rules that keep apps away from this server and its private networks were set lately."""
    try:
        age = time.time() - os.stat(GUARD).st_mtime
    except OSError:
        return 'missing'
    return 'ok' if age < GUARD_S else 'old'


def guarded():
    state = guard_state()
    if state != 'ok':
        raise Failed('The firewall rules for apps are not in place on this server, so nothing is started. Run: sudo systemctl start burgut-guard'
                     ' and see: journalctl -u burgut-guard' + ('' if state == 'old' else ' (they were never set since the server started)'))


# ---- Backups ----
# One file for each backup: tar, gzip, and then encrypted the way "openssl enc" does it, so it can be opened without Burgut:
#   openssl enc -d -aes-256-ctr -pbkdf2 -iter 200000 -md sha256 -pass file:key.txt -in FILE | tar -xz
# The end of its name is a keyed sum of the encrypted file. A file that was changed or damaged is never used.

ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{7,42}')
KEY = re.compile(r'[A-Za-z0-9_-]{43}')
COPY = re.compile(r'\d{8}T\d{6}Z-[0-9a-f]{32}\.bgt')
LINK = re.compile(r'https://([a-z0-9.-]{1,253}(?::\d{1,5})?)(/[\x21-\x7e]{1,6000})')  # to one file in the storage
FREE, PART = 500_000_000, 64_000_000


def far_away(host):
    """A storage link may not lead to this server itself or to the address where hosting companies hand out a server's
    keys. A storage on this server is allowed only when its root wrote "storage_here": true in the settings."""
    name = host.rsplit(':', 1)[0]
    if load().get('storage_here') is True:
        return None
    if name == 'localhost' or name.endswith('.localhost'):
        raise Failed('Burgut gave a link to this server itself, which is refused.')
    try:
        found = {a[4][0] for a in socket.getaddrinfo(name, 443, proto=socket.IPPROTO_TCP)}
    except OSError:
        raise Failed('The address of the storage was not found.') from None
    for a in found:
        ip = ipaddress.ip_address(a.split('%')[0])
        if ip.is_loopback or ip.is_link_local or ip.is_unspecified or (ip.version == 6 and ip.ipv4_mapped and (ip.ipv4_mapped.is_loopback or ip.ipv4_mapped.is_link_local)):
            raise Failed('Burgut gave a link to this server itself, or to the address of its hosting company, which is refused.')
    return sorted(found)[0]  # the connection goes to an address that was checked, not to a new answer of the name server


def wanted_copy(d):
    """What Burgut wants backed up, checked."""
    def need(ok):
        if not ok:
            raise ValueError('This cannot be backed up.')

    def words(v, pattern):
        return isinstance(v, str) and pattern.fullmatch(v) is not None
    need(isinstance(d, dict))
    drops = d.get('drop')
    need(words(d.get('app'), SLUG) and words(d.get('id'), ID) and words(d.get('key'), KEY))
    need(isinstance(drops, list) and len(drops) <= 200 and all(words(x, COPY) for x in drops))
    need(isinstance(d.get('away'), bool))
    return {'app': d['app'], 'id': d['id'], 'key': d['key'], 'away': d['away'], 'drop': drops, 'look': d.get('look') is True}


def thrice(step):
    """A line that broke, or somebody who was busy for a moment."""
    for left in (2, 1, 0):
        try:
            return step()
        except Failed as err:
            if not left or not re.search(r'answered (429|5\d\d)', str(err)):
                raise
        except (OSError, http.client.HTTPException) as err:
            if not left:
                raise Failed(f'The storage could not be reached: {type(err).__name__}.') from None
        time.sleep(5)


class Pace:
    """Ends a transfer that goes on forever with a few bytes at a time."""
    def __init__(self):
        self.began, self.n = time.monotonic(), 0

    def add(self, n):
        self.n += n
        t = time.monotonic() - self.began
        if t > 300 and self.n < t * 20_000:
            raise Failed('The storage is too slow.')


class Away:
    """The storage away from this server. Burgut gives a link for each step, which works for one file and one hour. So
    this server never has the login of the storage, and can delete nothing there."""
    def __init__(self, app):
        self.app = app

    def ask(self, op, name, **more):
        def step():
            config = load()
            try:
                return post(config['url'], '/helper/storage', {'op': op, 'app': self.app, 'name': name, **more}, config['key'], timeout=660)
            except urllib.error.HTTPError as err:
                raise Failed(f'Burgut answered {err.code}.') from None
        got = thrice(step)
        if got.get('error'):
            raise Failed(str(got['error'])[:300])
        return got

    def send(self, method, url, want, part=None):
        link = LINK.fullmatch(str(url))
        if not link:
            raise Failed('Burgut gave no link to the storage.')
        ip = far_away(link[1])

        def step():
            c = http.client.HTTPSConnection(link[1], timeout=60)  # the certificate is still checked for the name
            if ip:
                c._create_connection = lambda where, *more, **kw: socket.create_connection((ip, where[1]), *more, **kw)
            try:
                c.request(method, link[2], part.again() if part else None, {'Content-Length': str(part.size)} if part else {})
                r = c.getresponse()
                if r.status >= 300:
                    code = re.search(rb'<Code>(\w{1,60})</Code>', r.read(5000))
                    raise Failed(f"The storage answered {r.status}{' ' + code[1].decode() if code else ''}.")
                return want(r)
            finally:
                c.close()
        return thrice(step)

    def put(self, name, path):
        size = os.path.getsize(path)
        if size <= PART:
            self.send('PUT', self.ask('put', name)['url'], lambda r: r.read(1_000_000), Part(path, 0, size))
            self.ask('end', name, size=size)
            return
        up, tags, piece = self.ask('parts', name)['upload'], [], max(PART, size // 1000 + 1)
        try:
            for i, at in enumerate(range(0, size, piece)):
                url = self.ask('part', name, upload=up, n=i + 1)['url']
                tags.append(self.send('PUT', url, lambda r: (r.read(1_000_000), r.getheader('ETag') or '')[1], Part(path, at, min(piece, size - at))))
            self.ask('end', name, size=size, upload=up, tags=tags)
        except Exception:
            quietly(self.ask, 'stop', name, upload=up)  # parts left behind would cost money
            raise

    def get(self, name, path):
        got = self.ask('get', name)
        most = got.get('bytes') if isinstance(got.get('bytes'), int) else None

        def want(r):
            with open(path, 'wb') as f:
                out, pace = Room(f), Pace()
                for b in iter(lambda: r.read(262_144), b''):
                    out.write(b)
                    pace.add(len(b))
                    if most is not None and pace.n > most:
                        raise Failed('The storage gave back something else.')
        self.send('GET', got['url'], want)


class Part:
    """A piece of a file, to send."""
    def __init__(self, path, at, size):
        self.path, self.at, self.size, self.f, self.left = path, at, size, None, 0

    def again(self):
        self.f = self.f or open(self.path, 'rb')
        self.f.seek(self.at)
        self.left, self.pace = self.size, Pace()
        return self

    def read(self, n=65536):
        b = self.f.read(min(n, self.left))
        self.left -= len(b)
        self.pace.add(len(b))
        return b


class Room:
    """Writes on while the server still has room on its disk."""
    def __init__(self, f):
        self.f, self.n = f, FREE

    def write(self, b):
        self.n += len(b)
        if self.n > 32_000_000:
            self.n, disk = 0, os.statvfs(STATE)
            if disk.f_bavail * disk.f_frsize < FREE:
                raise Failed('The disk of the server is nearly full.')
        return self.f.write(b)

    def flush(self):
        self.f.flush()


def copy_file(app, name):
    return f'{STATE}/backups/{app}/{name}'


HERE = 3


def trim(app):
    """Copies that are safe in the storage too are kept here only the newest few, also when Burgut never says which can go.
    Ones that never reached the storage stay: they are the only copy."""
    folder = os.path.dirname(copy_file(app, 'x'))
    away = sorted(x for x in os.listdir(folder) if COPY.fullmatch(x) and os.path.exists(f'{folder}/{x}.away'))
    for name in away[:-HERE]:
        drop(f'{folder}/{name}')
        drop(f'{folder}/{name}.away')


def openssl(way, key, **pipes):
    try:
        return subprocess.Popen(['openssl', 'enc', way, '-aes-256-ctr', '-pbkdf2', '-iter', '200000', '-md', 'sha256', '-pass', 'env:BURGUT_KEY'],
                                env={'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'BURGUT_KEY': key}, stderr=subprocess.DEVNULL, **pipes)
    except FileNotFoundError:
        raise Failed('The program openssl is missing on this server. On Ubuntu or Debian: sudo apt-get install -y openssl') from None


def seal_of(path, key):
    h = hmac.new(b'burgut backup ' + key.encode(), digestmod='sha256')
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(262_144), b''):
            h.update(b)
    return h.hexdigest()[:32]


def jobs_of(app):
    return [c for c in containers(f'{JOB}={app}') if c['Names'][0].startswith(f'/vd_job_{app}_')]


def renamed(m, name):
    """An entry under another name. What says the old name in longer form must go too."""
    m.pax_headers = {k: v for k, v in m.pax_headers.items() if k not in ('path', 'linkpath', 'size')}
    m.name = name
    return m


def pack(app, key):
    """Makes a backup of every kept folder of an app. The app stands still while its files are read, so a database is
    copied as if the power went off at one moment, which databases are made to survive."""
    mine = of_app(app)
    if not mine:
        raise Failed('The app is paused, so its files cannot be read. Give it one copy first.')
    mounts = json.loads(docker('GET', f"/containers/{mine[0]['Id']}/json"))['Mounts']
    folders = sorted((m['Name'].split('_')[2], m['Destination']) for m in mounts if m['Type'] == 'volume' and m['Name'].startswith(f'vd_{app}_'))
    if not folders:
        raise Failed('The app keeps no folder, so there is nothing to back up.')
    part, files, size, frozen, still, p = copy_file(app, 'part'), 0, 0, [], 0, None
    os.makedirs(os.path.dirname(part), mode=0o700, exist_ok=True)
    disk = os.statvfs(STATE)
    room = disk.f_blocks * disk.f_frsize
    try:
        with open(part, 'wb') as out:
            p = openssl('-e', key, stdin=subprocess.PIPE, stdout=out)
            with gzip.GzipFile('', 'wb', 1, Room(p.stdin)) as z, tarfile.open(fileobj=z, mode='w|', format=tarfile.PAX_FORMAT) as tar:
                began = time.monotonic()
                try:
                    for c in mine + jobs_of(app):
                        if c['State'] == 'running':
                            frozen.append(c['Id'])
                            docker('POST', f"/containers/{c['Id']}/pause", timeout=30)
                    for name, path in folders:
                        for src, m in folder_of(mine[0]['Id'], path):
                            if m.islnk():
                                m.linkname = f"{name}/{m.linkname.partition('/')[2]}"
                            if size + m.size > room:  # files full of nothing, which would keep this server busy for days
                                raise Failed('The files of the app say they are larger than the whole disk.')
                            renamed(m, '/'.join(x for x in (name, m.name.partition('/')[2]) if x))
                            tar.addfile(m, src.extractfile(m) if m.isreg() else None)
                            tar.members = []
                            files, size = files + 1, size + m.size
                finally:
                    for cid in frozen:
                        go_on(cid)
                    still = time.monotonic() - began if frozen else 0
            p.stdin.close()
            if p.wait(60):
                raise Failed('The backup could not be encrypted.')
            os.fsync(out.fileno())
        name = f"{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}-{seal_of(part, key)}.bgt"
        if look_in(part, key) != (files, size):
            raise Failed('The new backup cannot be read back.')
        os.replace(part, copy_file(app, name))
        return {'name': name, 'bytes': os.path.getsize(copy_file(app, name)), 'files': files, 'size': size, 'still': round(still, 1)}
    except OSError as err:
        raise Failed(f'The backup could not be written: {type(err).__name__}.') from None
    finally:
        if p and p.poll() is None:
            p.kill()
            p.wait()
        drop(part)


def go_on(cid):
    """An app must never be left standing still."""
    for _ in range(10):
        try:
            docker('POST', f'/containers/{cid}/unpause', timeout=30)
            return
        except Refused as err:
            if err.status == 404 or 'not paused' in str(err):
                return
        except OSError:
            pass
        time.sleep(1)


def folder_of(cid, path):
    """Every entry of a folder of a container. Docker names them after the last part of the path."""
    c = UnixHTTP(120)
    try:
        c.request('GET', f'/containers/{cid}/archive?path={urllib.parse.quote(path)}')
        r = c.getresponse()
        if r.status >= 400:
            raise Refused(r.status, r.read(10_000))
        with tarfile.open(fileobj=r, mode='r|') as src:
            for m in src:
                yield src, m
                src.members = []
    finally:
        c.close()


ENTRIES, READ_S = 5_000_000, 6 * 3600


def room_left():
    """Room for a restore: it goes into Docker's volumes, which are often on another disk than STATE."""
    where = '/var/lib/docker'
    try:
        root = json.loads(docker('GET', '/info')).get('DockerRootDir')
        if isinstance(root, str) and root.startswith('/'):
            where = root
    except (OSError, ValueError, Refused, AttributeError):
        pass
    if not os.path.isdir(where):
        where = STATE
    disk = os.statvfs(where)
    return disk.f_bavail * disk.f_frsize - FREE


def inside(path, key, most=None):
    """Every entry of a backup. `most` bytes at most: for a restore, the room the disk has. A file that unpacks into far
    more than that, or goes on for hours, is refused."""
    began, n, size = time.monotonic(), 0, 0
    with open(path, 'rb') as f:
        p = openssl('-d', key, stdin=f, stdout=subprocess.PIPE)
        try:
            with gzip.GzipFile(fileobj=p.stdout) as z, tarfile.open(fileobj=z, mode='r|') as src:
                for m in src:
                    n, size = n + 1, size + max(0, m.size)
                    if n > ENTRIES or (most is not None and size > most):
                        raise Failed('This backup is larger than the room on the disk of this server.' if n <= ENTRIES else 'This backup has too many files.')
                    if time.monotonic() - began > READ_S:
                        raise Failed('Reading this backup takes too long.')
                    yield src, m
                    src.members = []
        except (EOFError, OSError, tarfile.TarError, zlib.error) as err:
            raise Failed('The backup cannot be read. Is it the right key?') from err
        finally:
            p.stdout.close()
            if p.poll() is None:
                p.kill()
            p.wait()


def look_in(path, key):
    """Reads a backup to its end: (entries, bytes)."""
    files = size = 0
    for src, m in inside(path, key):
        files, size = files + 1, size + m.size
        if m.isreg():
            f = src.extractfile(m)
            while f.read(262_144):
                pass
    return files, size


def bring(t, name, again=False):
    """The file of a backup, from this server or from the storage, with its seal checked."""
    path = copy_file(t['app'], name)
    if again or not os.path.exists(path):
        if not t['away']:
            raise Failed('This backup is not on the server any more.')
        path = copy_file(t['app'], 'fetched')
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        Away(t['app']).get(name, path)
    if not hmac.compare_digest(seal_of(path, t['key']), name[-36:-4]):
        raise Failed('This backup is damaged, or it was made with another key.')
    return path


class Into:
    """Puts entries into a folder of a container that does not run."""
    def __init__(self, cid, path):
        self.c = UnixHTTP(600)
        self.c.putrequest('PUT', f'/containers/{cid}/archive?path={urllib.parse.quote(path)}')
        self.c.putheader('Content-Type', 'application/x-tar')
        self.c.putheader('Transfer-Encoding', 'chunked')
        self.c.endheaders()
        self.tar = tarfile.open(fileobj=self, mode='w|', format=tarfile.PAX_FORMAT)

    def write(self, b):
        if b:
            self.c.send(b'%x\r\n' % len(b) + b + b'\r\n')
        return len(b)

    def end(self):
        try:
            self.tar.close()
            self.c.send(b'0\r\n\r\n')
            r = self.c.getresponse()
            if r.status >= 400:
                raise Refused(r.status, r.read(10_000))
        finally:
            self.c.close()


def fill(cid, where, path, key):
    """Puts a backup into the new folders of a container that was not started yet. `where` is folder → path."""
    now, into = None, None
    try:
        for src, m in inside(path, key, room_left()):
            name, _, rest = m.name.partition('/')
            if name != now:
                if into:
                    into.end()
                now, into = name, Into(cid, where[name]) if name in where else None
            if not into or m.ischr() or m.isblk() or m.isfifo():  # devices never come back from a backup
                continue
            if m.islnk():
                m.linkname = m.linkname.partition('/')[2]
            into.tar.addfile(renamed(m, rest or '.'), src.extractfile(m) if m.isreg() else None)
            into.tar.members = []
        if into:
            into.end()
    except BrokenPipeError:
        raise Failed('Docker did not take the files.') from None


def drop_volume(app, name):
    if (json.loads(docker('GET', f'/volumes/{name}')).get('Labels') or {}).get(APP) == app:
        docker('DELETE', f'/volumes/{name}')


# ---- Timed jobs ----

JOB, AT_ONCE, WAITING = 'burgut.job', 3, 8


def wanted_job(d):
    g = d.get if isinstance(d, dict) else lambda _: None

    def words(v, most):
        return isinstance(v, list) and len(v) <= most and all(isinstance(x, str) and len(x) <= 4000 and '\0' not in x for x in v)
    if not (all(isinstance(g(k), str) for k in ('app', 'job', 'id')) and SLUG.fullmatch(g('app')) and SLUG.fullmatch(g('job')) and ID.fullmatch(g('id')) and g('command') and words(g('command'), 100)
            and words(g('hide'), 200) and isinstance(g('minutes'), int) and not isinstance(g('minutes'), bool) and 1 <= g('minutes') <= 360):
        raise ValueError('This job cannot be run.')
    return {k: g(k) for k in ('app', 'job', 'id', 'command', 'minutes', 'hide')}


def run_job(t):
    """Runs a command in a container of its own: the image, settings, folders and limits of the app, but not the name of
    the app on its network, so no visitor ends up in it."""
    guarded()
    live = next((c for c in of_app(t['app']) if c['State'] in ('running', 'paused')), None)
    if not live:
        raise Failed('The app does not run, so its job cannot.')
    like = json.loads(docker('GET', f"/containers/{live['Id']}/json"))
    host, name, env = like['HostConfig'], f"vd_job_{t['app']}_{t['job']}", like['Config'].get('Env') or []
    quietly(remove, name)  # of a run that was cut off
    cid = json.loads(docker('POST', f'/containers/create?name={name}', timeout=60, body={
        'Image': like['Image'], 'Env': env, 'Cmd': t['command'], 'Healthcheck': {'Test': ['NONE']},
        'Labels': {**{k: '' for k in like['Config'].get('Labels') or {} if k.lower().startswith(('burgut.', 'com.docker.'))}, JOB: t['app']},
        'HostConfig': {
            'NetworkMode': host['NetworkMode'], 'RestartPolicy': {'Name': 'no'}, 'Memory': host['Memory'], 'MemorySwap': host['Memory'], 'NanoCpus': host['NanoCpus'], 'PidsLimit': 512, 'Init': True,
            'CapDrop': ['ALL'], 'CapAdd': CAPS, 'SecurityOpt': ['no-new-privileges:true'], 'LogConfig': {'Type': 'json-file', 'Config': {'max-size': '10m', 'max-file': '1'}},
            'Mounts': [{'Type': 'volume', 'Source': m['Name'], 'Target': m['Destination']} for m in like['Mounts'] if m['Type'] == 'volume' and m['Name'].startswith(f"vd_{t['app']}_")],
        }}))['Id']
    try:
        docker('POST', f'/containers/{cid}/start', timeout=60)
        ends, late = time.monotonic() + t['minutes'] * 60, False
        while True:
            state = json.loads(docker('GET', f'/containers/{cid}/json'))['State']
            if state['Status'] in ('exited', 'dead'):
                break
            if time.monotonic() > ends and state['Status'] == 'running':
                late = True
                stop(cid)
            time.sleep(1)
        said, code = last_lines(cid, {'env': [['', x.partition('=')[2], x.partition('=')[0] in t['hide']] for x in env]}, 40).strip(), state.get('ExitCode', 0)
        why = f"It was stopped after {t['minutes']} minute{'' if t['minutes'] == 1 else 's'}." if late else 'It needs more memory than the app may use.' if state.get('OOMKilled') else f'It ended with code {code}.' if code else ''
        return {'state': 'failed' if why else 'good', 'code': code, 'text': '\n\n'.join(x for x in (why, said) if x)}
    finally:
        quietly(remove, cid)


class Publisher:
    """Puts one release at a time online. The old one stays until the new one works."""
    def __init__(self):
        self.work, self.news, self.visits, self.said, self.sent = queue.Queue(), {}, Visits(), None, {}
        self.doing, self.listed, self.slots, self.jobs = set(), [], threading.Semaphore(AT_ONCE), 0
        self.done, self.lock = json.loads(read(f'{STATE}/ended.json')) if os.path.exists(f'{STATE}/ended.json') else {}, threading.Lock()

    def end(self, i, how):
        """How something ended. It is written down too, because the helper may restart before Burgut knows."""
        with self.lock:
            self.done[i] = {'id': i, **how}
            write(f'{STATE}/ended.json', json.dumps(self.done))

    def results(self):
        """How backups and jobs ended, for the report."""
        self.listed, size = [], 0
        for i in list(self.done)[:100]:
            size += len(json.dumps(self.done[i]))
            if self.listed and size > 150_000:  # the rest comes with the next report
                break
            self.listed.append(i)
        return [self.done[i] for i in self.listed]

    def care(self, run, t):
        """Runs a backup or a job, and keeps how it ended until Burgut knows."""
        try:
            if not may_publish():
                raise Failed('This server does not allow that any more.')
            end = {'state': 'good', 'text': '', **run(t)}
        except Exception as err:
            end = {'state': 'failed', 'text': str(err) if isinstance(err, (Failed, Refused)) else f'Something went wrong on the server: {type(err).__name__}.'}
        self.end(t['id'], end)
        self.doing.discard(t['id'])
        wake.set()

    def backup(self, t):
        made = {**pack(t['app'], t['key']), 'dropped': []}
        try:
            if t['away']:
                Away(t['app']).put(made['name'], copy_file(t['app'], made['name']))
                made['away'] = True
                write(copy_file(t['app'], made['name']) + '.away', '')
                trim(t['app'])
                if t['look']:  # now and then the copy away from here is fetched again and read to its end
                    look_in(bring(t, made['name'], again=True), t['key'])
                    made['looked'] = True
        except Failed as err:
            made['text'] = str(err)  # it is still good here
        finally:
            drop(copy_file(t['app'], 'fetched'))
        # Old copies go whatever happened above: a failed check must not keep them for ever.
        for name in t['drop']:
            drop(copy_file(t['app'], name))
            drop(copy_file(t['app'], name) + '.away')
            made['dropped'].append(name)
        return made

    def take(self, action, data):
        """From Burgut. A release answers at once, and how it goes is in the reports."""
        if action == 'backup':
            t = wanted_copy(data)
            self.doing.add(t['id'])
            self.work.put(lambda: self.care(self.backup, t))  # in one line with the releases, so never in the middle of one
            return ''
        if action == 'job':
            t = wanted_job(data)
            with self.lock:
                if self.jobs >= AT_ONCE + WAITING:
                    raise ValueError('Too many jobs are running or waiting on this server, so this one did not start.')
                self.jobs += 1

            def job():
                try:
                    with self.slots:
                        self.care(run_job, t)
                finally:
                    with self.lock:
                        self.jobs -= 1
            self.doing.add(t['id'])
            threading.Thread(target=job, daemon=True).start()
            return ''
        if action == 'deploy':
            d = wanted(data)
            if d['release'] <= (published().get(d['app']) or {}).get('release', 0):
                raise ValueError('This release is not newer than the one that runs.')
            self.work.put(lambda: self.deploy(d))
            return ''
        if not isinstance(data, dict) or not isinstance(data.get('app'), str) or not SLUG.fullmatch(data['app']):
            raise ValueError('There is no such app.')
        done = queue.Queue()

        def work():
            try:
                done.put(self.undeploy(data['app'], data.get('data') is True))
            except Exception as err:
                done.put(err)
        self.work.put(work)
        try:
            err = done.get(timeout=40)
        except queue.Empty:
            raise TimeoutError('It is still being removed.') from None
        if err:
            raise err
        return ''

    def run(self):
        for _ in range(30):
            try:
                self.recover()
                break
            except Exception as err:
                print(f'cannot look at the apps: {err}', flush=True)
                time.sleep(10)  # Docker is perhaps still starting
        while True:
            quietly(self.work.get())

    def look(self):
        """For the report."""
        apps, said = published(), None
        if apps:
            try:
                self.mend(apps)
            except Exception as err:
                said = f'the web server: {err}'
            if said and said != self.said:
                print(said, flush=True)
            self.said = said
            self.visits.read(apps)
        out, self.sent = [], dict(self.news)
        for app in sorted(set(apps) | set(self.sent)):
            a = apps.get(app) or {}
            out.append({'app': app, 'release': a.get('release', 0), 'digest': a.get('digest', ''), 'news': self.sent.get(app), 'visits': self.visits.take(app)})
        return out

    def told(self):
        self.visits.found = {}
        if self.listed:
            with self.lock:
                for i in self.listed:
                    self.done.pop(i, None)
                write(f'{STATE}/ended.json', json.dumps(self.done))
        for app, news in self.sent.items():
            if self.news.get(app) is news:  # nothing newer meanwhile
                del self.news[app]

    def mend(self, apps):
        """After an update of Burgut its web server is a new container that is in none of the networks."""
        groups = {a['group'] for a in apps.values() if a.get('domains')}
        if groups:
            join_door(find_door(True), groups)

    def tell(self, app, release, state, text=''):
        self.news[app] = {'release': release, 'state': state, 'text': text}
        print(f'{app} release {release}: {state}', flush=True)
        wake.set()

    def switch(self, app, text):
        """Writes the site file of an app, or takes it away, and puts everything back when the door refuses."""
        path = site_file(app)
        before = read(path) if os.path.exists(path) else None
        if before == text:
            return
        door = find_door(text is not None)
        if door:
            self.visits.read(published())  # taking on new files makes the door count from nothing
        write(path, text) if text is not None else drop(path)
        try:
            if door:
                reload_door(door)
        except Exception:
            write(path, before) if before is not None else drop(path)
            raise

    def deploy(self, d):
        app, n = d['app'], d['release']
        old = published().get(app) or {}
        if n <= old.get('release', 0):
            return
        new = {'release': n, 'group': d['group'], 'domains': d['domains'] if d['copies'] else [], 'copies': d['copies'], 'digest': old.get('digest', ''), 'images': old.get('images', [])}
        fresh, stopped, before, port, back, saved = [], [], [], 0, d['restore'], None
        kept = json.loads(read(kept_file(app))) if not old and os.path.exists(kept_file(app)) else {}
        folders = {**kept, **(old.get('volumes') or {})}
        was = {v: folders.get(v, f'vd_{app}_{v}') for v, _ in d['volumes']}
        d['real'], d['fresh'] = dict(was), []  # a restore fills new volumes, so the old ones stay whole until it worked
        try:
            if not may_publish():
                raise Failed('This server does not allow publishing any more.')
            if d['copies']:
                guarded()
            self.tell(app, n, 'pulling')
            if d['copies']:
                image = pull(d)
                repo, tag = IMAGE.fullmatch(d['image']).groups()
                new['digest'] = digest_of(image, repo)
                known = [[x[0], x[1], x[2] or (None if d['digest'] else tag or 'latest')] for x in new['images'] if x[0] == image['Id']]
                fetched = [[image['Id'], repo, None if d['digest'] else tag or 'latest']] if image.get('ours') else []  # others on this server may use the rest
                new['images'] = (known or fetched) + [x for x in new['images'] if x[0] != image['Id']][:1]
                port = port_of(d, image)
            if back:
                back['path'] = bring(back, back['name'])
                d['fresh'] = sorted({m.name.partition('/')[0] for _, m in inside(back['path'], back['key'], room_left())} & set(was))
                if not d['fresh']:
                    raise Failed('This backup has none of the folders that the app keeps now.')
                d['real'].update({v: f'vd_{app}_{v}_{n}-{os.urandom(4).hex()}' for v in d['fresh']})  # a name that was never used
            new['volumes'], new['fresh'] = {**folders, **d['real']}, [d['real'][v] for v in d['fresh']]
            write(app_file(app), json.dumps({**old, 'next': new}))
            make_network(d['group'])
            before = of_app(app)
            self.tell(app, n, 'starting')
            for c in before if d['volumes'] else []:  # two copies must never write the same files
                if c['State'] == 'running':
                    stopped.append(c['Id'])
                    stop(c['Id'])
            if back and before:
                for c in jobs_of(app):
                    stop(c['Id'])
                saved = {'id': back['id'], 'state': 'good', 'text': '', **pack(app, back['key'])}  # so that nothing is lost by going back
            for i in range(d['copies']):
                fresh.append(create(d, image, i + 1))
                if back:
                    fill(fresh[-1], {v: path for v, path in d['volumes'] if v in d['fresh']}, back['path'], back['key'])
                docker('POST', f'/containers/{fresh[-1]}/start', timeout=60)
            self.tell(app, n, 'checking')
            for cid in fresh:
                ready(cid, d, port)
            for cid in fresh:
                docker('POST', f'/containers/{cid}/update', body={'RestartPolicy': {'Name': 'unless-stopped'}})
            if new['domains']:
                join_door(find_door(True), [d['group']])
            self.switch(app, site(d, port) if new['domains'] else None)
        except Exception as err:
            why = str(err) if isinstance(err, (Failed, Refused)) else f'Something went wrong on the server: {type(err).__name__}.'
            said = last_lines(fresh[-1], d).strip() if fresh else ''
            for cid in fresh:
                quietly(remove, cid)
            for v in d['fresh']:
                quietly(drop_volume, app, d['real'][v])
            self.saved(back, saved)
            for cid in stopped:
                quietly(docker, 'POST', f'/containers/{cid}/start', timeout=40)
            if old:  # the next release that works also takes away the image of this one
                old['images'] = old.get('images', []) + [x for x in new['images'] if x not in old.get('images', [])]
            write(app_file(app), json.dumps(old)) if old else drop(app_file(app))
            quietly(self.tidy)
            return self.tell(app, n, 'failed', why + (f'\n\n{said}' if said else ''))
        new.pop('fresh', None)
        write(app_file(app), json.dumps(new))
        drop(kept_file(app))
        quietly(self.saved, back, saved)  # before the rest: Burgut must know this copy when it hears that the release is live
        self.tell(app, n, 'live')
        for c in before:
            quietly(stop, c['Id'])
            quietly(remove, c['Id'])
        for v in d['fresh'] if saved else []:  # what was in them is in the backup made a moment ago
            quietly(drop_volume, app, was[v])
        kept = {x[0] for x in new['images']}
        for cid, repo, tag in old.get('images', []):
            if cid not in kept:
                quietly(drop_image, cid, repo, tag)
        quietly(self.tidy)

    def saved(self, back, made):
        """The backup made before a restore, for the report."""
        if back:
            drop(copy_file(back['app'], 'fetched'))
            self.end(back['id'], made or {'state': 'none'})
            wake.set()

    def undeploy(self, app, data):
        if not may_publish():
            raise PermissionError('This server does not allow that.')
        self.switch(app, None)
        for c in jobs_of(app):
            remove(c['Id'])
        for c in of_app(app):
            stop(c['Id'])
            remove(c['Id'])
        for v in json.loads(docker('GET', f"/volumes?{label(f'{APP}={app}')}")).get('Volumes') or [] if data else []:
            if (v.get('Labels') or {}).get(APP) == app:
                docker('DELETE', f"/volumes/{v['Name']}")
        folders = (published().get(app) or {}).get('volumes')
        if data:
            shutil.rmtree(f'{STATE}/backups/{app}', ignore_errors=True)
            drop(kept_file(app))
        elif folders:  # after a restore they have other names, which the app needs when it comes back
            write(kept_file(app), json.dumps(folders))
        drop(app_file(app))
        self.news.pop(app, None)
        self.visits.found.pop(app, None)
        self.tidy()

    def tidy(self):
        """Networks nothing uses any more."""
        used = {network_of(a['group']) for a in published().values()}
        for net in json.loads(docker('GET', f"/networks?{label('burgut.group')}")):
            if net['Name'] in used:
                continue
            for cid in json.loads(docker('GET', f"/networks/{net['Name']}")).get('Containers') or {}:
                if cid == find_door(False):
                    docker('POST', f"/networks/{net['Name']}/disconnect", body={'Container': cid, 'Force': True})
            quietly(docker, 'DELETE', f"/networks/{net['Name']}")

    def recover(self):
        """The helper or the whole server stopped in the middle of something."""
        for c in containers(JOB):
            if c['Names'][0].startswith('/vd_job_'):
                quietly(remove, c['Id'])
        for app, a in published().items():
            for c in of_app(app):
                if c['State'] == 'paused':  # for a backup
                    go_on(c['Id'])
            for left in ('part', 'fetched'):
                drop(copy_file(app, left))
            new = a.pop('next', None)
            if not new:
                continue
            done = os.path.exists(site_file(app)) and f"vd-{app}-{new['release']}-" in read(site_file(app))  # only its last step was missing
            keep = new if done else a
            for c in of_app(app):
                if c['Labels'].get(RELEASE) != str(keep.get('release')):
                    remove(c['Id'])
                elif c['State'] not in ('running', 'paused'):
                    docker('POST', f"/containers/{c['Id']}/start", timeout=40)
            if done:
                keep.pop('fresh', None)
            write(app_file(app), json.dumps(keep)) if keep else drop(app_file(app))
            for real in new.get('fresh', []) if not done else []:  # of a restore that did not end
                quietly(drop_volume, app, real)
            self.tell(app, new['release'], 'live' if done else 'failed', '' if done else 'The server was restarted in the middle of it.')
            quietly(self.tidy)


# ---- The command window ----

IDLE_S, ALONE_S, WINDOW_S = 600, 3600, 4 * 3600  # nothing happens; nobody types; at most


def pty_mode():
    """A root shell for the window. It runs in a unit of its own, outside the narrow limits of the helper."""
    import fcntl, pty, struct, termios
    pid, fd = pty.fork()
    if not pid:
        os.chdir('/root')
        os.execvpe('bash', ['bash', '-l'], {'HOME': '/root', 'USER': 'root', 'LOGNAME': 'root', 'SHELL': '/bin/bash', 'TERM': 'dumb', 'LANG': 'C.UTF-8', 'PAGER': 'cat', 'SYSTEMD_PAGER': 'cat',
                                          'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'})
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, 400, 0, 0))  # wide, so that a long command is not cut; the page breaks lines
    while True:
        for f in select.select([0, fd], [], [])[0]:
            try:
                b = os.read(f, 65536)
            except OSError:  # the shell ended
                b = b''
            if not b:
                return
            os.write(1 if f == fd else fd, b)


class Window(threading.Thread):
    """Carries what is typed and said between Burgut and a shell. This server also closes it by its own clock."""
    here = threading.Lock()  # one at a time

    def __init__(self, data):
        super().__init__(daemon=True)
        self.id = data.get('id') if isinstance(data, dict) else None
        if not isinstance(self.id, str) or not ID.fullmatch(self.id):
            raise ValueError('There is no such window.')
        if not self.here.acquire(blocking=False):
            raise ValueError('A command window is already open on this server.')
        self.unit, self.typed = f'burgut-window-{self.id}', time.monotonic()
        self.spoke = self.typed
        try:
            self.p = subprocess.Popen(['systemd-run', '--quiet', '--collect', '--pipe', '--wait', f'--unit={self.unit}', '-p', f'RuntimeMaxSec={WINDOW_S}', sys.executable, '-I', os.path.abspath(__file__), 'pty'],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        except BaseException:
            self.here.release()
            raise
        self.start()

    def tell(self, what, body):
        config = load()
        return post(config['url'], f'/helper/shell/{what}', {'id': self.id, **body}, config['key'], timeout=40)

    def listen(self):
        """What the owner types. When Burgut is silent, or this server takes the permission back, the window closes."""
        fails = 0
        while self.p.poll() is None:
            try:
                got = self.tell('in', {})
                fails = 0
                if got.get('close') or 'shell' not in load().get('allow', []):
                    break
                if got.get('text'):
                    self.typed = time.monotonic()
                    self.p.stdin.write(str(got['text']).encode())
                    self.p.stdin.flush()
            except (BrokenPipeError, ValueError):
                break
            except Exception:
                fails += 1
                if fails > 5:
                    break
                time.sleep(1)
        quietly(self.p.stdin.close)

    def run(self):
        print('a command window was opened from Burgut', flush=True)
        threading.Thread(target=self.listen, daemon=True).start()
        words, out, why = codecs.getincrementaldecoder('utf8')('replace'), self.p.stdout.fileno(), 'The shell ended.'
        try:
            while True:
                now = time.monotonic()
                if now - max(self.typed, self.spoke) > IDLE_S or now - self.typed > ALONE_S:
                    why = 'It was closed because nobody used it.'
                    break
                if not select.select([out], [], [], 5)[0]:
                    continue
                time.sleep(0.15)  # one request for what comes together
                b = os.read(out, 65536)
                if not b:
                    break
                self.spoke = time.monotonic()
                if self.tell('out', {'text': words.decode(b)}).get('close'):
                    break
        except Exception as err:
            why = f'The connection was lost: {type(err).__name__}.'
        finally:
            quietly(subprocess.run, ['systemctl', 'stop', f'{self.unit}.service'], timeout=100, stderr=subprocess.DEVNULL)  # with everything started in it
            quietly(self.p.kill)
            quietly(self.p.wait, 10)
            self.here.release()
            print('the command window was closed', flush=True)
            quietly(self.tell, 'out', {'text': '', 'ended': why})


# ---- Tasks ----

def do(task, allowed, publisher=None):
    """One task from Burgut. Everything about it is checked here again: Burgut may be in the wrong hands."""
    action, name = task.get('action'), task.get('service')
    if not isinstance(action, str) or NEEDS.get(action) is None or NEEDS[action] not in allowed:
        raise PermissionError('This server does not allow that.')
    if NEEDS[action] == 'publish':
        return publisher.take(action, task.get('data'))
    if action == 'shell':
        Window(task.get('data'))
        return ''
    if action == 'search' and name is None:
        pass  # in all of them
    elif not isinstance(name, str) or not NAME.fullmatch(name) or name not in (names() if action != 'search' else {x for pair in names().items() for x in pair}):
        raise ValueError('There is no such service.')
    if action == 'logs':
        return logs(name)
    if action == 'search':
        word, since, until = task.get('word'), task.get('from'), task.get('to')
        if not isinstance(word, str) or len(word) > 200 or not all(isinstance(t, (int, float)) and 0 < t < 1e11 for t in (since, until)):
            raise ValueError('That cannot be searched.')
        return search(word, name, since, until)
    docker('POST', f'/containers/{name}/restart?t=10', timeout=35)
    return ''


wake = threading.Event()  # something changed: report now, not in a minute


def tasks(publisher):
    pause = 5
    while True:
        try:
            config = load()
            if not set(config.get('allow', [])) & set(NEEDS.values()):
                time.sleep(30)  # nothing it could ask for: not even asking
                continue
            task = post(config['url'], '/helper/next', {}, config['key'], timeout=40).get('task')
            pause = 5
            if not task:
                continue
            answer = {'id': task.get('id')}
            try:
                answer['result'] = do(task, load().get('allow', []), publisher)  # it waited a while: read again what is allowed
                print(f"done: {task.get('action')} {task.get('service') or ''}", flush=True)
            except Exception as err:  # the reason goes back instead of a result
                answer['error'] = str(err) or type(err).__name__
            post(config['url'], '/helper/done', answer, config['key'])
            if task.get('action') in ('restart', 'undeploy'):
                wake.set()
        except Exception:
            time.sleep(pause)  # the reports say what is wrong with the connection
            pause = min(60, pause * 2)


def run():
    # Burgut's own installer says when it replaced its web server, so that the apps behind it are away only for a moment.
    os.umask(0o077)
    signal.signal(signal.SIGHUP, lambda *_: threading.Thread(target=wake.set).start())
    publisher = Publisher()
    threading.Thread(target=publisher.run, daemon=True).start()
    threading.Thread(target=tasks, args=(publisher,), daemon=True).start()
    machine, errors, said = Machine(), Errors(), None
    time.sleep(2)
    while True:
        start = time.monotonic()
        try:
            config = load()
            post(config['url'], '/helper/report', report(machine, config, errors, publisher), config['key'])
            errors.found = {}
            publisher.told()
            state = 'connected'
        except urllib.error.HTTPError as err:
            state = 'Burgut does not know this server any more. Add it again.' if err.code == 401 else f'Burgut answered {err.code}'
        except Exception as err:
            state = f'no connection: {type(err).__name__}: {err}'
        if state != said:
            print(state, flush=True)
            said = state
        wake.wait(max(1, REPORT_S - (time.monotonic() - start)))
        wake.clear()


# ---- Updating itself ----
# From a release on GitHub, never from Burgut. The release says its own SHA-256 sum, and only two files are taken from it.

TAG, SUM, BIG = re.compile(r'v\d+\.\d+\.\d+'), re.compile(r'[0-9a-f]{64}'), 50_000_000
TAKE = {'helper/helper.py': 600_000, 'helper/install.sh': 100_000}


class HttpsOnly(urllib.request.HTTPRedirectHandler):
    """GitHub sends release files from another address, but always over HTTPS."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not newurl.startswith('https://'):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


GITHUB = urllib.request.build_opener(HttpsOnly)


def fetch(url, most):
    try:
        with GITHUB.open(urllib.request.Request(url, headers={'User-Agent': f'burgut-helper/{VERSION}'}), timeout=60) as r:
            data = r.read(most + 1)
    except (OSError, http.client.HTTPException) as err:
        raise SystemExit(f'Could not download {url}: {err}') from None
    if len(data) > most:
        raise SystemExit(f'{url} is larger than a release can be.')
    return data


def from_release(data, want):
    """The helper and its installer, out of a release file, if it is the one its SHA-256 sum says."""
    if want is not None and not hmac.compare_digest(hashlib.sha256(data).hexdigest(), want):
        raise SystemExit('The release does not match its SHA-256 sum. Nothing has changed.')
    got = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as t:
            for m in t:
                parts = m.name.lstrip('./').split('/')
                inner = '/'.join(parts[-2:])
                if inner not in TAKE or len(parts) > 3:
                    continue
                if not m.isreg() or m.size > TAKE[inner] or inner in got:
                    raise SystemExit(f'The release has a strange {inner}. Nothing has changed.')
                got[inner] = t.extractfile(m).read(TAKE[inner] + 1)
    except (tarfile.TarError, EOFError, OSError, zlib.error):
        raise SystemExit('That is not a release of Burgut. Nothing has changed.') from None
    if set(got) != set(TAKE):
        raise SystemExit('The release has no helper in it. Nothing has changed.')
    try:
        ast.parse(got['helper/helper.py'].decode('utf8'))
    except (SyntaxError, UnicodeDecodeError, ValueError):
        raise SystemExit('The helper in the release is damaged. Nothing has changed.') from None
    if not re.search(rb"^VERSION = '\d+\.\d+\.\d+'$", got['helper/helper.py'], re.M):
        raise SystemExit('The helper in the release has no version. Nothing has changed.')
    return got


def release(file=None):
    """The bytes of a release and the SHA-256 sum they must have (None: a file that came without one)."""
    if file:
        try:
            with open(file, 'rb') as f:
                data = f.read(BIG + 1)
        except OSError as err:
            raise SystemExit(f'Cannot read {file}: {err.strerror}')
        if len(data) > BIG:
            raise SystemExit(f'{file} is larger than a release can be.')
        try:
            with open(file + '.sha256', encoding='utf8') as f:
                want = (f.read(1000).split() or [''])[0]
        except FileNotFoundError:
            print(f'There is no {file}.sha256, so only the file itself is checked.')
            return data, None
        if not SUM.fullmatch(want):
            raise SystemExit(f'{file}.sha256 holds no SHA-256 sum.')
        return data, want
    if not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}', REPO):
        raise SystemExit('BURGUT_REPO must be like owner/name.')
    try:
        tag = json.loads(fetch(f'https://api.github.com/repos/{REPO}/releases/latest', 1_000_000)).get('tag_name')
    except ValueError:
        tag = None
    if not isinstance(tag, str) or not TAG.fullmatch(tag):
        raise SystemExit(f'Could not find the newest release of {REPO} on GitHub.')
    base = f'https://github.com/{REPO}/releases/download/{tag}/burgut-{tag}.tar.gz'
    print(f'Taking the helper of Burgut {tag}.')
    want = (fetch(base + '.sha256', 1000).decode('utf8', 'replace').split() or [''])[0]
    if not SUM.fullmatch(want):
        raise SystemExit('Could not download the SHA-256 sum of the release.')
    return fetch(base, BIG), want


def update(file=None):
    if os.geteuid() != 0:
        raise SystemExit('Run it with sudo.')
    files = from_release(*release(file))
    with tempfile.TemporaryDirectory(prefix='burgut-') as work:
        for inner, data in files.items():
            with os.fdopen(os.open(f'{work}/{inner.split("/")[1]}', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as f:
                f.write(data)
        return subprocess.run(['bash', f'{work}/install.sh'], env={**os.environ, 'BURGUT_HELPER_FILE': f'{work}/helper.py'}).returncode


def main(args):
    what = args[0] if args else ''
    if what == 'run':
        run()
    elif what == 'pty':
        pty_mode()
    elif what == 'update' and len(args) <= 2:
        raise SystemExit(update(args[1] if len(args) == 2 else None))
    elif what == 'join' and len(args) == 3:
        url = clean_url(args[1])
        try:
            answer = post(url, '/helper/join', {'code': args[2]})
        except urllib.error.HTTPError as err:
            raise SystemExit('The code was used or is too old. Make a new one in Burgut.' if err.code == 410 else f'Burgut answered {err.code}.')
        except OSError as err:
            raise SystemExit(f'No connection to {url}: {err}')
        try:
            allow = load().get('allow', [])
        except (OSError, ValueError):
            allow = []
        save({'url': url, 'key': answer['key'], 'allow': allow})
        print(f"Connected to {url} as \"{answer['name']}\".")
    elif what == 'allow' and len(args) > 1 and (args[1:] == ['nothing'] or all(a in CAN for a in args[1:])):
        save({**load(), 'allow': [a for a in CAN if a in args[1:]]})
        print('Burgut may now ' + ('only watch.' if args[1:] == ['nothing'] else 'watch, and: ' + ', '.join(a for a in CAN if a in args[1:]) + '.'))
    elif what == 'url' and len(args) == 2:
        save({**load(), 'url': clean_url(args[1])})
        print('Changed.')
    else:
        raise SystemExit('Use:\n  burgut-helper allow nothing          Burgut only watches (the start)\n  burgut-helper allow errors logs restart publish\n                                        it may also receive errors, read logs, restart services and put apps online; name only what you want\n  burgut-helper allow errors logs restart publish shell\n                                        the same, and owners may open a command window, which is full control of this server\n  burgut-helper update                 takes the helper of the newest release on GitHub, checked against its SHA-256 sum\n  burgut-helper update file.tar.gz     takes it from a release file (with file.tar.gz.sha256 next to it, if there is one)\n  burgut-helper url https://...        Burgut moved to another address')


if __name__ == '__main__':
    main(sys.argv[1:])

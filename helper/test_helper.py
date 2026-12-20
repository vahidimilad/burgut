"""What the helper refuses. Run on Linux: python3 helper/test_helper.py"""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import helper  # noqa: E402

ANSWERS, DROP_IMAGE, LOAD = helper.answers, helper.drop_image, helper.load  # the tests put others in their place


class Refuses(unittest.TestCase):
    def setUp(self):
        self.asked, self.labels, self.name = [], None, 'web'

        def docker(method, path, **_):
            self.asked.append((method, path))
            if path == '/containers/json?all=1':
                return json.dumps([{'Id': 'a', 'Names': ['/' + self.name], 'Labels': self.labels}]).encode()
            return b''
        helper.docker = docker
        helper.lines = lambda name, *_, **__: iter(self.log)
        self.log = [('2026-12-20T06:00:00.000000000Z', 'a line')]

    def test_only_watching(self):
        for action in ('logs', 'restart', 'search'):
            with self.assertRaises(PermissionError):
                helper.do({'action': action, 'service': 'web'}, ['errors'])
        self.assertEqual(self.asked, [])

    def test_unknown_actions(self):
        for action in ('shell', 'stop', '', None, ['logs'], {}):
            with self.assertRaises(PermissionError):
                helper.do({'action': action, 'service': 'web'}, ['logs', 'restart', 'shell'])
        self.assertEqual(self.asked, [])

    def test_strange_names(self):
        for name in ('../web', 'web/../../x', 'web?x=1', 'db', '', None, 5, 'web\n', '-web'):
            with self.assertRaises(ValueError):
                helper.do({'action': 'restart', 'service': name}, ['restart'])
        self.assertFalse(any(m == 'POST' for m, _ in self.asked))

    def test_allowed(self):
        self.assertIn('line', helper.do({'action': 'logs', 'service': 'web'}, ['logs']))
        helper.do({'action': 'restart', 'service': 'web'}, ['restart'])
        self.assertIn(('POST', '/containers/web/restart?t=10'), self.asked)

    def test_search(self):
        ask = {'action': 'search', 'service': None, 'word': 'LINE', 'from': 1, 'to': 2}
        self.assertEqual(json.loads(helper.do(ask, ['logs'])), {'text': self.log[0][0] + ' web: a line', 'early': False, 'more': False})
        self.assertEqual(json.loads(helper.do({**ask, 'word': 'x'}, ['logs']))['text'], '')
        self.labels = {helper.APP: 'shop', helper.RELEASE: '3'}
        with self.assertRaises(ValueError):
            helper.do({**ask, 'service': 'shop'}, ['logs'])  # an image that only says it is the shop
        self.name = 'vd-shop-3-1'
        self.assertIn('vd-shop-3-1: a line', json.loads(helper.do({**ask, 'service': 'shop'}, ['logs']))['text'], 'an app by its own name')
        with self.assertRaises(ValueError):
            helper.do({'action': 'restart', 'service': 'shop'}, ['restart'])
        self.log = [(helper.stamp(i + 1), 'line') for i in range(600)]
        found = json.loads(helper.do(ask, ['logs']))
        self.assertEqual((found['text'].count('\n') + 1, found['more']), (500, True))
        self.assertIn(helper.stamp(600), found['text'])
        for bad in ({'word': None}, {'word': 'x' * 201}, {'from': 'now'}, {'to': -1}, {'service': '../web'}):
            with self.assertRaises(ValueError):
                helper.do({**ask, **bad}, ['logs'])

    def test_what_is_an_error(self):
        for text in ('ERROR could not connect', 'TypeError: x is not a function', 'error: bad thing', '[error] 12#12: upstream', 'request failed GET /maps/search TimeoutError',
                     '{"level":"error","msg":"no"}', '{"level":50,"msg":"no"}', 'ts=1 level=error msg=no', 'java.lang.NullPointerException: x', '1.1.1.1 - - "GET / HTTP/1.1" 502 12', 'panic: runtime error'):
            self.assertTrue(helper.wrong(text), text)
        for text in ('started', '0 errors', 'done, error: null', 'INFO error handler ready', '[info] failed over', '{"level":"info","msg":"error page made"}', '{"level":30,"error":"x"}',
                     'level=warn msg="failed once"', '1.1.1.1 - - "GET /error HTTP/1.1" 200 12', '{"level":', '[' * 5000):
            self.assertFalse(helper.wrong(text), text)

    def test_hides_people_and_keys(self):
        for secret, text in (
            ('sam', 'no user sam.o+x@mail.example.ca here'), ('203.0.113.9', 'from 203.0.113.9:443'), ('2001:db8', 'from 2001:db8:0:1:2:3:4:5 now'), ('hunter', 'password=hunter2x'),
            ('hunter', '{"dbPassword": "hunter 2"}'), ('abc', 'Authorization: Basic abc'), ('abcdefgh', 'sent bearer abcdefgh.ij'), ('sid', 'Cookie: a=1; b=sid'), ('key1', 'redis://me:key1@db:6379'),
            ('home', 'GET /search?q=home&x=1 failed'), ('eyJ', 'bad eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0 x'), ('42.98', 'near 42.98342,-81.24971'), ('81.24', 'near 42.98342,-81.24971'),
            ('555', 'call +1 (519) 555-0100'), ('123', 'code 123456'), ('N6A', 'at N6A 3K7'), ('milly', 'open /home/milly/x'), ('4111', 'card 4111 1111 1111 1111'), ('tok', 'api_key: "tok"')):
            self.assertNotIn(secret, helper.hide(text), text)
        self.assertEqual(helper.hide('TypeError: x is not a function (app.js:12:7) code ENOENT'), 'TypeError: x is not a function (app.js:12:7) code ENOENT')
        start = time.monotonic()
        for text in ('a-' * 5000, '1 ' * 5000, 'a@' * 5000, 'token' * 2000, ':' * 9999, '"' * 9999, '?=' * 5000):
            helper.shape(helper.hide(helper.wrong(text) or text))
        self.assertLess(time.monotonic() - start, 1)

    def test_groups_the_same_errors(self):
        e = helper.Errors()
        e.read('web', [(helper.stamp(i + 1), t) for i, t in enumerate((
            "TypeError: cannot read 'a' of user 17", '    at f (app.js:1:2)', '    at token=abc', 'fine', "TypeError: cannot read 'b' of user 9", '    at g',
            'Traceback (most recent call last):', '  File "x.py", line 3', '    run()', 'ValueError: no', 'ERROR other'))])
        a, b, c = e.found.values()
        self.assertEqual((a['n'], a['first'], a['last'], a['more']), (2, 1000, 5000, ['    at f (app.js:1:2)', '    at token=[hidden]']))
        self.assertEqual((b['text'], b['more']), ('ValueError: no', ['  File "x.py", line 3', '    run()']))
        self.assertEqual(c['n'], 1)
        e.read('web', [(helper.stamp(1), f'ERROR {chr(97 + i % 26)}{chr(97 + i // 26)}') for i in range(400)])
        self.assertEqual(len(e.found), 100)

    def test_docker_pieces(self):
        import io
        framed = b''.join(bytes([k, 0, 0, 0]) + len(x).to_bytes(4, 'big') + x for k, x in ((1, b'a 1\n'), (2, b'b 2\n')))
        self.assertEqual(list(helper.pieces(io.BytesIO(framed))), [(1, b'a 1\n'), (2, b'b 2\n')])
        self.assertEqual(b''.join(x for _, x in helper.pieces(io.BytesIO(b'2026 with a terminal\n'))), b'2026 with a terminal\n')

    def test_address(self):
        self.assertEqual(helper.clean_url('https://deck.example.com/x'), 'https://deck.example.com')
        for bad in ('http://deck.example.com', 'file:///etc/passwd', 'https://a@b.example', 'deck'):
            with self.assertRaises(SystemExit):
                helper.clean_url(bad)

    def test_settings_are_private(self):
        with tempfile.TemporaryDirectory() as d:
            helper.CONFIG = d + '/x/helper.json'
            helper.save({'url': 'https://a.example', 'key': 'k', 'allow': []})
            self.assertEqual(os.stat(helper.CONFIG).st_mode & 0o777, 0o600)
            helper.main(['allow', 'logs'])
            self.assertEqual(helper.load()['allow'], ['logs'])
            helper.main(['allow', 'nothing'])
            self.assertEqual(helper.load()['allow'], [])
            with self.assertRaises(SystemExit):
                helper.main(['allow', 'shell'])

    def test_reads_this_machine(self):
        m = helper.Machine().look()
        self.assertTrue(0 < m['memory']['used'] < m['memory']['total'] and 0 < m['disk']['used'] <= m['disk']['total'])


WANT = {'app': 'shop', 'group': 'shop', 'alias': 'shop', 'release': 1, 'image': 'ghcr.io/me/shop:1', 'digest': None, 'copies': 2, 'port': 8080, 'memory': 256, 'cpu': 0.5, 'check': None,
        'domains': ['shop.example.com'], 'env': [['KEY', 'very-secret', True]], 'volumes': [], 'command': [], 'login': None}


class Docker:
    """Just enough of Docker to publish on."""
    def __init__(self):
        self.all, self.networks, self.calls, self.n, self.reloads, self.breaks = {}, {}, [], 0, 0, None
        self.add('vuedeck-door', {'vuedeck.door': '1'}, True)

    def add(self, name, labels, running=False, body=None):
        self.n += 1
        self.all[f'id{self.n}'] = {'Name': name, 'Labels': labels, 'Running': running, 'Body': body}
        return f'id{self.n}'

    def __call__(self, method, path, body=None, **_):
        self.calls.append((method, path))
        what, _, ask = path.partition('?')
        part = what.split('/')
        c = self.all.get(part[2]) if len(part) > 2 else None
        if what == '/containers/json':
            want = json.loads(helper.urllib.parse.parse_qs(ask).get('filters', ['{}'])[0]).get('label', [''])[0]
            return json.dumps([{'Id': i, 'Names': ['/' + x['Name']], 'Labels': x['Labels'], 'State': 'running' if x['Running'] else 'exited'} for i, x in self.all.items() if want in [f'{k}={v}' for k, v in x['Labels'].items()]]).encode()
        if what == '/containers/create':
            return json.dumps({'Id': self.add(ask.split('=')[1], body['Labels'], body=body)}).encode()
        if part[1] == 'exec':
            return json.dumps({'ExitCode': 1 if self.breaks == 'door' else 0}).encode()
        if part[1] == 'networks' and method == 'GET':
            if len(part) == 2:
                return json.dumps(list(self.networks.values())).encode()
            if part[2] not in self.networks:
                raise helper.Refused(404)
            return json.dumps(self.networks[part[2]]).encode()
        if what == '/networks/create':
            self.networks[body['Name']] = body
        if part[1] == 'networks' and method == 'DELETE':
            del self.networks[part[2]]
        if what.startswith('/volumes'):
            return json.dumps({'Volumes': [{'Name': 'vd_shop_data', 'Labels': {'vuedeck.app': 'shop'}}, {'Name': 'other', 'Labels': None}]}).encode()
        if c and part[-1] == 'exec':
            self.reloads += 1
            return b'{"Id": "x"}'
        if c and method == 'GET':
            return json.dumps({'State': {'Running': c['Running'], 'ExitCode': 3}, 'NetworkSettings': {'Networks': {n: {'IPAddress': '127.0.0.1'} for n in self.networks}}}).encode()
        if c and part[-1] in ('start', 'stop'):
            c['Running'] = part[-1] == 'start' and not (self.breaks == 'start' and '-2-' in c['Name'])
        if c and method == 'DELETE':
            del self.all[part[2]]
        return b'{}'

    def names(self):
        return sorted(x['Name'] for x in self.all.values() if x['Running'])


class Publishes(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.docker = helper.docker = Docker()
        helper.STATE = self.dir.name
        os.makedirs(self.dir.name + '/sites')
        helper.pull = lambda d: {'Id': 'sha256:' + d['image'][-1] * 64, 'RepoDigests': ['ghcr.io/me/shop@sha256:' + d['image'][-1] * 64], 'Config': {}}
        helper.image_of = lambda ref: None
        helper.load = lambda: {'allow': self.allow}
        self.allow = ['publish']
        helper.answers = lambda *_: None
        helper.lines = lambda *_, **__: iter([('', 'ERROR with very-secret for sam@example.com')])
        self.p = helper.Publisher()

    def tearDown(self):
        helper.load = LOAD
        self.dir.cleanup()

    def put(self, **more):
        self.p.take('deploy', {**WANT, **more})
        self.p.work.get()()
        return self.p.news['shop']

    def test_strange_wishes(self):
        for bad in (None, [], {}, {**WANT, 'app': '../x'}, {**WANT, 'app': 'a\n'}, {**WANT, 'group': 'A'}, {**WANT, 'alias': 'a b'}, {**WANT, 'alias': 'vd-shop-1-1'}, {**WANT, 'alias': 'VueDeck-console'}, {**WANT, 'alias': 'acme.example'}, {**WANT, 'release': 0}, {**WANT, 'release': True}, {**WANT, 'copies': 11}, {**WANT, 'copies': 1.5},
                    {**WANT, 'image': 'x y'}, {**WANT, 'image': 'nginx\n'}, {**WANT, 'image': 'nginx?fromSrc=-'}, {**WANT, 'digest': 'latest'}, {**WANT, 'domains': ['a.example {']}, {**WANT, 'domains': ['a.example\n']},
                    {**WANT, 'domains': ['localhost']}, {**WANT, 'port': '80'}, {**WANT, 'port': -1}, {**WANT, 'check': '/a b'}, {**WANT, 'env': [['A=B', 'x', True]]}, {**WANT, 'env': [['A', 5, True]]}, {**WANT, 'env': {}},
                    {**WANT, 'volumes': [['data', '/data']]}, {**WANT, 'copies': 1, 'volumes': [['/etc', '/data']]}, {**WANT, 'copies': 1, 'volumes': [['data', '/a/../b']]}, {**WANT, 'copies': 1, 'volumes': [['data', 'b:ro']]},
                    {**WANT, 'memory': 0}, {**WANT, 'cpu': float('nan')}, {**WANT, 'command': 'sh'}, {**WANT, 'login': ['a']}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.p.take('deploy', bad)
        self.assertNotIn('Privileged', helper.wanted({**WANT, 'Privileged': True, 'HostConfig': {}}))
        for bad in (None, {'app': '../shop'}, {'app': 5}):
            with self.assertRaises(ValueError):
                self.p.take('undeploy', bad)
        with self.assertRaises(PermissionError):
            helper.do({'action': 'deploy', 'data': WANT}, ['logs', 'restart', 'errors'], self.p)
        self.assertEqual(self.docker.calls, [])

    def test_update_and_failure(self):
        self.assertEqual(self.put()['state'], 'live')
        self.assertEqual(self.docker.names(), ['vd-shop-1-1', 'vd-shop-1-2', 'vuedeck-door'])
        host = next(x['Body']['HostConfig'] for x in self.docker.all.values() if x['Body'])
        self.assertEqual((host['CapDrop'], host['SecurityOpt'], host['Memory'], host['MemorySwap']), (['ALL'], ['no-new-privileges:true'], 256 << 20, 256 << 20))
        self.assertTrue(not {'Binds', 'Privileged', 'PortBindings', 'PidMode', 'Devices'} & set(host))
        site = helper.read(helper.site_file('shop'))
        self.assertIn('reverse_proxy vd-shop-1-1:8080 vd-shop-1-2:8080 {', site)
        self.docker.breaks = 'start'
        news = self.put(release=2, image='ghcr.io/me/shop:2')
        self.assertEqual(news['state'], 'failed')
        self.assertIn('with code 3', news['text'])
        self.assertIn('ERROR with [hidden] for [email]', news['text'])
        self.assertEqual((self.docker.names(), helper.read(helper.site_file('shop'))), (['vd-shop-1-1', 'vd-shop-1-2', 'vuedeck-door'], site))
        self.docker.breaks = 'door'
        self.assertEqual(self.put(release=3)['state'], 'failed')
        self.assertEqual((self.docker.names(), helper.read(helper.site_file('shop'))), (['vd-shop-1-1', 'vd-shop-1-2', 'vuedeck-door'], site))
        self.docker.breaks = None
        self.assertEqual(self.put(release=4)['state'], 'live')
        self.assertEqual(self.docker.names(), ['vd-shop-4-1', 'vd-shop-4-2', 'vuedeck-door'])
        with self.assertRaises(ValueError):
            self.put(release=4)

    def test_kept_folder(self):
        data = {'copies': 1, 'volumes': [['data', '/data']]}
        self.put(**data)
        self.docker.breaks = 'start'
        self.docker.calls.clear()
        self.assertEqual(self.put(release=2, **data)['state'], 'failed')
        order = [p for m, p in self.docker.calls if p.endswith('/stop?t=10') or 'create?name' in p]
        self.assertEqual([p.split('/')[-1] for p in order], ['stop?t=10', 'create?name=vd-shop-2-1'], 'the old one stops first')
        self.assertEqual(self.docker.names(), ['vd-shop-1-1', 'vuedeck-door'], 'and comes back')

    def test_pause_and_remove(self):
        self.put()
        self.assertEqual(self.put(release=2, copies=0)['state'], 'live')
        self.assertEqual((self.docker.names(), os.path.exists(helper.site_file('shop'))), (['vuedeck-door'], False))
        self.put(release=3)
        self.p.undeploy('shop', False)
        self.assertEqual((self.docker.names(), self.docker.networks, helper.published(), self.p.look()), (['vuedeck-door'], {}, {}, []))
        self.assertNotIn(('DELETE', '/volumes/vd_shop_data'), self.docker.calls)
        self.put(release=4)
        self.p.undeploy('shop', True)
        self.assertEqual([p for m, p in self.docker.calls if m == 'DELETE' and 'volumes' in p], ['/volumes/vd_shop_data'])

    def test_stopped_in_the_middle(self):
        self.put()
        state, site = helper.published()['shop'], helper.read(helper.site_file('shop'))
        for switched, left in ((False, 'vd-shop-1-'), (True, 'vd-shop-2-')):
            helper.write(helper.app_file('shop'), json.dumps({**state, 'next': {**state, 'release': 2}}))
            helper.write(helper.site_file('shop'), site.replace('shop-1-', 'shop-2-') if switched else site)
            for i in (1, 2):
                self.docker.add(f'vd-shop-2-{i}', {'vuedeck.app': 'shop', 'vuedeck.release': '2'}, True)
            self.p.recover()
            self.assertEqual(self.docker.names(), [left + '1', left + '2', 'vuedeck-door'])
            self.assertEqual((self.p.news['shop']['state'], 'next' in helper.published()['shop']), ('live' if switched else 'failed', False))

    def test_counts_visits(self):
        def text(n, bad, le='+Inf', handler='subroute'):
            return ''.join(f'caddy_http_request_duration_seconds_bucket{{code="{c}",handler="{handler}",host="shop.example.com",method="GET",server="srv0",le="{le}"}} {x}\n' for c, x in ((200, n), (502, bad)))
        v, apps = helper.Visits(), {'shop.example.com': 'shop'}
        v.count(text(10, 1), apps)
        self.assertEqual(v.take('shop')['n'], 0, 'what was before us does not count')
        v.count(''.join(text(3, 1, x) for x in helper.TIMES[4:-1]) + text(14, 2) + text(99, 99, handler='reverse_proxy'), apps)
        self.assertEqual(v.take('shop'), {'n': 5, 'wrong': 0, 'bad': 1, 'times': [0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 1]})
        v.count(text(2, 0), apps)  # the door started again
        self.assertEqual(v.take('shop')['n'], 7)

    def test_labels_of_an_image_mean_nothing(self):
        image = helper.pull(WANT)
        evil = {'vuedeck.door': '1', 'vuedeck.app': 'other', 'com.docker.compose.project': 'vuedeck', 'fine': 'x'}
        helper.pull = lambda d: {**image, 'Config': {'Labels': evil}}
        self.docker.add('friendly', evil, True)  # somebody started it without VueDeck
        self.put()
        made = next(x for x in self.docker.all.values() if x['Body'])
        self.assertEqual(made['Labels'], {'vuedeck.door': '', 'vuedeck.app': 'shop', 'vuedeck.release': '1', 'vuedeck.image': WANT['image'], 'com.docker.compose.project': ''})
        self.assertEqual(helper.find_door(False), 'id1')
        self.assertEqual(helper.app_of('friendly', evil), None)
        net = next(iter(self.docker.networks.values()))
        self.assertRegex(net['Options']['com.docker.network.bridge.name'], r'^vdn[0-9a-f]{12}$')
        helper.pull = lambda d: {**image, 'Config': {'Labels': {'a': 'x' * 70_000}}}
        self.assertIn('too long', self.put(release=2)['text'])

    def test_permission_taken_back(self):
        self.put()
        self.allow = ['logs']
        self.assertIn('not allow', self.put(release=2)['text'])
        with self.assertRaises(PermissionError):
            self.p.undeploy('shop', True)
        self.assertEqual(self.docker.names(), ['vd-shop-1-1', 'vd-shop-1-2', 'vuedeck-door'])

    def test_only_our_images_go(self):
        dropped, pull = [], helper.pull
        helper.drop_image = lambda *x: dropped.append(x)
        helper.pull = lambda d: {**pull(d), 'ours': d['image'][-1] != '1'}
        for n in (1, 2, 3, 4):
            self.put(release=n, image=f'ghcr.io/me/shop:{n}')
        self.assertEqual(dropped, [('sha256:' + '2' * 64, 'ghcr.io/me/shop', '2')], 'the last two stay, and 1 was there before us')

    def test_a_failed_image_goes_too(self):
        dropped, pull = [], helper.pull
        helper.drop_image = lambda *x: dropped.append(x)
        helper.pull = lambda d: {**pull(d), 'ours': True}
        self.put()
        self.assertEqual(self.put(release=2, image='ghcr.io/me/shop:2', port=0)['state'], 'failed')
        self.put(release=3, digest='sha256:' + '1' * 64)  # back to the first one, which keeps its tag
        self.assertEqual(helper.published()['shop']['images'][0], ['sha256:' + '1' * 64, 'ghcr.io/me/shop', '1'])
        self.put(release=4, image='ghcr.io/me/shop:4')
        self.assertIn(('sha256:' + '2' * 64, 'ghcr.io/me/shop', '2'), dropped)

    def test_names_of_others_stay(self):
        cid, asked = 'sha256:' + 'a' * 64, []
        image = {'Id': cid, 'RepoTags': ['nginx:1', 'mine:keep'], 'RepoDigests': ['nginx@' + cid]}

        def docker(method, path, **_):
            asked.append(path)
            image['RepoTags'] = [x for x in image['RepoTags'] if path != '/images/docker.io/library/' + x]
            return b''
        helper.docker, helper.image_of = docker, lambda _: image
        DROP_IMAGE(cid, 'docker.io/library/nginx', '1')
        self.assertEqual((asked, image['RepoTags']), (['/images/docker.io/library/nginx:1'], ['mine:keep']))
        image['RepoTags'] = []
        DROP_IMAGE(cid, 'nginx', '1')
        self.assertEqual(asked[1:], ['/images/nginx@' + cid])

    def test_an_answer_without_end(self):
        import socket
        import threading
        with socket.create_server(('127.0.0.1', 0)) as s:
            def drip():
                c, _ = s.accept()
                try:
                    while True:
                        c.sendall(b'HTTP/1.1 100 Continue\r\n\r\n')
                        time.sleep(0.05)
                except OSError:
                    c.close()
            threading.Thread(target=drip, daemon=True).start()
            real, helper.threading.Timer = helper.threading.Timer, lambda _, do: real(0.5, do)
            began = time.monotonic()
            try:
                self.assertIn('nothing answers', ANSWERS('127.0.0.1', s.getsockname()[1], '/health'))
            finally:
                helper.threading.Timer = real
            self.assertLess(time.monotonic() - began, 3)

    def test_secrets_in_every_spelling(self):
        key = '-----BEGIN KEY-----\nabcdefghij"klmno\npqrstuvwxyz\n-----END KEY-----'
        said = [json.dumps({'key': key}), key.split('\n')[2], 'a=' + helper.urllib.parse.quote('p@ss w/rd'), *key.split('\n')]
        helper.lines = lambda *_, **__: iter([('', x) for row in said for x in row.split('\n')])
        out = helper.last_lines('x', {'env': [['K', key, True], ['P', 'p@ss w/rd', True]]})
        for x in ('klmno', 'pqrst', 'p%40ss', 'abcdef'):
            self.assertNotIn(x, out)

    def test_status_codes(self):
        odd = {int(x) for x in helper.ODD.split() if x.isdigit() and len(x) == 3}
        self.assertTrue({299, 499, 520} < odd and not {201, 404, 503} & odd)

    def test_news_is_told_once(self):
        self.put()
        self.assertEqual(self.p.look()[0]['news']['state'], 'live')
        self.p.told()
        self.assertEqual((self.p.look()[0]['news'], self.p.look()[0]['release']), (None, 1))


if __name__ == '__main__':
    unittest.main()

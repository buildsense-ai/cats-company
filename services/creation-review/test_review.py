"""Only runs against a private, throwaway, loopback catsco-artifacts server."""
import io
import hashlib
from PIL import Image
import os
import json
import time
import tempfile
import socket
import sqlite3
import subprocess
from pathlib import Path
from urllib.request import urlopen, Request
from urllib.error import HTTPError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from vault import Vault

class IdentityTest(unittest.TestCase):
    def test_verified_uid_only(self):
        with patch.object(server.os,'getenv',return_value=None):
            self.assertEqual(server.reviewer_ids(),{'1598','85','116','94','236','1043','300','2'})
        with patch.object(server.os,'getenv',return_value=''):
            self.assertFalse(server.reviewer_ids())
        with patch.object(server,'origin','https://account.test',create=True), patch.object(server,'read') as me:
            me.return_value={'uid':1598,'display_name':'A'}
            self.assertEqual(server.account('login')[0],'1598')
            me.assert_called_once_with('https://account.test/api/me','login')
            me.return_value={'uid':1599,'display_name':'1598'}
            self.assertNotIn(server.account('login')[0],{'1598'})
            me.return_value={'username':'1598'}
            with self.assertRaises(Problem):server.account('login')

import server
from artifacts import Problem,Registry

class PosterTest(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory=sqlite3.Row
        self.db.executescript(server.SCHEMA)
        self.db.execute("INSERT INTO submissions(seq,id,state,owner) VALUES(11,'app:poster','approved','artist')")
        self.db.execute('INSERT INTO shortlist VALUES(11)')
        self.db.commit()
        reviewers=patch.object(server,'admins',{'1598'},create=True)
        reviewers.start()
        self.addCleanup(reviewers.stop)
        stream=io.BytesIO()
        Image.new('RGB',(1250,730),'#f3c088').save(stream,format='JPEG')
        self.image=server.covers.encode(stream.getvalue())
        self.issue=dict(title='展览',subtitle='导语',order=[11],rev=0,design=dict(
            notes={'11':'本期推荐'},photo='hen',fit='hidden',upload=self.image,
            bg=dict(kind='image',upload=self.image,round=18),
            positions=dict(phone=dict(title=dict(x=50,ax=.5)),desktop=dict(title=dict(x=10,y=20)))))

    def call(self,op,body=None,uid='1598'):
        with self.db:
            return server.dispatch(self.db,(uid,'test',''),body or {},op,SimpleNamespace(verify=lambda r:None))

    def test_manual_save_can_select_only_approved_exhibits_atomically(self):
        with self.db:
            self.db.execute("INSERT INTO submissions(seq,id,state,owner) VALUES(12,'app:other','approved','artist')")
            self.db.execute("INSERT INTO submissions(seq,id,state,owner) VALUES(13,'app:pending','pending','artist')")
        issue = dict(title='周末',subtitle='来喝一碗汤。',order=[12,11],rev=0)
        save = dict(issue,add_candidates=[12])
        def chosen():
            return list(row[0] for row in self.db.execute('SELECT seq FROM shortlist ORDER BY seq'))
        with self.assertRaises(Problem):
            self.call('draft',issue)
        with self.assertRaises(Problem):
            self.call('draft',save,uid='other')
        for bad in [dict(save,order=[13],add_candidates=[13]),dict(save,add_candidates=[12,13]),
                    dict(save,add_candidates=[12,12]),dict(save,add_candidates=['12']),
                    dict(save,rev=1),dict(save,design={'bad':1})]:
            with self.assertRaises(Problem):
                self.call('draft',bad)
            self.assertEqual(chosen(),[11])
        self.assertIsNone(self.call('draft',save)['live'])
        self.assertEqual(chosen(),[11,12])
        result = self.call('publish',dict(save,rev=1))
        self.assertEqual(result['live']['order'],[12,11])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM review_log WHERE seq=12 AND action='select'").fetchone()[0],1)

    def test_manual_publish_checks_new_selections_before_shortlisting(self):
        with self.db:
            self.db.execute("DELETE FROM shortlist")
        issue = dict(title='展览',subtitle='导语',order=[11],rev=0,add_candidates=[11])
        def reject(row):
            raise Problem(409,'not live')
        with self.assertRaises(Problem), self.db:
            server.dispatch(self.db,('1598','test',''),issue,'publish',SimpleNamespace(verify=reject))
        self.assertIsNone(self.db.execute('SELECT seq FROM shortlist').fetchone())
        self.assertEqual(self.call('publish',issue)['live']['order'],[11])

    def test_roundtrip_and_private_layers(self):
        state=self.call('draft',self.issue)
        self.assertIsNone(self.call('gallery',uid='')['issue'])
        self.assertEqual(state['draft']['design']['positions'],self.issue['design']['positions'])
        with self.assertRaises(Problem):
            self.call('publish',self.issue)
        self.call('publish',dict(state['draft'],rev=1))
        public=self.call('gallery',uid='')['issue']['design']
        self.assertNotIn('upload',public)
        self.assertTrue(public['bg']['upload'].startswith(server.covers.PREFIX))
        self.assertEqual(public['notes'],{'11':'本期推荐'})
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM issue_images').fetchone()[0],1)
        self.call('draft',dict(self.issue,rev=2,title='未公开'))
        self.assertEqual(self.call('gallery',uid='')['issue']['title'],'展览')
        self.call('withdraw',dict(rev=3))
        self.assertIsNone(self.call('gallery',uid='')['issue'])

    def test_preview_omits_exhibition_until_its_own_works_are_verified(self):
        state = self.call('draft', self.issue)
        self.call('publish', dict(state['draft'], rev=1))
        self.db.execute("INSERT INTO submissions(seq,id,state,owner) VALUES(12,'app:other','approved','artist')")
        release = Event()
        self.addCleanup(release.set)
        previews = []
        def verify(row):
            if row['seq'] == 11:
                release.wait(3)
        def preview(data):
            previews.append(data)
            release.set()
        with patch.object(server, 'PREVIEW_AFTER', .04):
            result = server.dispatch(self.db, ('', '', ''), {}, 'gallery', SimpleNamespace(verify=verify), preview)
        self.assertIsNone(previews[0]['issue'])
        self.assertEqual([r['seq'] for r in previews[0]['items']], [12])
        self.assertEqual(result['issue']['order'], [11])
        self.assertEqual([r['seq'] for r in result['items']], [12, 11])

    def test_likes_are_public_by_name_only_and_reversible(self):
        value=dict(seq=11,enabled=True)
        with self.assertRaises(Problem):
            self.call('like',value,uid='')
        for _ in range(2):
            stats=self.call('like',value,uid='member')
            self.assertEqual((stats['likes'],stats['liked']),(1,True))
        self.assertTrue(self.call('gallery',uid='member')['items'][0]['liked'])
        self.assertFalse(self.call('gallery',uid='other')['items'][0]['liked'])
        self.assertEqual(self.call('gallery',uid='')['items'][0]['likes'],1)
        view=self.call('admirers',dict(seq=11),uid='')
        self.assertEqual(view,dict(likes=1,liked=False,names=['test'],next=None))
        self.assertFalse(self.call('like',dict(seq=11,enabled=False),uid='member')['liked'])
        self.assertEqual(self.call('admirers',dict(seq=11))['names'],[])
        self.db.execute("UPDATE submissions SET state='removed' WHERE seq=11")
        self.db.commit()
        for op in ['admirers','like','open']:
            with self.assertRaises(Problem):
                self.call(op,value)

    def test_reference_uses_verified_urls_only(self):
        self.db.execute("UPDATE submissions SET url='https://example.org/one',title='One' WHERE seq=11")
        self.db.commit()
        ref=dict(seq=11,reference=True,repository='https://untrusted.invalid')
        self.assertEqual(self.call('open',ref),dict(title='One',url='https://example.org/one'))
        self.db.execute("UPDATE submissions SET id='art_real',commit_id=? WHERE seq=11",('d'*40,))
        self.db.commit()
        with patch.object(server,'registry',SimpleNamespace(base='https://example.org'),create=True):
            self.assertEqual(self.call('open',ref)['repository'],'https://example.org/git/art_real.git')
            self.assertEqual(self.call('open',ref)['revision'],'d'*40)
            self.assertEqual(self.call('open',dict(seq=11)),dict(url='https://example.org/one'))

    def test_exhibit_is_checked_and_shared_only_on_publish(self):
        exhibit=dict(layout='zine',material='grain',motion='rise',accent='#ca4829',
                     story='下班以后',closing='下次见',chapters={'11':'第一站'},features={'11':True})
        for bad in [dict(layout='custom'),dict(style='url(x)'),dict(features={'11':1}),
                    dict(chapters={'22':'未入选'}),dict(story='长'*241),dict(accent='red')]:
            with self.assertRaises(Problem):
                self.call('draft',dict(self.issue,design=dict(exhibit=bad)))
        draft=self.call('draft',dict(self.issue,design=dict(exhibit=exhibit)))
        self.assertIsNone(self.call('gallery',uid='')['issue'])
        self.call('publish',dict(draft['draft'],rev=draft['rev']))
        self.assertEqual(self.call('gallery',uid='')['issue']['design']['exhibit'],exhibit)

    def test_invalid_design_is_not_saved(self):
        with self.assertRaises(Problem):
            self.call('publish',self.issue,uid='artist')
        for design in [dict(bg=dict(upload='https://invalid.test/')),dict(upload=server.covers.encode(b'bad')),
                       dict(positions=dict(phone=dict(title=dict(x=101)))),dict(font=4),dict(paper='url(x)'),
                       dict(notes={'12':'未选中'}),dict(html='invalid')]:
            with self.subTest(design=design),self.assertRaises(Problem):
                self.call('draft',dict(self.issue,design=design))
        self.assertEqual(self.call('queue')['board']['rev'],0)
        server.curation.check_size(dict(design=dict(upload='x'*18000)),'draft')
        with self.assertRaises(Problem):
            server.curation.check_size(dict(design=dict(notes={'11':'x'*18000})),'draft')


class ReviewTest(unittest.TestCase):
    def setUp(self):
        if not all(os.getenv(key) for key in ('ART_SERVER','ART_CLI')):
            self.skipTest('Set ART_SERVER and ART_CLI to test against the real local registry')
        temp=tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            port=s.getsockname()[1]
        base='http://127.0.0.1:'+str(port)
        self.env=dict(os.environ,ARTIFACT_SERVER_URL=base,ARTIFACT_TOKEN='alice-token')
        proc=subprocess.Popen([os.environ['ART_SERVER'],'--addr',f'127.0.0.1:{port}','--app-domain','app.localhost',
                               '--scheme','http','--runtime','none','--data-dir',self.root/'data'],stderr=subprocess.DEVNULL)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.terminate)
        for _ in range(60):
            try:
                with urlopen(base+'/healthz',timeout=1): break
            except OSError: time.sleep(.08)
        server.registry=Registry(base,f'app.localhost:{port}',True)
        server.admins=server.reviewer_ids()
        self.path=self.root/'test.db'
        with sqlite3.connect(self.path) as db: db.executescript(server.SCHEMA)
        db.close()
        self.key=self.cmd('create','sample','--visibility','public')['id']
        self.src=self.root/'release'
        self.src.mkdir()
        (self.src/'artifact.json').write_text('{"name":"sample"}')
        (self.src/'style.css').write_text('p {color:green}')
    def cmd(self,*args):
        return json.loads(subprocess.check_output([os.environ['ART_CLI'],*args,'--json'],env=self.env))
    def deploy(self,text):
        (self.src/'index.html').write_text('<html>'+text+'</html>')
        return self.cmd('deploy',self.key,self.src)['release']['id']
    def call(self,uid,op,**payload):
        db=sqlite3.connect(self.path)
        db.row_factory=sqlite3.Row
        try:
            with db: return server.dispatch(db,(uid,uid,uid+'-token'),payload,op)
        finally:db.close()
    def denied(self,status,*args,**kw):
        with self.assertRaises(Problem) as ctx:self.call(*args,**kw)
        self.assertEqual(ctx.exception.args[0],status)
    def test_real_version_drift(self):
        v=self.deploy('first')
        form=dict(id=self.key,release=v,title='Example',category='生活',brief='hello',instructions='open',consent=True)
        self.denied(403,'charlie','apply',**form)
        seq=self.call('alice','apply',**form)['seq']
        self.denied(409,'alice','apply',**form)
        self.denied(403,'alice','approve',seq=seq)
        self.denied(403,'bob','queue')
        self.denied(403,'1599','queue',admin=True,reviewer='1598')
        for op in ['source','approve','queue','candidate','draft','publish','withdraw','remove']:
            self.denied(403,'alice',op,seq=seq,reviewer='1598')
        for reviewer in server.reviewer_ids():
            self.assertEqual(self.call(reviewer,'queue')['uid'],reviewer)
        self.denied(403,'charlie','source',seq=seq)
        self.denied(404,'charlie','open',seq=seq)
        form['release']=self.deploy('second')
        self.denied(409,'1598','approve',seq=seq)
        self.assertIn('first',self.call('1598','source',seq=seq,file='index.html')['text'])
        self.call('1598','return',seq=seq,note='new build')
        seq=self.call('alice','apply',**form)['seq']
        self.call('1598','approve',seq=seq)
        self.denied(409,'1598','approve',seq=seq)
        public=self.call('charlie','gallery')['items']
        self.assertEqual(len(public),1)
        self.assertFalse({'code','commit_id','note','reviewer','owner'} & set(public[0]))
        self.assertIn('sample.app.localhost',self.call('charlie','open',seq=seq)['url'])
        self.deploy('third')
        self.assertEqual(self.call('charlie','gallery')['items'],[])
        self.denied(409,'charlie','open',seq=seq)
        self.call('1598','remove',seq=seq,note='retired')
        self.denied(404,'charlie','open',seq=seq)

    def test_internal_self_review(self):
        release=self.deploy('first')
        form=dict(id=self.key,release=release,title='Tiny app',category='趣味',brief='test',instructions='go',consent=True)
        self.denied(400,'alice','apply',**{**form,'consent':False})
        seq=self.call('alice','apply',**form)['seq']
        self.denied(400,'1598','return',seq=seq,note=' ')
        self.call('1598','return',seq=seq,note='说明操作方式')
        seq=self.call('alice','apply',**form)['seq']
        issue=dict(title='展览',subtitle='导语',order=[seq],rev=0)
        self.denied(409,'1598','publish',**issue)
        self.denied(403,'alice','approve',seq=seq,reviewer='1598')
        with patch.object(server,'admins',{'1598','alice'}):
            self.call('alice','approve',seq=seq,candidate=True)
        item=self.call('1598','queue')['items'][0]
        self.assertEqual(item['owner'],item['reviewer'])
        self.assertEqual(item['log'][0]['actor'],'alice')
        self.denied(403,'alice','draft',**issue)
        self.denied(400,'1598','draft',**{**issue,'order':[seq,seq]})
        self.call('1598','draft',**issue)
        self.assertIsNone(self.call('charlie','gallery')['issue'])
        self.denied(409,'1598','publish',**issue)
        issue['rev']=1
        self.call('1598','publish',**issue)
        self.assertEqual(self.call('charlie','gallery')['issue']['order'],[seq])
        self.denied(409,'1598','candidate',enabled=False,seq=seq)
        self.call('1598','withdraw',rev=2)
        self.denied(409,'charlie','open',seq=seq,show=[seq])
        self.assertEqual(len(self.call('charlie','gallery')['items']),1)
        issue['rev']=3
        self.call('1598','publish',**issue)
        self.call('1598','remove',seq=seq,note='撤下')
        self.assertIsNone(self.call('charlie','gallery')['issue'])
        self.assertFalse(self.call('1598','queue')['items'][0]['candidate'])
        self.denied(404,'charlie','open',seq=seq)
        self.assertEqual(len(self.call('1598','queue')['items'][0]['log']),2)

def serve_local(test, handler):
    httpd=ThreadingHTTPServer(('127.0.0.1',0),handler)
    thread=Thread(target=httpd.serve_forever,daemon=True)
    test.addCleanup(httpd.server_close)
    test.addCleanup(thread.join)
    test.addCleanup(httpd.shutdown)
    thread.start()
    return 'http://127.0.0.1:'+str(httpd.server_port)


class GalleryLoadingTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'db'
        db = sqlite3.connect(self.path)
        self.addCleanup(db.close)
        self.db = db
        db.row_factory = sqlite3.Row
        db.executescript(server.SCHEMA)
        db.executemany("INSERT INTO submissions(seq,id,state,owner) VALUES(?,?,'approved','artist')",
                       [(1, 'app:quick'), (2, 'app:slow'), (3, 'app:private')])
        db.commit()
        config = patch.multiple(server, create=True, admins={'1598'}, args=SimpleNamespace(db=self.path),
                                origin='https://account.test', registry=None, PREVIEW_AFTER=.04)
        config.start()
        self.addCleanup(config.stop)
        self.release = Event()
        self.addCleanup(self.release.set)

    def verify(self, row):
        if row['seq'] == 2:
            self.release.wait(3)
        if row['seq'] == 3:
            raise Problem(403, 'private')

    def test_preview_arrives_before_slow_work_and_rechecks_removal(self):
        url = serve_local(self, server.Handler) + '/qingjian-review/api/gallery'
        headers = {'Content-Type': 'application/json', 'Accept': server.STREAM_TYPE}
        with patch.object(Vault, 'verify', side_effect=self.verify) as verify:
            with urlopen(Request(url, b'{}', headers), timeout=4) as response:
                self.assertEqual(response.headers.get_content_type(), server.STREAM_TYPE)
                self.assertEqual(response.headers['X-Accel-Buffering'], 'no')
                first = json.loads(response.readline())
                self.assertTrue(first['partial'])
                self.assertEqual([r['seq'] for r in first['items']], [1])
                self.assertNotIn('owner', first['items'][0])
                with self.db:
                    self.db.execute("UPDATE submissions SET state='removed' WHERE seq=1")
                self.release.set()
                final = json.loads(response.readline())
                self.assertFalse(final.get('partial'))
                self.assertFalse(final['incomplete'])
                self.assertEqual([r['seq'] for r in final['items']], [2])
                self.assertEqual(verify.call_count, 3)
            # Old clients still get exactly one ordinary JSON response.
            del headers['Accept']
            with urlopen(Request(url, b'{}', headers), timeout=4) as response:
                self.assertEqual(response.headers.get_content_type(), 'application/json')
                self.assertEqual(json.load(response), final)

    def test_timeout_keeps_verified_works_and_does_not_wait_for_the_slowest(self):
        with patch.object(server, 'LISTING_TIMEOUT', .15):
            result = server.dispatch(self.db, ('', '', ''), {}, 'gallery', SimpleNamespace(verify=self.verify))
        self.assertTrue(result['incomplete'])
        self.assertEqual([r['seq'] for r in result['items']], [1])

    def test_only_pinned_editorial_releases_skip_the_queue_during_their_valid_window(self):
        slug, commit, *_ = server.programme.WORKS[0]
        key = ('app:' + slug, commit)
        self.db.execute("UPDATE submissions SET id=?,commit_id=?,owner='editorial' WHERE seq=1", key)
        with patch.dict(server.verified_until, {key: time.monotonic()+30}), patch.object(Vault, 'verify') as verify:
            def read():
                return server.dispatch(self.db, ('', '', ''), {}, 'gallery', Vault('', None, '', ''))
            self.assertEqual(len(read()['items']), 3)
            self.assertEqual(verify.call_count, 2)
            self.db.execute("UPDATE submissions SET owner='artist' WHERE seq=1")
            self.assertEqual(len(read()['items']), 3)
            self.assertEqual(verify.call_count, 5)
            self.db.execute("UPDATE submissions SET state='removed' WHERE seq=1")
            self.assertEqual(len(read()['items']), 2)

    def test_incomplete_upstream_read_is_isolated(self):
        def verify(row):
            if row['seq'] == 2:
                raise server.HTTPException('connection closed')
        result = server.dispatch(self.db, ('', '', ''), {}, 'gallery', SimpleNamespace(verify=verify))
        self.assertTrue(result['incomplete'])
        self.assertEqual([r['seq'] for r in result['items']], [3, 1])


class PilotHTTPTest(unittest.TestCase):
    def test_pilot_with_real_release_and_workbench_adapter(self):
        if not all(os.getenv(key) for key in ('ART_SERVER','ART_CLI')):
            self.skipTest('Set ART_SERVER and ART_CLI for a real local git release')
        root=tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(root.cleanup)
        folder=Path(root.name)
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            port=s.getsockname()[1]
        base=f'http://127.0.0.1:{port}'

        class LocalAccount(BaseHTTPRequestHandler):
            def log_message(self,*args): pass
            def reply(self,data):
                self.send_response(200)
                self.send_header('Content-Type','application/json')
                self.end_headers()
                self.wfile.write(json.dumps(data).encode())

            def do_POST(self):
                accepted=self.headers.get('Authorization')=='Bearer test-session'
                self.reply(dict(authenticated=accepted,user_id='1598' if accepted else ''))

            def do_GET(self):
                auth=self.headers.get('Authorization')
                if self.path=='/api/me':
                    return self.reply(dict(uid=1598 if auth=='Bearer test-session' else 1600))
                if self.path=='/api/v1/artifact-v2/apps?mine=true&visibility=public':
                    req=Request(base+'/v1/apps?mine=true&visibility=public',headers={'Authorization':auth})
                    with urlopen(req,timeout=5) as response:
                        return self.reply(dict(apps=json.load(response)['artifacts']))
                self.reply(dict(agents=[],apps=[]))

        account=serve_local(self,LocalAccount)
        proc=subprocess.Popen([os.environ['ART_SERVER'],'--addr',f'127.0.0.1:{port}',
            '--app-domain','app.localhost','--scheme','http','--runtime','none','--data-dir',folder/'data',
            '--auth-mode','http','--auth-url',account+'/verify','--handoff-secret',os.urandom(32).hex()],
            stderr=subprocess.DEVNULL)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.terminate)
        for _ in range(70):
            try:
                with urlopen(base+'/healthz',timeout=1): break
            except OSError: time.sleep(.08)
        def cli(*args):
            env=dict(os.environ,ARTIFACT_SERVER_URL=base,ARTIFACT_TOKEN='test-session')
            return json.loads(subprocess.check_output([os.environ['ART_CLI'],*args,'--json'],env=env))
        key=cli('create','pilot','--visibility','public')['id']
        src=folder/'code'
        src.mkdir()
        (src/'artifact.json').write_text('{"name":"pilot"}')
        (src/'index.html').write_text('<h1>testing</h1>')
        (src/'main.js').write_text('console.log(1598)')
        version=cli('deploy',key,src)['release']['id']
        db=folder/'db'
        conn=sqlite3.connect(db)
        conn.executescript(server.SCHEMA)
        conn.close()
        config=patch.multiple(server,create=True,admins={'1598'},args=SimpleNamespace(db=db),
                              origin=account,registry=Registry(base,'app.localhost',True,platform=account))
        config.start()
        self.addCleanup(config.stop)
        endpoint=serve_local(self,server.Handler)+'/qingjian-review/api/'
        def post(action,token='test-session',**payload):
            req=Request(endpoint+action,data=json.dumps(payload).encode(),headers={
                'Content-Type':'application/json',**({'Authorization':'Bearer '+token} if token else {})})
            with urlopen(req,timeout=20) as response: return json.load(response)
        self.assertFalse(post('gallery',token='other-session')['admin'])
        self.assertFalse(post('gallery',token='')['admin'])
        for op in ['mine','apply','queue','approve','source','candidate','remove','publish']:
            with self.assertRaises(HTTPError) as error: post(op,token='')
            error.exception.close()
            self.assertEqual(error.exception.code,401)
        for op in ('queue','approve','source','publish'):
            with self.assertRaises(HTTPError) as error: post(op,token='other-session')
            error.exception.close()
            self.assertEqual(error.exception.code,403)
        result=post('mine')
        self.assertEqual(result['issues'],[])
        self.assertEqual([(r['id'],r['release']) for r in result['works']],[(key,version)])
        seq=post('apply',id=key,release=version,title='pilot',category='生活',brief='demo',instructions='open',consent=True)['seq']
        self.assertEqual(post('source',seq=seq,file='main.js')['text'],'console.log(1598)')
        post('approve',seq=seq,candidate=True)
        self.assertEqual(post('queue')['items'][0]['reviewer'],'1598')
        self.assertEqual(post('gallery',token='')['items'][0]['id'],key)
        self.assertEqual(post('open',seq=seq)['url'],result['works'][0]['url'])


class VaultTest(unittest.TestCase):
    def setUp(self):
        self.platform='https://account.test'
        self.registry=Registry('https://api.test:18443','app.test',False,platform=self.platform)
        server.admins={'1598'}
        self.db=sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory=sqlite3.Row
        self.db.executescript(server.SCHEMA)
        self.app=dict(id='note',title='Note',creator_uid=1598,url='https://artifact.catsco.cn/note/',
                      updated_at='2026-12-01',visibility='public')
        self.upload=dict(id='play',uploader_uid=1598,kind='html',title='Play',
                         url='https://agent-20.artifacts.catsco.fun:19991/artifacts/by-agent/20/play/latest/')
        self.data={
            '/api/artifacts/apps':{'apps':[self.app,dict(self.app,creator_uid=4,id='shared',url='https://artifact.catsco.cn/shared/'),
                dict(self.app,id='secret',url='https://artifact.catsco.cn/secret/',visibility='private'),
                dict(self.app,id='outside',url='https://outside.test/outside/')]},
            '/api/agents?relation=owner':{'agents':[dict(uid=20,relation='owner')]},
            '/api/agents/20/artifacts?status=active':{'artifacts':[self.upload,dict(self.upload,uploader_uid=6),
                dict(self.upload,url='https://outside.test/page/')]},
        }
        def mock_read(url,token):
            self.assertTrue(url.startswith(self.platform+'/api/'))
            self.assertEqual(token,'session')
            return self.data[url[len(self.platform):]]
        self.read=patch('vault.read',side_effect=mock_read)
        self.fetch=self.read.start()
        self.addCleanup(self.read.stop)
        self.vault=Vault(self.platform,None,'1598','session')

    def call(self,action,**body):
        with self.db:
            return server.dispatch(self.db,('1598','A','session'),body,action,self.vault)

    def paths(self):
        return [call.args[0][len(self.platform):] for call in self.fetch.call_args_list]

    def test_mine_never_queries_other_robots_even_with_a_mixed_roster(self):
        # Older servers may ignore the owner filter and return the full roster.
        self.data['/api/agents?relation=owner']['agents'] += [
            dict(uid=21,relation='friend'), dict(uid=22), dict(uid=23,relation='shared'),
            dict(uid=24,relation='friend',is_owner=True), dict(id=25,is_owner=True),
            dict(uid=26,relation='owner',owner_id=7), dict(uid=27,relation='owner',is_owner=False),
            dict(uid=20,relation='owner'), dict(uid=1598,relation='owner'),
        ]
        self.data['/api/agents/25/artifacts?status=active']={'artifacts':[]}
        self.vault.registry=self.registry
        with patch('artifacts.read',return_value=dict(apps=[])):
            result=self.call('mine')
        self.assertEqual([w['id'] for w in result['works']],['app:note','upload:20:play'])
        self.assertEqual(result['issues'],[])
        self.assertCountEqual(self.paths(),['/api/artifacts/apps','/api/agents?relation=owner',
            '/api/agents/20/artifacts?status=active','/api/agents/25/artifacts?status=active'])

    def test_unavailable_owned_robot_keeps_other_works_and_warns(self):
        self.data['/api/agents?relation=owner']['agents'].append(dict(uid=25,relation='owner'))
        self.vault.registry=self.registry
        with patch('artifacts.read',return_value=dict(apps=[])):
            result=self.call('mine')
        self.assertEqual([w['id'] for w in result['works']],['app:note','upload:20:play'])
        self.assertEqual(result['issues'],['部分机器人仓库暂时无法读取，请刷新重试。'])

    @patch('vault.public_page')
    def test_submit_rechecks_robot_ownership_before_reading_a_prior_selection(self,page):
        work=next(w for w in self.call('mine')['works'] if w['id']=='upload:20:play')
        self.data['/api/agents?relation=owner']['agents']=[dict(uid=20,relation='friend')]
        self.fetch.reset_mock()
        with self.assertRaises(Problem) as err:
            self.call('apply',id=work['id'],release=work['release'],title='Play',category='趣味',
                      brief='short',instructions='play',consent=True)
        self.assertEqual(err.exception.args[0],403)
        self.assertEqual(self.paths(),['/api/agents?relation=owner'])
        page.assert_not_called()
        self.assertEqual(self.db.execute('SELECT count(*) FROM submissions').fetchone()[0],0)

    def test_missing_app_does_not_fall_back_to_scanning_robots(self):
        with self.assertRaises(Problem) as err:
            self.vault.lookup('app:missing')
        self.assertEqual(err.exception.args[0],403)
        self.assertEqual(self.paths(),['/api/artifacts/apps'])

    @patch('vault.public_page',return_value=b'<html>one</html>')
    def test_cover_and_cross_account_legacy_review(self,page):
        work=self.call('mine')['works'][0]
        def other(uid,op,**body):
            with self.db:
                return server.dispatch(self.db,(uid,'B',''),body,op,Vault(self.platform,None,uid,''))
        form=dict(id=work['id'],release=work['release'],title='Example',category='趣味',
                  brief='example',instructions='open',consent=True)
        def jpeg(size):
            f=io.BytesIO()
            Image.new('RGB',size).save(f,'JPEG')
            return server.covers.encode(f.getvalue())
        for value in ['https://example.com/',server.covers.encode(b'hello'),jpeg((1,1)),
                      server.covers.encode(bytes(server.covers.LIMIT+1))]:
            with self.assertRaises(Problem):
                self.call('apply',cover=value,**form)
        page.assert_not_called()
        server.admins=server.reviewer_ids()-{'1598'}
        seq=self.call('apply',cover=jpeg((960,540)),**form)['seq']
        self.assertFalse(other('','gallery')['items'])
        with self.assertRaises(Problem): other('','cover',seq=seq)
        with self.assertRaises(Problem): self.call('approve',seq=seq)
        thumb=other('85','queue')['items'][0]['cover']
        self.assertTrue(thumb.startswith(server.covers.PREFIX))
        other('85','approve',seq=seq,candidate=True)
        self.assertEqual(other('','gallery')['items'][0]['cover'],thumb)
        self.assertTrue(other('','cover',seq=seq)['cover'].startswith(server.covers.PREFIX))
        self.assertEqual(other('1600','open',seq=seq)['url'],work['url'])
        other('94','publish',rev=0,title='精选',subtitle='本期',order=[seq])
        page.return_value=b'<html>changed</html>'
        with self.assertRaises(Problem): other('','open',seq=seq)
        self.assertIsNone(other('','gallery')['issue'])
        other('116','remove',seq=seq,note='撤下')
        page.return_value=b'<html>one</html>'
        with self.assertRaises(Problem): other('','cover',seq=seq)

    @patch('programme.public_page',return_value=b'<html>published</html>')
    def test_opening_selection_is_pinned_and_never_resurrects(self,page):
        release=hashlib.sha256(page.return_value).hexdigest()
        rows=[('first',release,'第一件','趣味','短句','介绍'),('second','changed','第二件','学习','短句','介绍')]
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root, patch.object(server.programme,'WORKS',rows):
            path=Path(root)/'db'
            db=sqlite3.connect(path)
            try:
                db.executescript(server.SCHEMA)
                server.programme.install(path)
                self.assertEqual(db.execute("SELECT id,state FROM submissions").fetchall(),[('app:first','approved')])
                db.execute("UPDATE submissions SET state='removed'")
                db.commit()
                server.programme.install(path)
                self.assertEqual(db.execute('SELECT state FROM submissions').fetchall(),[('removed',)])
            finally:
                db.close()

    def test_signed_catalogue_only_shows_owned_live_public_releases(self):
        self.vault.registry=self.registry
        app=dict(id='art_demo',slug='demo',owner_id='1598',visibility='public',
                 url='https://demo.app.test:18443/',live_release_id='v1')
        with patch('artifacts.read',return_value=dict(apps=[app,dict(app,owner_id=9),
                 dict(app,visibility='private'),dict(app,live_release_id=None),
                 dict(app,url='https://demo.app.test.outside.test')])) as fetch:
            result=self.call('mine')
            fetch.assert_called_once_with(self.platform+'/api/v1/artifact-v2/apps?mine=true&visibility=public','session')
        self.assertEqual([w['id'] for w in result['works']],['art_demo','app:note','upload:20:play'])
        self.assertEqual(len(result['issues']),1)
        self.assertEqual(result['works'][0]['url'],'https://demo.app.test:18443')

    def test_partial_failure_does_not_hide_workbench(self):
        self.vault.registry=self.registry
        with patch('artifacts.read',side_effect=Problem(502,'offline')):
            result=self.call('mine')
            self.assertTrue(result['issues'])
            self.assertEqual(len(result['works']),2)
        for key in ['app:shared','app:secret','app:outside']:
            with self.assertRaises(Problem):
                self.vault.capture(key,'forged','1598','session')

    @patch('vault.public_page',return_value=b'<html>one</html>')
    def test_local_self_review_with_both_workbench_sources(self,page):
        for work in self.call('mine')['works']:
            seq=self.call('apply',id=work['id'],release=work['release'],url='https://ignored.test/',
                          title=work['title'],category='趣味',brief='short',instructions='play',consent=True)['seq']
            page.assert_called_with(work['url'])
            self.assertEqual(self.call('source',seq=seq,file='index.html')['text'],'<html>one</html>')
            self.call('approve',seq=seq,candidate=True)
            self.assertEqual(self.call('open',seq=seq)['url'],work['url'])
        self.assertEqual(len(self.call('gallery')['items']),2)
        self.call('publish',rev=0,title='展览',subtitle='导语',order=[1,2])
        self.app['visibility']='private'
        self.assertIsNone(self.call('gallery')['issue'])
        self.assertEqual(len(self.call('gallery')['items']),1)
        page.return_value=b'<html>new version</html>'
        self.assertEqual(self.call('gallery')['items'],[])
        with self.assertRaises(Problem): self.call('open',seq=2)
        with self.assertRaises(Problem): self.call('publish',rev=1,title='A',subtitle='B',order=[2])


if __name__=='__main__':unittest.main()

"""Only runs against a private, throwaway, loopback catsco-artifacts server."""
import os
import json
import time
import tempfile
import socket
import sqlite3
import subprocess
from pathlib import Path
from urllib.request import urlopen
import unittest
from unittest.mock import patch

class IdentityTest(unittest.TestCase):
    def test_verified_uid_only(self):
        with patch.object(server.os,'getenv',return_value=None):
            self.assertEqual(server.reviewer_ids(),{'1598'})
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
        self.pilot=patch.object(server,'pilot',{'1598','alice','bob','charlie','1599'})
        self.pilot.start()
        self.addCleanup(self.pilot.stop)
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
        with patch.object(server,'pilot',{'1598'}):
            for op in ['gallery','mine','open','apply','source','approve','queue','candidate','draft','publish','withdraw','remove']:
                self.denied(403,'alice',op,seq=seq,reviewer='1598')
            self.assertEqual(self.call('1598','queue')['uid'],'1598')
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

if __name__=='__main__':unittest.main()

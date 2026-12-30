"""Review queue for existing public Artifact releases. No user-provided code or URLs."""
import argparse
import base64
from concurrent.futures import ALL_COMPLETED, FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import closing
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
from threading import Lock, Thread
from time import monotonic
import covers
import programme
import curation
import sqlite3
import zipfile
from artifacts import Registry,Problem,check,read,is_id
from vault import Vault

PUBLIC_READ = ('gallery', 'open', 'cover', 'admirers')
# Per process, not per visitor. Only the finite, pinned opening programme
# shares successful checks between page listings. Opening always verifies live.
checks = ThreadPoolExecutor(max_workers=5)
PREVIEW_AFTER = 0.6
LISTING_TIMEOUT = 12
STREAM_TYPE = "application/x-ndjson"
editorial_checks = {('app:' + work[0], work[1]): Lock() for work in programme.WORKS}
verified_until = {}


def verify_listing(source, item):
    key = (item['id'], item['commit_id'])
    lock = editorial_checks.get(key) if item['owner'] == 'editorial' else None
    if lock is None:
        return source.verify(item)
    with lock:
        if verified_until.get(key, 0) <= monotonic():
            source.verify(item)
            verified_until[key] = monotonic() + 30

BASE='/qingjian-review/'
SCHEMA=curation.SCHEMA+"""
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS submissions(
 seq INTEGER PRIMARY KEY, id TEXT NOT NULL, owner TEXT NOT NULL,
 author TEXT, url TEXT, release TEXT, version INTEGER, commit_id TEXT, mode TEXT,
 title TEXT, category TEXT, brief TEXT, instructions TEXT, digest TEXT, code BLOB,
 state TEXT NOT NULL DEFAULT 'pending', note TEXT DEFAULT '', submitted TEXT DEFAULT CURRENT_TIMESTAMP,
 reviewer TEXT, decided TEXT);
CREATE TABLE IF NOT EXISTS work_likes(
 n INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL REFERENCES submissions(seq),
 uid TEXT NOT NULL, display_name TEXT NOT NULL, UNIQUE(seq,uid));
CREATE INDEX IF NOT EXISTS work_likes_recent ON work_likes(seq,n DESC);
CREATE TABLE IF NOT EXISTS submission_covers(
 seq INTEGER PRIMARY KEY REFERENCES submissions(seq), jpeg BLOB NOT NULL, thumb BLOB NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON submissions(id) WHERE state='pending';
CREATE UNIQUE INDEX IF NOT EXISTS one_visible ON submissions(id) WHERE state='approved';
"""
PUBLIC='seq,id,author,version,title,category,brief,instructions,mode'
PRIVATE=PUBLIC+',owner,url,release,commit_id,digest,state,note,submitted,decided'
def field(body,key,n):
    s=body.get(key,'')
    check(isinstance(s,str) and 0<len(s.strip())<=n,'请检查表单或审核意见')
    return s.strip()

def reviewer_ids():
    # Override the deployment file explicitly, including an empty emergency deny list.
    override = os.getenv('REVIEW_UIDS')
    raw = (override.split() if override is not None else
           json.loads(Path(__file__).with_name('reviewers.json').read_text(encoding='utf-8')))
    if not isinstance(raw,list) or not all(isinstance(v,str) and re.fullmatch('[1-9][0-9]*',v) for v in raw):
        raise ValueError('Expected a list of numeric reviewer UIDs')
    return set(raw)

def account(token):
    result=read(origin+'/api/me',token)
    user=result.get('user') or result
    uid=str(user.get('uid',''))
    check(re.fullmatch('[1-9][0-9]*',uid),'账号未验证',401)
    return uid,user.get('display_name') or '创作者 ' + uid,token

def reactions(db,seq,uid,cursor=None):
    check(cursor is None or type(cursor)==int and 0<cursor<2**63)
    total,mine=db.execute('SELECT COUNT(*), MAX(uid=?) FROM work_likes WHERE seq=?',(uid,seq)).fetchone()
    records=db.execute('SELECT n,display_name FROM work_likes WHERE seq=? AND n<? ORDER BY n DESC LIMIT 25',
                       (seq,cursor or 2**63-1)).fetchall()
    return dict(likes=total,liked=bool(mine),names=[r[1] for r in records[:24]],
                next=records[23][0] if len(records)>24 else None)

def gallery(db, uid, admin, source, preview):
    catalog = [dict(r) for r in db.execute("SELECT "+PRIVATE+
               " FROM submissions WHERE state='approved' ORDER BY decided DESC,seq DESC")]
    verified = set()
    unavailable = False

    def snapshot():
        # Recheck approval for each delivery: a reviewer may have removed a
        # work while public URLs were being checked. Never send pending rows.
        approved = {r[0] for r in db.execute("SELECT seq FROM submissions WHERE state='approved'")}
        stats = {seq: (total, bool(mine)) for seq, total, mine in db.execute(
            "SELECT seq,COUNT(*),MAX(uid=?) FROM work_likes GROUP BY seq", (uid,))}
        items = []
        for r in catalog:
            if r['seq'] in verified and r['seq'] in approved:
                item = {k: r[k] for k in PUBLIC.split(',')}
                item['slug'] = curation.slug(r)
                item['likes'], item['liked'] = stats.get(r['seq'], (0, False))
                items.append(item)
        covers.attach(db, items)
        issue = curation.board(db)['live']
        if issue and not set(issue['order']).issubset(r['seq'] for r in items):
            issue = None
        return dict(items=items, issue=curation.render_images(db, issue, public=True),
                    admin=admin, uid=uid, incomplete=unavailable)

    # Prioritize the current exhibition without changing catalogue display order.
    featured = set((curation.board(db)['live'] or {}).get('order', []))
    deadline = monotonic() + LISTING_TIMEOUT
    jobs = {}
    for r in sorted(catalog, key=lambda row: row['seq'] not in featured):
        # Warm editorial checks need not queue behind unrelated slow requests.
        key = (r['id'], r['commit_id'])
        if r['owner'] == 'editorial' and verified_until.get(key, 0) > monotonic():
            verified.add(r['seq'])
        else:
            jobs[checks.submit(verify_listing, source, r)] = r['seq']
    pending = set(jobs)
    try:
        # At most one preview. Fast requests still return a single JSON document.
        grace = min(PREVIEW_AFTER, LISTING_TIMEOUT) if preview else LISTING_TIMEOUT
        done, pending = wait(pending, timeout=grace)
        while True:
            for job in done:
                try:
                    job.result()
                    verified.add(jobs[job])
                except Problem as e:
                    if e.args[0] not in (403, 404, 409):
                        unavailable = True
                except (OSError, HTTPException, ValueError, TypeError, KeyError):
                    unavailable = True
            if not pending or monotonic() >= deadline:
                unavailable |= bool(pending)
                return snapshot()
            if preview and verified:
                first = snapshot()
                if first['items']:
                    preview(first)
                    preview = None
            done, pending = wait(pending, timeout=max(0, deadline - monotonic()),
                                 return_when=FIRST_COMPLETED if preview else ALL_COMPLETED)
    finally:
        for job in pending:
            job.cancel()


def dispatch(db,who,body,op,catalogue=None,preview=None):
    source = catalogue if catalogue is not None else registry
    uid,author,token=who
    admin=uid in admins
    check(uid or op in PUBLIC_READ,'请先登录',401)
    def rows(sql,*params):
        return [dict(r) for r in db.execute(sql,params)]
    def row(seq):
        check(type(seq)==int and 0<seq<2**63)
        results=rows('SELECT '+PRIVATE+' FROM submissions WHERE seq=?',seq)
        check(results,'找不到该投稿',404)
        return results[0]
    if op=='mine':
        works=source.mine(uid,token)
        return dict(works=works,issues=list(dict.fromkeys(getattr(source,'issues',[]))),admin=admin,uid=uid,
                    history=rows('SELECT '+PRIVATE+' FROM submissions WHERE owner=? ORDER BY seq DESC',uid))
    if op=='apply':
        check(body.get('consent') is True,'请确认将当前版本代码交给审核员查看')
        form={k:field(body,k,n) for k,n in [('title',48),('brief',160),('instructions',600),('category',12)]}
        check(form['category'] in ('生活','趣味','学习','工作','创意','其他'))
        key=field(body,'id',104)
        release=field(body,'release',128)
        def available():
            check(not db.execute("SELECT 1 FROM submissions WHERE id=? AND (state='pending' OR (state='approved' AND release=?))",
                                 (key,release)).fetchone(),'该造物正在审核或此版本已上架',409)
        available()
        cover=covers.prepare(body['cover']) if 'cover' in body else None
        snap=source.capture(key,release,uid,token)
        db.execute('BEGIN IMMEDIATE')
        available()
        if snap['mode']=='public-html':
            snap['version']=db.execute("SELECT COALESCE(MAX(version),0)+1 FROM submissions WHERE id=?",(key,)).fetchone()[0]
        cur=db.execute("""INSERT INTO submissions(id,owner,author,url,release,version,commit_id,mode,title,category,brief,instructions,digest,code)
            VALUES(:id,:owner,:author,:url,:release,:version,:commit_id,:mode,:title,:category,:brief,:instructions,:digest,:code)""",
            {**snap,**form,'author':author})
        if cover:
            db.execute('INSERT INTO submission_covers VALUES(?,?,?)',(cur.lastrowid,*cover))
        return dict(seq=cur.lastrowid,state='pending')
    if op=='cover':
        item=row(body.get('seq'))
        check(admin or item['state']=='approved','找不到该封面',404)
        if not admin: source.verify(item)
        record=db.execute('SELECT jpeg FROM submission_covers JOIN submissions USING(seq) '
                          "WHERE seq=? AND (state='approved' OR ?)",(item['seq'],admin)).fetchone()
        check(record,'找不到该封面',404)
        return dict(cover=covers.encode(record[0]))
    if op=='gallery':
        return gallery(db,uid,admin,source,preview)
    if op in ('draft','publish','withdraw'):
        check(admin,'仅限审核员',403)
        return curation.editor_view(db,curation.edit(db,uid,op,body,source.verify,field))
    if op=='queue':
        check(admin,'仅限审核员',403)
        items=rows("SELECT "+PRIVATE+",reviewer FROM submissions ORDER BY (state='pending') DESC,seq DESC")
        covers.attach(db,items)
        picked={r['seq'] for r in rows("SELECT seq FROM shortlist")}
        logs={}
        for log in rows("SELECT seq,actor,action,note,at FROM review_log ORDER BY n DESC"):
            logs.setdefault(log['seq'],[]).append(log)
        for item in items:
            item.update(slug=curation.slug(item),candidate=item['seq'] in picked,log=logs.get(item['seq'],[]))
        return dict(items=items,uid=uid,board=curation.editor_view(db,curation.board(db)))
    if op in ('like','admirers'):
        r=row(body.get('seq'))
        seq=r['seq']
        check(r['state']=='approved','该作品已下架',404)
        if op=='like':
            enabled=body.get('enabled')
            check(type(enabled) is bool)
            if enabled:
                verify_listing(source,r)
            db.execute('BEGIN IMMEDIATE')
            check(row(seq)['state']=='approved','该作品已下架',404)
            if enabled:
                name=author.strip()[:64] if isinstance(author,str) else ''
                if not name or name=='创作者 '+uid:
                    name='小巴用户'
                db.execute('INSERT OR IGNORE INTO work_likes(seq,uid,display_name) VALUES(?,?,?)',(seq,uid,name))
            else:
                db.execute('DELETE FROM work_likes WHERE seq=? AND uid=?',(seq,uid))
            return reactions(db,seq,uid)
        verify_listing(source,r)
        db.execute('BEGIN')
        check(row(seq)['state']=='approved','该作品已下架',404)
        return reactions(db,seq,uid,body.get('cursor'))
    check(op in ('open','approve','return','remove','source','candidate'))
    if op!='open': check(admin,'仅限审核员',403)
    r=row(body.get('seq'))
    if op=='open':
        check(r['state']=='approved','该作品尚未上架或已下架',404)
        source.verify(r)
        check(row(r['seq'])['state']=='approved','作品已下架',404)
        if 'show' in body:
            current=curation.board(db)['live']
            check(current and r['seq'] in current['order'] and current['order']==body['show'],
                  '展览已更新，请重新进入展厅',409)
        result=dict(url=r['url'])
        if body.get('reference') is True:
            result['title']=r['title']
            # Only the registry's public Git remote; never the reviewer-only ZIP.
            if is_id(r['id']) and registry and re.fullmatch(r'https://[a-zA-Z0-9.-]+(:[0-9]+)?',registry.base):
                result['repository']=registry.base+'/git/'+r['id']+'.git'
                result['revision']=r['commit_id']
        return result
    if op=='candidate':
        enabled=body.get('enabled')
        check(type(enabled)==bool)
        db.execute('BEGIN IMMEDIATE')
        check(row(r['seq'])['state']=='approved','只能收录已上架的版本',409)
        if enabled:
            db.execute("INSERT OR IGNORE INTO shortlist VALUES (?)",(r['seq'],))
        else:
            live=curation.board(db)['live']
            check(not live or r['seq'] not in live['order'],'该作品正在参展，请先调整展览',409)
            curation.retire(db,r['seq'],uid)
        curation.audit(db,r['seq'],uid,'select' if enabled else 'unselect')
        return dict(candidate=enabled)
    if op=='source':
        code=db.execute('SELECT code FROM submissions WHERE seq=?',(r['seq'],)).fetchone()[0]
        with zipfile.ZipFile(io.BytesIO(code)) as z:
            if body.get('download') is True:
                return dict(zip=base64.b64encode(code).decode())
            if 'file' not in body:
                return dict(files=[dict(name=f.filename,size=f.file_size) for f in z.infolist()])
            entry=body['file']
            check(isinstance(entry,str) and entry in z.namelist(),'文件不存在',404)
            if body.get('preview') is True:
                check(entry=='index.html' and z.getinfo(entry).file_size<=8388608,'仅支持 8 MiB 以内的单页预览，请下载核对')
                return dict(text=z.read(entry).decode('utf-8-sig'))
            with z.open(entry) as f:
                buf=f.read(262145)
                return dict(text=buf[:262144].decode(errors='replace'),truncated=len(buf)>262144)
    check(op in ('approve','return','remove'))
    # Only the allowlisted account verified above may decide, including on its own submissions.
    check(type(body.get('candidate',False))==bool)
    state={'approve':'approved','return':'returned','remove':'removed'}[op]
    expected='approved' if op=='remove' else 'pending'
    check(r['state']==expected,'此记录已处理',409)
    note=field(body,'note',500) if op!='approve' or body.get('note') else ''
    if op=='approve':
        source.verify(r)
    db.execute('BEGIN IMMEDIATE')
    if op=='approve':
        for old in rows("SELECT seq FROM submissions WHERE id=? AND state='approved'",r['id']):
            curation.retire(db,old['seq'],uid)
            curation.audit(db,old['seq'],uid,'replace')
        db.execute("UPDATE submissions SET state='replaced' WHERE id=? AND state='approved'",(r['id'],))
    changed=db.execute("UPDATE submissions SET state=?,note=?,reviewer=?,decided=CURRENT_TIMESTAMP WHERE seq=? AND state=?",
                       (state,note,uid,r['seq'],expected))
    check(changed.rowcount==1,'已有其他人处理，请刷新',409)
    curation.audit(db,r['seq'],uid,op,note)
    if op=='remove':
        curation.retire(db,r['seq'],uid)
    if op=='approve' and body.get('candidate'):
        db.execute('INSERT INTO shortlist VALUES (?)',(r['seq'],))
    return dict(state=state)

class Handler(BaseHTTPRequestHandler):
    def log_message(self,fmt,*args):
        # Never log a client-controlled path, payload, or credentials.
        return

    streaming = False

    def preview(self, data):
        self.streaming = True
        self.reply(dict(data, partial=True), mime=STREAM_TYPE)

    def reply(self,data,status=200,mime='application/json'):
        if not isinstance(data,bytes): data=json.dumps(data,ensure_ascii=False).encode()
        if self.streaming and mime != STREAM_TYPE:
            self.wfile.write(data + b'\n')
            return
        self.send_response(status)
        # HTTP/1.0 streams end on close. Forward the preview without proxy buffering.
        if self.streaming:
            self.send_header('X-Accel-Buffering', 'no')
            data += b'\n'
        else:
            self.send_header('Content-Length',str(len(data)))
        for key,value in [('Content-Type',mime+'; charset=utf-8'),('Cache-Control','no-store'),
                          ('X-Content-Type-Options','nosniff'),
                          ('Referrer-Policy','no-referrer'),('X-Frame-Options','SAMEORIGIN')]:
            self.send_header(key,value)
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        if self.path=='/healthz':
            return self.reply({'ready':bool(registry)})
        self.send_error(404)

    def do_POST(self):
        try:
            check(self.path.startswith(BASE+'api/'),'无效请求',403)
            check(self.headers.get_content_type()=='application/json','需要 JSON',415)
            size=int(self.headers.get('Content-Length','0'))
            op=self.path[len(BASE+'api/'):]
            limit={'apply':300,'draft':800,'publish':800}.get(op,16)
            check(0<size<=limit*1024,'请求过大',413)
            auth=self.headers.get('Authorization','')
            if not auth and op in PUBLIC_READ:
                who=('','','')
            else:
                check(auth.startswith('Bearer ') and auth[7:],'请先登录',401)
                who=account(auth[7:])
            body=json.loads(self.rfile.read(size).decode())
            check(isinstance(body,dict))
            if size>16384:
                curation.check_size(body,op)
            with closing(sqlite3.connect(args.db,timeout=10)) as db,db:
                db.row_factory=sqlite3.Row
                vault=Vault(origin,registry,who[0],who[2])
                preview = self.preview if op == 'gallery' and self.headers.get('Accept') == STREAM_TYPE else None
                data=dispatch(db,who,body,op,vault,preview)
            self.reply(data)
        except (BrokenPipeError, ConnectionResetError):
            return
        except Problem as e:
            self.reply(dict(error=e.args[1]),e.args[0])
        except (ValueError,RecursionError,TypeError,KeyError):
            self.reply(dict(error='请求或上游数据格式异常'),400)
        except sqlite3.Error:
            self.reply(dict(error='投稿记录写入失败，请刷新后重试'),503)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=5241)
    parser.add_argument('--data',type=Path,required=True)
    args=parser.parse_args()
    args.data.mkdir(exist_ok=True,parents=True)
    args.db=args.data/'review-v2.db'
    admins=reviewer_ids()
    origin=os.environ['CATS_ORIGIN'].rstrip('/')
    base=os.environ['CATSCO_ARTIFACT_V2_URL'].rstrip('/')
    domain=os.environ.get('CATSCO_ARTIFACT_V2_APP_DOMAIN','app.catsco.fun')
    # Keep the rest of the site available if v2 is absent or not configured for TLS.
    if not all(re.fullmatch(r'https://[a-zA-Z0-9.-]+(:[0-9]+)?',item)
               for item in (base,'https://'+domain)):
        base=''
    if origin!='http://server:6061' and not re.fullmatch(r'https://[a-zA-Z0-9.-]+(:[0-9]+)?',origin):
        parser.error('Invalid account origin')
    registry=Registry(base,domain,False,platform=origin) if base else None
    with closing(sqlite3.connect(args.db)) as db:
        db.executescript(SCHEMA)
    Thread(target=programme.install,args=(args.db,),daemon=True).start()
    bind='0.0.0.0' if os.getenv('REVIEW_CONTAINER')=='1' else '127.0.0.1'
    ThreadingHTTPServer((bind,args.port),Handler).serve_forever()

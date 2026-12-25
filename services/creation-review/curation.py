"""Curated front page. A selection references approved snapshots, never URLs."""
import json
from urllib.parse import urlsplit
from artifacts import check

SCHEMA = """
CREATE TABLE IF NOT EXISTS shortlist(seq INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS review_log(
 n INTEGER PRIMARY KEY, seq INTEGER NOT NULL, actor TEXT NOT NULL,
 action TEXT NOT NULL, note TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS issues(
 rev INTEGER PRIMARY KEY, draft TEXT, live TEXT, actor TEXT NOT NULL,
 action TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP);
"""
AGAIN = ['pun-game','scratch-shop','normal-detour']

def slug(r):
    if r['id'].startswith('app:'):
        return r['id'][4:]
    return urlsplit(r['url']).hostname.split('.')[0]

def audit(db,seq,uid,op,note=''):
    db.execute('INSERT INTO review_log(seq,actor,action,note) VALUES(?,?,?,?)',(seq,uid,op,note))

def board(db):
    r=db.execute('SELECT rev,draft,live FROM issues ORDER BY rev DESC LIMIT 1').fetchone()
    if not r: return dict(rev=0,draft=None,live=None)
    return dict(rev=r[0],draft=json.loads(r[1]),live=json.loads(r[2]))

def store(db,uid,op,draft,live):
    db.execute('INSERT INTO issues(actor,action,draft,live) VALUES(?,?,?,?)',
               (uid,op,json.dumps(draft,ensure_ascii=False),json.dumps(live,ensure_ascii=False)))
    return board(db)

def retire(db,seq,uid):
    db.execute('DELETE FROM shortlist WHERE seq=?',(seq,))
    state=board(db)
    live,draft=state['live'],state['draft']
    if live and seq in live['order'] or draft and seq in draft['order']:
        if live and seq in live['order']: live=None
        if draft:
            draft=dict(draft,order=[x for x in draft['order'] if x!=seq])
        store(db,uid,'retire',draft,live)

def edit(db,uid,op,body,verify,field):
    rev=body.get('rev')
    check(type(rev)==int and rev==board(db)['rev'],'策展内容已经更新，请刷新后再试',409)
    def validate():
        title=field(body,'title',32)
        subtitle=field(body,'subtitle',90)
        order=body.get('order')
        check(isinstance(order,list) and len(order)<=12 and
              all(type(n)==int and 0<n<2**63 for n in order) and len(set(order))==len(order),
              '请选择不重复的参展作品，最多 12 件')
        rows=[]
        for n in order:
            r=db.execute("""SELECT submissions.id,owner,release,url,commit_id FROM submissions JOIN shortlist USING(seq)
                         WHERE seq=? AND state='approved'""",(n,)).fetchone()
            check(r,'请先将已上架的作品加入策展候选',409)
            rows.append(r)
        template='again' if title=='再来一次' and [slug(r) for r in rows]==AGAIN else 'standard'
        return dict(title=title,subtitle=subtitle,order=order,template=template),rows
    if op=='publish':
        issue,rows=validate()
        check(rows,'请先添加参展作品')
        for row in rows: verify(row)
    db.execute('BEGIN IMMEDIATE')
    state=board(db)
    check(state['rev']==rev,'策展内容已经更新，请刷新后再试',409)
    live=state['live']
    if op=='withdraw':
        check(live,'本期已撤展',409)
        return store(db,uid,op,state['draft'],None)
    issue,_=validate()
    return store(db,uid,op,issue,issue if op=='publish' else live)

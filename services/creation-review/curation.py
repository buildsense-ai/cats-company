"""Curated front page. A selection references approved snapshots, never URLs."""
import json
import copy
import re
import covers
from urllib.parse import urlsplit
from artifacts import check

SCHEMA = """
CREATE TABLE IF NOT EXISTS shortlist(seq INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS review_log(
 n INTEGER PRIMARY KEY, seq INTEGER NOT NULL, actor TEXT NOT NULL,
 action TEXT NOT NULL, note TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS issue_images(
 digest TEXT PRIMARY KEY,format TEXT NOT NULL,data BLOB NOT NULL);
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
            draft.get('design',{}).get('notes',{}).pop(str(seq),None)
            exhibition=draft.get('design',{}).get('exhibit',{})
            for key in ('chapters','features'):
                exhibition.get(key,{}).pop(str(seq),None)
        store(db,uid,'retire',draft,live)

# Poster layout is a closed data format. No external URLs, markup or CSS.
def number(lo, hi):
    return lambda v: type(v) in (int, float) and lo <= v <= hi

def text(limit):
    return lambda v: isinstance(v, str) and len(v) <= limit

def color(v):
    return isinstance(v, str) and re.fullmatch('#[a-fA-F0-9]{6}', v)

def picture(v):
    return (type(v) is int and 0 < v < 2**53) or v in ('hen','shop','jump','plane','singer')

def obj(fields):
    return lambda data: isinstance(data, dict) and all(
        k in fields and fields[k](v) for k, v in data.items())

PERCENT = number(0,100)
POINT = obj(dict(x=PERCENT,y=PERCENT,ax=number(0,1),ay=number(0,1)))
POSITIONS = obj({k:POINT for k in ('tagline','title','intro','button','photo')})
IMAGE = dict(photo=picture,upload=text(400000),x=PERCENT,y=PERCENT,zoom=number(100,240))
BACKGROUND = obj(dict(**IMAGE,kind=lambda v:v in ('paper','solid','gradient','image'),
    end=color,angle=number(0,360),veil=PERCENT,tint=color,shade=lambda v:type(v) is bool,
    height=number(85,175),round=number(0,90)))
EXHIBIT = obj(dict(layout=lambda v:v in ('grid','gallery','archive','zine'),
    material=lambda v:v in ('plain','grain','ruled','glow'),
    motion=lambda v:v in ('still','rise','drift'),accent=color,
    story=text(240),closing=text(100),
    chapters=lambda d:isinstance(d,dict) and all(text(24)(v) for v in d.values()),
    features=lambda d:isinstance(d,dict) and all(type(v) is bool for v in d.values())))
DESIGN = obj(dict(**IMAGE,exhibit=EXHIBIT,tagline=text(10),prefix=text(12),button=text(10),
    size=number(55,150),font=lambda v:type(v) is int and 0<=v<=3,
    paper=color,ink=color,fit=lambda v:v in ('card','hidden'),
    frame=lambda v:type(v) is bool,decorate=lambda v:type(v) is bool,
    photoScale=number(40,165),angle=number(-35,35),bg=BACKGROUND,
    colors=obj({k:color for k in ('tagline','title','intro','button','buttonText')}),
    scales=obj({k:number(65,160) for k in ('tagline','intro','button')}),
    positions=obj(dict(phone=POSITIONS,desktop=POSITIONS)),
    notes=lambda d:isinstance(d,dict) and all(text(120)(v) for v in d.values())))

def check_size(body,op):
    meta=dict(body)
    if op=='apply':
        meta.pop('cover',None)
    if op in ('publish','draft') and isinstance(meta.get('design'),dict):
        design=meta['design']=dict(meta['design'])
        design.pop('upload',None)
        if isinstance(design.get('bg'),dict):
            design['bg']={k:v for k,v in design['bg'].items() if k!='upload'}
    check(len(json.dumps(meta,ensure_ascii=False,separators=(',',':')).encode())<=16384,'资料太大',413)

def store_design(db,data,order):
    check(DESIGN(data),'请检查展览样式')
    check(set(data.get('notes',{})).issubset(map(str,order)),'短评作品已移出展览')
    for key in ('chapters','features'):
        check(set(data.get('exhibit',{}).get(key,{})).issubset(map(str,order)),'请检查章节与重点作品')
    result=copy.deepcopy(data)
    for layer in (result,result.get('bg',{})):
        if layer.get('upload'):
            layer['upload']=covers.store_poster(db,layer['upload'])
    return result

def render_images(db,issue,public=False):
    if not issue or 'design' not in issue:
        return issue
    view=copy.deepcopy(issue)
    design=view['design']
    bg=design.get('bg',{})
    for layer,visible in [(design,design.get('fit')!='hidden'),(bg,bg.get('kind')=='image')]:
        if public and not visible:
            layer.pop('upload',None)
        elif layer.get('upload'):
            layer['upload']=covers.poster_url(db,layer['upload'])
    return view

def editor_view(db,state):
    return dict(rev=state['rev'],draft=render_images(db,state['draft']),live=render_images(db,state['live']))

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
        additions=body.get('add_candidates',[])
        check(isinstance(additions,list) and len(additions)<=len(order) and
              all(type(n)==int and n in order for n in additions) and len(set(additions))==len(additions),
              '只能将本次参展作品加入候选')
        rows=[]
        for n in order:
            r=db.execute("""SELECT id,owner,release,url,commit_id FROM submissions
                         WHERE seq=? AND state='approved' AND (? OR seq IN (SELECT seq FROM shortlist))""",
                         (n,n in additions)).fetchone()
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
    if 'design' in body:
        issue['template']='canvas'
        issue['design']=store_design(db,body['design'],issue['order'])
    # Only the manual draft/publish transaction may extend the shortlist.
    # Revalidated above under the write lock, including each approved version.
    for seq in body.get('add_candidates',[]):
        if db.execute('INSERT OR IGNORE INTO shortlist VALUES (?)',(seq,)).rowcount:
            audit(db,seq,uid,'select')
    return store(db,uid,op,issue,issue if op=='publish' else live)

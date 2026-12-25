"""Read immutable releases from the existing catsco-artifacts control plane."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.error
import urllib.request
from urllib.parse import urlsplit
import zipfile

class Problem(Exception):
    pass

def check(ok, message='参数不正确', status=400):
    if not ok:
        raise Problem(status, message)

class FixedOrigin(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def read(url, token=''):
    headers = {'Accept':'application/json'}
    if token:
        headers['Authorization'] = 'Bearer '+token
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.build_opener(FixedOrigin).open(req, timeout=10) as response:
            return json.loads(response.read(8*1024*1024))
    except urllib.error.HTTPError as e:
        e.close()
        raise Problem(e.code if e.code in (401,403,404) else 502, '请检查登录状态和造物访问权限')
    except (ValueError,OSError):
        raise Problem(502,'暂时无法读取造物或账号服务，请稍后再试')

def is_id(value):
    return isinstance(value,str) and re.fullmatch(r'art_[a-zA-Z0-9_-]{1,100}',value)

class Registry:
    def __init__(self,base,domain,demo,platform=None):
        self.platform=platform
        self.base, self.domain, self.demo = base,domain,demo

    def normalize(self,art):
        slug=art.get('slug','')
        check(is_id(art.get('id')) and re.fullmatch('[a-z0-9][a-z0-9-]{0,62}',slug),'造物标识异常',502)
        url=('http://' if self.demo else 'https://') + slug + '.' + self.domain.lower()
        # The platform's app_domain omits the control plane's public port.
        raw=(art.get('url') or '').rstrip('/')
        port=urlsplit(self.base).port
        if ':' not in self.domain and any(raw==f'{url}:{p}' for p in (port,18443) if p):
            url=raw
        check(raw==url,'造物域名与服务配置不一致',502)
        return dict(id=art['id'], title=art.get('title') or slug,url=url,release=art.get('live_release_id'),
                    owner=str(art['owner_id']),visibility=art.get('visibility'),mode=art.get('mode'))

    def mine(self,uid,token,issues=None):
        if self.platform:
            # Same signed identity translation as the conversation / repository.
            apps=read(self.platform+'/api/v1/artifact-v2/apps?mine=true&visibility=public',token)['apps']
        else:
            apps=read(self.base+'/v1/apps?mine=true',token)['artifacts']
        result=[]
        for a in apps or []:
            if (not isinstance(a,dict) or str(a.get('owner_id'))!=uid or
                    a.get('visibility')!='public' or not a.get('live_release_id')):
                continue
            try:
                item=self.normalize(a)
                result.append(dict(item,description=a.get('description') or ''))
            except (Problem,ValueError,TypeError):
                if issues is not None:
                    issues.append('部分造物的公网链接与当前服务不匹配，已跳过。')
        return result

    def current(self,key):
        check(is_id(key))
        return self.normalize(read(self.base+'/v1/apps/'+key))

    def verify(self,r):
        now=self.current(r['id'])
        check(now['id']==r['id'] and now['owner']==r['owner'] and now['release']==r['release']
              and now['visibility']=='public' and now['url']==r['url'],
              '线上版本或权限已变化，需重新提交审核',409)

    def capture(self,key,version,uid,token):
        check(is_id(key))
        art=next((a for a in self.mine(uid,token) if a['id']==key),None)
        check(art,'只能公开自己的造物',403)
        check(art['visibility']=='public' and art['release'],'请先让小巴生成可公开访问的链接',409)
        check(art['release']==version,'造物已更新，请刷新后重选版本',409)
        releases=read(self.base+'/v1/apps/'+key+'/releases',token)['releases']
        live=next((r for r in releases if r['id']==version and r['artifact_id']==key and r['status']=='live'),None)
        check(live and re.fullmatch(r'[a-f0-9]{40}(?:[a-f0-9]{24})?',live.get('commit_sha','')),
              '找不到线上版本对应的代码，请重新部署后再试',409)
        # Never use a client-supplied URL, mutable branch, worktree, or HEAD.
        code=source_zip(self.base+'/git/'+key+'.git',live['commit_sha'])
        self.verify(art)
        return dict(**art,commit_id=live['commit_sha'],version=live['version'],
                    digest=hashlib.sha256(code).hexdigest(),code=code)

def source_zip(remote,commit):
    with tempfile.TemporaryDirectory() as tmp:
        env={k:v for k,v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_TERMINAL_PROMPT='0',GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_ALLOW_PROTOCOL='http:https',GIT_NO_REPLACE_OBJECTS='1')
        def git(*cmd,repo=True):
            opts=['git','-c','http.followRedirects=false','-c','credential.helper=','-c','fetch.fsckObjects=true']
            if repo:
                opts+=['--git-dir=repo.git']
            try:
                return subprocess.run(opts+list(cmd),cwd=tmp,env=env,timeout=45,check=True,
                                      stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE).stdout
            except (subprocess.SubprocessError,OSError):
                raise Problem(502,'无法从造物服务读取该版本源码，未提交，请检查 Git 服务')
        git('clone','--bare','--no-tags','--quiet',remote,'repo.git',repo=False)
        files=git('ls-tree','-rzl',commit).split(b'\0')[:-1]
        check(0<len(files)<=800,'代码文件数量超过 800 或为空',413)
        out=io.BytesIO()
        size=0
        seen=set()
        with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
            for entry in files:
                meta,name=entry.decode('utf-8').split('\t',1)
                mode,kind,sha,count=meta.split()
                parts=name.split('/')
                check(kind=='blob' and mode in ('100644','100755') and
                      not any(p in ('','.','..') or p.lower()=='.git' or p.endswith(('.',' ')) for p in parts)
                      and not re.search(r'[\\:\x00-\x1f]',name) and name.casefold() not in seen,
                      '包含链接、子模块或不支持的文件名，请整理后再试')
                seen.add(name.casefold())
                size+=int(count)
                check(size<=32*1024*1024,'代码超过 32 MiB',413)
                z.writestr(name,git('cat-file','blob',sha))
        return out.getvalue()

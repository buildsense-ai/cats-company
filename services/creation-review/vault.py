"""Request-scoped view of the signed-in user's public personal-workbench apps."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import re
import urllib.request
import urllib.error
import zipfile

from artifacts import FixedOrigin, Problem, check, is_id, read


def fingerprint(*parts):
    return hashlib.sha256(json.dumps(parts, separators=(',', ':')).encode()).hexdigest()


def public_page(url):
    # Only called with a canonical URL from an authenticated platform catalogue.
    # Never send an account credential or follow a redirect to the app.
    try:
        request = urllib.request.Request(url, headers={'Accept': 'text/html'})
        with urllib.request.build_opener(FixedOrigin).open(request, timeout=8) as response:
            check(response.status == 200 and response.headers.get_content_type() == 'text/html',
                  '公网链接没有返回可审核的网页', 409)
            data = response.read(8*1024*1024 + 1)
    except urllib.error.HTTPError as exc:
        exc.close()
        raise Problem(409, '暂时不能直接访问该造物，请检查公网链接') from exc
    except OSError as exc:
        raise Problem(502, '未能读取公开页面，请稍后再试') from exc
    check(0 < len(data) <= 8*1024*1024, '公开页面为空或超过 8 MiB', 413)
    return data


def snapshot(item, data):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('index.html', data)
    code = buf.getvalue()
    return dict(**item, code=code, version=1, commit_id=hashlib.sha256(data).hexdigest(),
                digest=hashlib.sha256(code).hexdigest())


class Vault:
    def __init__(self, platform, registry, uid, token):
        self.platform, self.registry = platform, registry
        self.uid, self.token = uid, token
        self.issues = []

    def fetch(self, path):
        return read(self.platform + path, self.token)

    def registered(self):
        # The unscoped catalogue is already restricted to the signed-in owner.
        for app in self.fetch('/api/artifacts/apps').get('apps') or []:
            creator = str(app.get('creator_uid') or '')
            mine = (creator == self.uid if creator not in ('', '0')
                    else app.get('can_manage') is True or str(app.get('agent')) == self.uid)
            if not mine or (app.get('visibility') or 'public') != 'public':
                continue
            key = app.get('id')
            if not isinstance(key, str) or not re.fullmatch('[a-zA-Z0-9_-]{1,80}', key):
                continue
            urls = [app.get('url'), *(app.get('urls') or [])]
            url = next((u for u in urls if isinstance(u, str) and
                        re.fullmatch(r'https://artifact\.catsco\.(?:cc|cn)/' + re.escape(key) + '/?', u)), None)
            if url:
                yield self.entry('app:' + key, app, url)

    def owned_agents(self):
        roster = self.fetch('/api/agents?relation=owner')
        check(isinstance(roster, dict) and isinstance(roster.get('agents'), list),
              '暂时无法读取我的机器人，请刷新重试。', 502)
        seen = set()
        for row in roster['agents']:
            # A server being upgraded may still return the full roster.
            if not isinstance(row, dict):
                continue
            relation = row.get('relation')
            owned = row.get('is_owner', relation == 'owner')
            if owned is not True or relation not in (None, 'owner'):
                continue
            if str(row.get('owner_id', self.uid)) != self.uid:
                continue
            agent = str(row.get('uid') or row.get('id') or '')
            if agent != self.uid and agent not in seen and re.fullmatch('[1-9][0-9]{0,18}', agent):
                seen.add(agent)
                yield agent

    def uploads(self, agent):
        result = self.fetch('/api/agents/' + agent + '/artifacts?status=active')
        for app in result.get('artifacts') or []:
            uploader = app.get('uploader_uid')
            mine = (str(uploader) == self.uid if uploader else
                    app.get('uploaded_by_me') is True or
                    (app.get('creator_type') == 'user' and str(app.get('creator_uid')) == self.uid))
            if not mine or app.get('kind') not in ('html', 'mini_app') or (
                app.get('status', 'active') != 'active' or app.get('visibility', 'public') != 'public'
            ):
                continue
            url, key = app.get('url') or '', app.get('id') or ''
            if not re.fullmatch('[a-zA-Z0-9_-]{1,72}', key):
                continue
            # Match platform public node addresses, including the agent and app
            # path. An arbitrary URL in a message, form or file is never fetched.
            hosts = rf'(?:agent-{agent}\.artifacts\.catsco\.fun:19991|logs\.catsco\.fun:9000)'
            path = rf'/artifacts/by-agent/{agent}/{re.escape(key)}/(?:latest|v?[0-9]+)(?:/index\.html|/)?'
            if re.fullmatch('https://' + hosts + path, url):
                yield self.entry(f'upload:{agent}:{key}', app, url)

    def entry(self, key, app, url):
        release = fingerprint(key, url, app.get('publish_version'), app.get('updated_at') or app.get('created_at'))
        return dict(id=key, owner=self.uid, title=app.get('title') or app['id'], url=url,
                    description=app.get('description') or '', release=release,
                    visibility='public', mode='public-html')

    def legacy(self):
        def collect(kind, callback):
            try:
                return list(callback())
            except (Problem, KeyError, ValueError, TypeError, AttributeError):
                self.issues.append(kind + '暂时无法读取，请刷新重试。')
                return []

        def from_agent(agent):
            return collect('部分机器人仓库', lambda: self.uploads(agent))

        with ThreadPoolExecutor(max_workers=4) as pool:
            registered = pool.submit(collect, '我的应用', self.registered)
            agents = collect('我的机器人列表', self.owned_agents)
            uploads = pool.map(from_agent, agents)
            return registered.result() + [item for group in uploads for item in group]

    def mine(self, uid, token):
        with ThreadPoolExecutor(max_workers=2) as pool:
            legacy = pool.submit(self.legacy)
            works = []
            if self.registry:
                try:
                    works = self.registry.mine(uid, token, self.issues)
                except (Problem, KeyError, TypeError, ValueError):
                    self.issues.append('新版造物服务暂时无法读取，请刷新重试。')
            else:
                self.issues.append('新版造物服务尚未配置。')
            seen_urls, seen_ids = set(), set()
            result = []
            for work in works + legacy.result():
                canonical = work['url'].rstrip('/')
                if canonical not in seen_urls and work['id'] not in seen_ids:
                    seen_urls.add(canonical)
                    seen_ids.add(work['id'])
                    result.append(work)
            return result

    def lookup(self, key):
        if key.startswith('upload:'):
            check(re.fullmatch('upload:[1-9][0-9]{0,18}:[a-zA-Z0-9_-]{1,72}', key))
            _, agent, _ = key.split(':', 2)
            check(agent in self.owned_agents(), '只能提交当前账号名下机器人的造物', 403)
            rows = self.uploads(agent)
        else:
            check(key.startswith('app:'))
            rows = self.registered()
        item = next((a for a in rows if a['id'] == key), None)
        check(item, '该造物不在你的个人仓库中，或已取消公开', 403)
        return item

    def capture(self, key, version, uid, token):
        if is_id(key):
            check(self.registry, '新版造物服务尚未配置', 503)
            return self.registry.capture(key, version, uid, token)
        item = self.lookup(key)
        check(item['release'] == version, '造物已更新，请刷新后重选版本', 409)
        data = public_page(item['url'])
        check(self.lookup(key)['release'] == version, '造物已更新，请刷新后重选版本', 409)
        return snapshot(item, data)

    def verify(self, item):
        if is_id(item['id']):
            check(self.registry, '新版造物服务尚未配置', 503)
            return self.registry.verify(item)
        # The owner-only catalogue is checked twice when capturing. Other
        # viewers and reviewers can only check the stored, canonical public URL
        # against the approved snapshot, without forwarding any credentials.
        if item['owner'] == self.uid:
            now = self.lookup(item['id'])
            check(now['url'] == item['url'] and now['release'] == item['release'],
                  '线上版本或权限已变化，需重新提交审核', 409)
        check(hashlib.sha256(public_page(item['url'])).hexdigest() == item['commit_id'],
              '线上版本或权限已变化，需重新提交审核', 409)

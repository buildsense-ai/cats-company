"""Opening selection from known public releases. Never republish a retired work."""
from contextlib import closing
import hashlib
import logging
import sqlite3
import curation
from artifacts import Problem
from vault import public_page, snapshot

# Pin the exact public entry page; neither a user-supplied URL nor a private archive.
WORKS = [
    ('pun-game', '93c4c87fe862e5159f885d933f7c0ff1894fd7a5a04c68fb7d92d05b6f3a8d4e',
     '谐音梗大挑战', '趣味', '一只鸡扛起了摄像机。猜猜它叫什么？', '先选放松模式。读出画里的东西，连起来听听看。'),
    ('scratch-shop', '3d6e7b8c8ce3653244c7d650eabcc30012955823d58a06084d52bae0fa6b930f',
     '再刮一张', '趣味', '刮开第一张教学票，给像素小店添件新工具。', '按住票面来回拖动。店里的金币是虚拟的，进度留在当前浏览器。'),
    ('normal-detour', '1e64ff5bdd4d47d13e99894021a2c8ecab6935701e31920c40344955ce3507a3',
     '小八大冒险 2.0', '趣味', '路标说往右。要不，先往左走两步？', '建议用电脑。跟着第一关的按键提示试一次跳跃，再看看脚下。'),
    ('qmark-sticker', 'a45327ec78acd8f356bb28393f9405698a340bb61893d9acaf8a1c556efed593',
     '问号脸 · 26 张', '创意', '同一张脸，替你说出二十六种语气。', '左右翻看三组表情，点开一张放大。想想最近哪条消息适合用它来回。'),
    ('calorie-battle', '78bce8129b9a054ac71e5a7672d1d658a96ed24907697d4a251845204ac1cd51',
     '热量比拼', '生活', '晚饭过后，两个人各自记得哪一道菜？', '和同伴各选一个昵称，轮流记下一道菜，再对照两份记录。'),
    ('phil-skills', '0664799cbd916a8f6ed57f36150b8e586827de6ec207d8db222b5854518a1d7b',
     '哲学 AI 技能库', '学习', '计算足以解释智能吗？从一份哲学课大纲读起。', '先看站内导览，顺着课堂示例，从问题走到汇报。部分功能需要登录。'),
    ('harness-technical-blog', '1cc2957c72786918af6160fcd988c8552adf206efc475aa0886e36a56c457017',
     '聊聊我们在 Harness 的实践和思考', '工作', '智能体该记住什么，又该忘掉什么？', '从第六节的图解读起，顺着联想与遗忘两条线，再回头看目录。'),
    ('persona-test', '91288711c040dc39062899e7b1d6299117c777bb474969002fecfcd8ed767408',
     '日常反应调查', '趣味', '悬疑互动故事，问卷会记住你之前的回答。', '含闪屏、模拟摄像头和被注视的情节。对闪光或这类场景敏感请跳过。无需填写真实个人信息。'),
]


def install(path):
    # Run once per process start, off the request thread. Check again under the
    # write lock so two replicas or a concurrent author submission cannot collide.
    with closing(sqlite3.connect(path, timeout=10)) as db:
        for slug, digest, title, category, brief, instructions in WORKS:
            key = 'app:' + slug
            domain = 'cc' if slug == 'scratch-shop' else 'cn'
            url = f'https://artifact.catsco.{domain}/{slug}/'
            exists = 'SELECT 1 FROM submissions WHERE id=? OR url IN (?,?)'
            params = (key, url, url.rstrip('/'))
            if db.execute(exists, params).fetchone():
                continue
            try:
                html = public_page(url)
                if hashlib.sha256(html).hexdigest() != digest:
                    logging.warning('Skipped changed editorial release %s', slug)
                    continue
                entry = snapshot(dict(id=key, owner='editorial', url=url, release=digest, mode='public-html'), html)
                with db:
                    db.execute('BEGIN IMMEDIATE')
                    if db.execute(exists, params).fetchone():
                        continue
                    cursor = db.execute("""INSERT INTO submissions
                        (id, owner, author, url, release, version, commit_id, mode, title, category,
                         brief, instructions, digest, code, state, decided)
                        VALUES (:id,:owner,'晴间选送',:url,:release,1,:commit_id,:mode,:title,
                                :category,:brief,:instructions,:digest,:code,'approved',CURRENT_TIMESTAMP)""",
                        dict(entry, title=title, category=category, brief=brief, instructions=instructions))
                    curation.audit(db, cursor.lastrowid, 'editorial', 'select', '首批选送')
                    db.execute('INSERT INTO shortlist VALUES (?)', (cursor.lastrowid,))
            except (Problem, sqlite3.Error):
                logging.warning('Skipped unavailable editorial release %s', slug)

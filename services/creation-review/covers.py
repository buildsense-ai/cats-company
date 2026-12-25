"""Only accept a bounded, browser-normalized cover. Never store original files."""
import base64
import binascii
from io import BytesIO
from PIL import Image
from artifacts import Problem, check

PREFIX = 'data:image/jpeg;base64,'
LIMIT = 192 * 1024


def encode(raw):
    return PREFIX + base64.b64encode(raw).decode('ascii')


def prepare(value):
    check(isinstance(value, str) and value.startswith(PREFIX), '请重新选择封面图片')
    check(len(value) <= len(PREFIX) + 4 * LIMIT // 3, '封面太大，请换一张', 413)
    try:
        raw = base64.b64decode(value[len(PREFIX):], validate=True)
        with Image.open(BytesIO(raw), formats=['JPEG']) as image:
            check(image.size == (960, 540), '封面尺寸不正确，请重新选择')
            rgb = image.convert('RGB')
        rgb.info.clear()
        output = BytesIO()
        rgb.save(output, format='JPEG', quality=84)
        rgb.thumbnail((352, 198), Image.Resampling.LANCZOS)
        thumb = BytesIO()
        rgb.save(thumb, format='JPEG', quality=78)
        return output.getvalue(), thumb.getvalue()
    except (binascii.Error, ValueError, OSError, Image.DecompressionBombError) as error:
        raise Problem(400, '无法读取封面，请重新选择') from error


def attach(db, items):
    # Keep original-size covers out of the list, histories and code downloads.
    for item in items:
        thumb = db.execute('SELECT thumb FROM submission_covers WHERE seq=?', (item['seq'],)).fetchone()
        if thumb:
            item['cover'] = encode(thumb[0])


# Keep one normalized image per content hash across draft and public revisions.
POSTER_LIMIT = 288 * 1024

def store_poster(db, value):
    import hashlib
    header, _, data = value.partition(',')
    fmt = {'data:image/jpeg;base64':'JPEG','data:image/png;base64':'PNG'}.get(header)
    check(fmt, '请重新上传展览图片')
    try:
        raw = base64.b64decode(data, validate=True)
        check(0 < len(raw) <= POSTER_LIMIT, '展览图片太大', 413)
        digest = hashlib.sha256(raw).hexdigest()
        if db.execute('SELECT 1 FROM issue_images WHERE digest=? AND format=?',(digest,fmt)).fetchone():
            return digest
        with Image.open(BytesIO(raw), formats=[fmt]) as image:
            check(max(image.size) <= 1800 and getattr(image, 'n_frames', 1) == 1, '展览图片尺寸不正确')
            pixels = image.convert('RGBA' if fmt=='PNG' else 'RGB')
        pixels.info.clear()
        output = BytesIO()
        pixels.save(output, format=fmt, quality=85)
        raw = output.getvalue()
        if fmt=='JPEG' and len(raw)>POSTER_LIMIT:
            output = BytesIO()
            pixels.save(output,format=fmt,quality=68,optimize=True)
            raw = output.getvalue()
        check(len(raw)<=POSTER_LIMIT, '展览图片过大，请降低图片尺寸或更换图片', 413)
        digest = hashlib.sha256(raw).hexdigest()
        db.execute('INSERT OR IGNORE INTO issue_images VALUES(?,?,?)',(digest,fmt,raw))
        return digest
    except (binascii.Error, ValueError, OSError, Image.DecompressionBombError) as error:
        raise Problem(400, '无法读取展览图片') from error

def poster_url(db,digest):
    row = db.execute('SELECT format,data FROM issue_images WHERE digest=?',(digest,)).fetchone()
    if not row:
        return ''
    return 'data:image/'+row[0].lower()+';base64,'+base64.b64encode(row[1]).decode('ascii')

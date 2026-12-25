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

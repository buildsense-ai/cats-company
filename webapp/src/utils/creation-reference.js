import {reviewRequest} from './creation-review';
import {readStorageValue, removeStorageValue, writeStorageValue} from './storage-access';

const key = 'qingjian.creation-reference';
export async function referenceDraft(seq) {
  const work = await reviewRequest('open', {seq, reference:true});
  const lines = ['我想参考这个造物，做一个自己的版本。', '作品链接　' + work.url];
  if (work.repository) {
    lines.push('公开代码仓　' + work.repository, '参照版本　' + work.revision);
  }
  return [...lines, '', '我的想法是：'].join('\n');
}

// The standalone gallery can cross a login boundary. Carry only an expiring
// public selection, then verify the listing again under the destination session.
export function transferSelection(seq, uid) {
  if (!writeStorageValue(key, JSON.stringify({seq,uid,at:Date.now()}), 'sessionStorage')) {
    throw Error('浏览器无法保存选择，请在工作台的造物库中打开这个作品。');
  }
  window.location.assign('/');
}

export function takeSelection(uid) {
  const raw = readStorageValue(key, 'sessionStorage');
  if (!raw || !uid) return;
  removeStorageValue(key, 'sessionStorage');
  try {
    const selected = JSON.parse(raw);
    if (selected.uid && String(selected.uid) !== String(uid)) return;
    if (Number.isSafeInteger(selected.seq) && selected.seq>0 &&
        selected.at<=Date.now() && Date.now()-selected.at < 15*60*1000) return selected.seq;
  } catch { /* stale session value */ }
}

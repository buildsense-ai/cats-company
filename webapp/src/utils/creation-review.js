import { getToken, getAuthRevision } from '../auth-session';

const galleryStream = 'application/x-ndjson';

function validateGallery(data) {
  if (!Array.isArray(data?.items)) throw Error('造物列表没有加载完，请重试。');
}

// A slow gallery can send a verified preview followed by the full snapshot.
// UTF-8 characters and lines may both span network chunks.
async function readGallery(response, onPreview) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw Error('造物列表没有加载完，请重试。');
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const item = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (item.error) throw Error(item.error);
        if (!item.partial) return item;
        validateGallery(item);
        onPreview(item);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function reviewRequest(action, payload = {}, { signal, onPreview } = {}) {
  const revision = getAuthRevision();
  const token = getToken();
  const gallery = action === 'gallery';
  const stream = gallery && onPreview && typeof ReadableStream !== 'undefined';
  const controller = gallery ? new AbortController() : null;
  const abort = () => controller?.abort();
  // Bound both attempts and body consumption, including a stalled stream.
  const timer = gallery ? setTimeout(abort, 16000) : null;
  signal?.addEventListener('abort', abort);
  function checkSession() {
    if (revision !== getAuthRevision()) throw Error('账号已切换，请刷新');
    if (signal?.aborted) throw Error('请求已取消');
    if (controller?.signal.aborted) throw Error('读取造物超时，请重试。');
  }
  const send = () => fetch('/qingjian-review/api/' + action, {
    method: 'POST', redirect: 'error', cache: 'no-store',
    signal: controller?.signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(stream ? { Accept: galleryStream } : {}) },
    body: JSON.stringify(payload),
  });
  try {
    checkSession();
    let response = await send();
    // Only the public catalogue read is replayable. Never retry a submission or a like.
    if (gallery && [502, 503, 504].includes(response.status)) {
      await new Promise(resolve => setTimeout(resolve, 450));
      checkSession();
      response = await send();
    }
    const type = response.headers.get('content-type') || '';
    let result;
    if (stream && response.ok && type.includes(galleryStream)) {
      result = await readGallery(response, data => {
        checkSession();
        onPreview(data);
      });
    } else {
      if (!type.includes('application/json')) throw Error('造物审核服务未接入或暂时不可用，请稍后重试。');
      result = await response.json();
    }
    checkSession();
    if (!response.ok) throw Object.assign(Error(result.error || '暂时无法连接造物服务'), { status: response.status });
    if (gallery) validateGallery(result);
    return result;
  } catch (error) {
    checkSession();
    if (gallery && (error instanceof TypeError || error instanceof SyntaxError)) {
      throw Error('暂时无法加载造物，请重试。');
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

import { getToken, getAuthRevision } from '../auth-session';

export async function reviewRequest(action, payload = {}, { signal } = {}) {
  const revision = getAuthRevision();
  const token = getToken();
  const response = await fetch('/qingjian-review/api/' + action, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(payload),
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw Error('造物审核服务未接入或暂时不可用，请稍后重试。');
  }
  const result = await response.json();
  if (revision !== getAuthRevision()) throw Error('账号已切换，请刷新');
  if (!response.ok) throw Error(result.error || '暂时无法连接造物服务');
  return result;
}

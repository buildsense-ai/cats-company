// Only the two official sites share public builds. Keep preview and
// self-hosted environments on their own origin.
export async function findAndroidDownload(file, bytes, signal, origin = window.location.origin) {
  const origins = origin === 'https://app.catsco.cc' ? ['https://app.catsco.cn', origin] : [origin];
  for (const host of origins) {
    if (signal.aborted) break;
    const url = new URL('/downloads/' + file, host).href;
    const request = new AbortController();
    const abort = () => request.abort();
    signal.addEventListener('abort', abort);
    const timer = setTimeout(abort, host === origin ? 10000 : 3000);
    try {
      const res = await fetch(url, {
        method: 'HEAD', credentials: 'omit', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', signal: request.signal,
      });
      const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const size = res.headers.get('content-length');
      if (!request.signal.aborted && res.ok &&
          ['application/vnd.android.package-archive', 'application/octet-stream'].includes(type) &&
          (size == null || Number(size) === bytes)) return url;
    } catch {
      // Unreachable, blocked, or timed out. Try the original site if available.
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  return null;
}

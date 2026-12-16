// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const html = readFileSync(new URL('../../server/chat_download.html', import.meta.url), 'utf8');
const script = html.match(/<script [^>]*>([\s\S]+)<\/script>/)[1];

// Exercise the same standalone script embedded by Go, without a real storage account.
async function download(scenario) {
  const elements = {};
  const bytes = [], ranges = [], grants = [];
  const writer = {
    write: vi.fn(async chunk => {
      if (scenario === 'disk') throw Error();
      bytes.push(...chunk);
    }),
    close: vi.fn(), abort: vi.fn(async () => {}),
  };
  const location = { pathname: '/api/chat-download/ticket', replace: vi.fn() };
  const fetch = vi.fn(async (url, options) => {
    if (url === location.pathname) {
      grants.push(options);
      if (scenario === 'revoked' && grants.length === 3) return new Response(null, { status: 403 });
      return Response.json({ name: 'test.bin', size: 4, download_url: `https://storage.invalid/${grants.length}` });
    }
    ranges.push([url, options]);
    if (scenario === 'expired' && ranges.length === 2) return new Response(null, { status: 403 });
    const first = ranges.length === 1;
    return new Response(new Uint8Array(first ? [1, 2] : [3, 4]), { status: 206, headers: {
      'Content-Length': first ? '4' : '2',
      'Content-Range': first || scenario === 'range' ? 'bytes 0-3/4' : 'bytes 2-3/4',
      ETag: !first && scenario === 'version' ? '"other"' : '"file"',
    } });
  });
  runInNewContext(script, {
    document: { getElementById: id => elements[id] ??= {} }, location, fetch,
    window: scenario === 'fallback' ? {} : { showSaveFilePicker: async () => ({ createWritable: async () => writer }) },
    sessionStorage: { getItem: () => 'synthetic' }, URL, AbortController, ReadableStream,
    setTimeout: (fn, ms) => { if (ms < 30000) queueMicrotask(fn); }, clearTimeout() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  expect(elements.normal.hidden).toBe(false);
  if (scenario === 'fallback') await elements.normal.onclick();
  else await elements.save.onclick();
  for (const grant of grants) expect(grant).toMatchObject({ method: 'POST', mode: 'same-origin', redirect: 'error', headers: { Authorization: 'Bearer synthetic' } });
  for (const [, options] of ranges) {
    expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    expect(Object.keys(options.headers)).toEqual(['Range']);
  }
  return { writer, bytes, ranges, grants, elements, location };
}

it('renews grants on early EOF and expired signature, appending only the missing bytes', async () => {
  const { writer, bytes, ranges } = await download('expired');
  expect(ranges.map(([url, o]) => [url, o.headers.Range])).toEqual([
    ['https://storage.invalid/2', 'bytes=0-3'], ['https://storage.invalid/3', 'bytes=2-3'], ['https://storage.invalid/4', 'bytes=2-3'],
  ]);
  expect(bytes).toEqual([1, 2, 3, 4]);
  expect(writer.close).toHaveBeenCalledOnce();
});

it.each(['revoked', 'version', 'range', 'disk'])('discards incomplete writes: %s', async scenario => {
  const { writer, bytes, ranges } = await download(scenario);
  expect(ranges).toHaveLength(['revoked', 'disk'].includes(scenario) ? 1 : 2);
  expect(bytes).toEqual(scenario === 'disk' ? [] : [1, 2]);
  expect(writer.abort).toHaveBeenCalledOnce();
  expect(writer.close).not.toHaveBeenCalled();
});

it('offers ordinary download without a file picker and obtains a fresh grant', async () => {
  const { elements, location } = await download('fallback');
  expect(elements.save.hidden).toBe(true);
  expect(location.replace).toHaveBeenCalledWith('https://storage.invalid/2');
});

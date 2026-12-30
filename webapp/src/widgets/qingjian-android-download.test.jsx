import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AndroidPass, TideDevices } from './tide-objects';

vi.mock('../utils/device-aliases', () => ({ useDeviceAliases: () => ({names:{}}) }));
vi.mock('../api', () => ({
  api: { getDevices: vi.fn(async () => ({devices:[]})) },
  resolveMediaURL: url => url,
}));

const file = 'CatsCo-Qingjian-45.apk';
const url = location.origin + '/downloads/' + file;
const apk = 'application/vnd.android.package-archive';
const response = (type = apk, size = '41840479') => ({
  ok: true, headers: new Headers({'Content-Type':type, 'Content-Length':size}),
});
let host, root;

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('ships the verified Android preview, not a pointer or the SPA', () => {
  const bytes = readFileSync('public/downloads/' + file);
  expect(bytes.length).toBe(41840479);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    '09a948d000f7e16f6431314f15e8d79d84caf4b1c289916a75c194052521e529');
});

test('offers the same-origin app in My Devices with a QR even for an empty device list', async () => {
  await act(async () => root.render(<TideDevices user={{uid:7, username:'test'}}/>));
  expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({
    method:'HEAD', credentials:'omit', redirect:'error',
  }));
  const link = host.querySelector('a[download]');
  expect(link.href).toBe(url);
  expect(link.download).toBe(file);
  expect(host.querySelector('[role="img"] svg')).toBeTruthy();
  expect(host.textContent).toContain('还没有连接设备');
});

test('Android gets a direct download instead of a self-scan prompt', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14)');
  await act(async () => root.render(<AndroidPass/>));
  expect(host.querySelector('a[download]').href).toBe(url);
  expect(host.querySelector('[role="img"]')).toBeNull();
});

test('the task device picker only checks for the package when expanded', async () => {
  await act(async () => root.render(<AndroidPass compact/>));
  const toggle = host.querySelector('button');
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('a[download]').href).toBe(url);
  await act(async () => toggle.click());
  expect(host.querySelector('a[download]')).toBeNull();
});

test.each([['text/html','1162'], [apk, '20'], ['application/json','41840479']])(
  'rejects incorrect responses (%s, %s bytes) and retries', async (type, size) => {
    fetch.mockResolvedValueOnce(response(type, size));
    await act(async () => root.render(<AndroidPass/>));
    expect(host.querySelector('a[download], [role="img"]')).toBeNull();
    expect(host.textContent).toContain('暂时无法下载');
    await act(async () => host.querySelector('button').click());
    expect(host.querySelector('a[download]').href).toBe(url);
  });

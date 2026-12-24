import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { PilotSubmit, reviewPilot } from './review-pilot';
import { reviewRequest } from '../utils/creation-review';
import { print } from './editors/again/print';

const session = vi.hoisted(() => ({ revision: 6 }));
vi.mock('../auth-session', () => ({
  getToken: () => 'local-test-session',
  getAuthRevision: () => session.revision,
}));

afterEach(() => { vi.unstubAllGlobals(); });

test('only the numeric pilot UID opts into the submission UI', async () => {
  expect(reviewPilot(1598)).toBe(true);
  expect(reviewPilot('1598')).toBe(true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    for (const uid of [undefined, 1599, 'usr1598', '01598', { display_name: '1598' }]) {
      expect(reviewPilot(uid)).toBe(false);
      await act(async () => root.render(<PilotSubmit uid={uid}/>));
      expect(host.textContent).toBe('');
    }
  } finally { await act(async () => root.unmount()); }
});

test('session change discards a previous account’s pending review response', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => {
    session.revision++;
    return new Response(JSON.stringify({ admin: true }), { headers: { 'Content-Type': 'application/json' } });
  }));
  await expect(reviewRequest('queue')).rejects.toThrow('账号已切换');
});

test('editorial bylines and text are escaped, games are not hardwired into the poster', () => {
  const attack = '<img src=x onerror="alert(1)">';
  const html = print(attack, Array(3).fill({ author: attack }));
  expect(html.includes(attack)).toBe(false);
  expect(html.match(/&lt;img/g)).toHaveLength(4);
  expect(html.includes('play-work')).toBe(true);
  expect(html.includes('/*GAMES*/')).toBe(false);
});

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

test('batch submission only sends selected releases and retries only the failed entry', async () => {
  const { PublishButton } = await import('./creation-review');
  const host = document.createElement('div');
  const root = createRoot(host);
  const works = ['first', 'second', 'third', 'fourth', 'fifth'].map(id => ({
    id, release: 'version-' + id, visibility: 'public', url: 'https://' + id + '.app.test',
    title: id, description: 'ready',
  }));
  works[3].visibility = 'private';
  works[4].release = null;
  const calls = [];
  const response = (data, status=200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type':'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    if (url.endsWith('/mine')) return response({ works, history:[{id:'third',state:'pending'}] });
    calls.push(JSON.parse(body));
    return calls.length === 2 ? response({error: '请重试'}, 502) : response({seq:calls.length});
  }));
  const open = HTMLDialogElement.prototype.showModal;
  const close = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  try {
    await act(async () => root.render(<PublishButton/>));
    await act(async () => host.querySelector('button').click());
    const dialog = document.querySelector('dialog.qp-sheet');
    const options = dialog.querySelectorAll('input[type=checkbox]');
    expect(options).toHaveLength(3);
    expect(options[2].disabled).toBe(true);
    for (const option of [options[0],options[1]]) await act(async () => option.click());
    await act(async () => dialog.querySelector('.qp-submit-bar .qp-main').click());
    for (const input of dialog.querySelectorAll('textarea')) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'打开即玩');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      });
    }
    await act(async () => dialog.querySelector('[name=consent]').click());
    const submit = async () => act(async () => dialog.querySelector('[type=submit]').click());
    await submit();
    expect(calls.map(x => x.id)).toEqual(['first','second']);
    expect(calls[0]).toEqual({ id:'first', title:'first', release:'version-first', category:'生活',
      brief:'ready', instructions:'打开即玩', consent:true });
    expect(dialog.querySelectorAll('textarea')).toHaveLength(1);
    expect(dialog.querySelector('textarea').value).toBe('打开即玩');
    await submit();
    expect(calls.map(x => x.id)).toEqual(['first','second','second']);
    expect(dialog.textContent).toContain('已送审 2 件');
  } finally {
    await act(async () => root.unmount());
    HTMLDialogElement.prototype.showModal = open;
    HTMLDialogElement.prototype.close = close;
  }
});

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { suggestedFolders, useTideFolders } from './tide-folders';

const app = (id, title, collection) => ({ id, title, section: 'app', collection });
const apps = [app('a','潮汐档案'), app('b','潮汐档案 v2'), app('c','迷你跳跃','趣味'), app('d','猜牌游戏','趣味')];

test('suggestions keep assigned items out and prioritize projects, related versions and categories', () => {
  const topic = { projectId:4, projectName:'暑假旅行' };
  const folders = [{ name:'潮汐档案', ids:['old'] }];
  expect(suggestedFolders([...apps, app('old','原有笔记'), {
    id:'e', section:'image', title:'地图', topic:{...topic,topicId:'grp_1'},
  }, {
    id:'f', section:'file', title:'行程', topic:{...topic,topicId:'grp_2'},
  }], folders)).toEqual([
    { name:'潮汐档案 2', ids:['a','b'] },
    { name:'暑假旅行', ids:['e','f'] },
    { name:'趣味', ids:['c','d'] },
  ]);
  expect(folders).toEqual([{ name:'潮汐档案', ids:['old'] }]);
});

test('grouping moves the selection in a single write, supports undo and preserves it on save failure', async () => {
  const root = createRoot(document.createElement('div'));
  const initial = [{ name:'旧稿', ids:['a','c'] }];
  const key = 'tide-folders-local-test';
  let state;
  function Probe() { state = useTideFolders(key, initial); return null; }
  const write = vi.spyOn(localStorage, 'setItem');
  try {
    await act(async () => root.render(<Probe/>));
    await act(async () => { expect(state.group(apps.slice(0,2))).toBe(true); });
    expect(write).toHaveBeenCalledOnce();
    expect(state.active).toBe(1);
    expect(JSON.parse(localStorage.getItem(key))).toEqual([
      { name:'旧稿', ids:['c'] }, { name:'潮汐档案', ids:['a','b'] },
    ]);
    await act(async () => state.undo());
    expect(state.folders).toEqual(initial);
    expect(state.active).toBe(-1);
    write.mockImplementationOnce(() => { throw new Error('storage full'); });
    await act(async () => { expect(state.group(apps)).toBe(false); });
    expect(state.storageError).toBe(true);
    expect(state.folders).toEqual(initial);
    expect(state.active).toBe(-1);
  } finally {
    write.mockRestore();
    localStorage.removeItem(key);
    await act(async () => root.unmount());
  }
});

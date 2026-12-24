import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { activeWorks, Letter, portrait } from './tide-memories';

it('counts repeated terms once per task, drops classifiers and avoids a tied persona', () => {
  const tasks = ['整理一张照片','整理一张照片 照片','设计图标','设计海报'].map(name=>({name}));
  const {type,words} = portrait(tasks);
  expect(type).toBeNull();
  expect(words.find(([key])=>key==='照片')[1]).toHaveLength(2);
  expect(words.some(([key])=>key==='一张')).toBe(false);
  expect(portrait(tasks.slice(0,2)).type.label).toBe('收藏家');
});

it('uses work update dates in local time and excludes future and undated works', () => {
  const works = [new Date(2024,11,31),new Date(2025,0,1),new Date(2025,11,1),null].map((updated_at,id)=>({id:id+1,title:'作品',updated_at}));
  expect(activeWorks(works,2025,+new Date(2025,5,1))).toEqual([works[1]]);
});

it('sends only reviewed titles after explicit confirmation', async () => {
  const host=document.createElement('div');
  const root=createRoot(host);
  const calls=[];
  let letter;
  const api={previewBotPrompt:async (...args)=>{calls.push(args);return {answer:'见字如面。'};}};
  const click=selector=>act(async()=>host.querySelector(selector).click());
  try {
    await act(async()=>root.render(<Letter uid={7} api={api} save={v=>{letter=v;}}
      tasks={[{name:'不发送',body:'私密'},{name:'保留',body:'私密'}]}/>));
    await click('button');
    await click('.qy-memory');
    expect(calls).toHaveLength(0);
    await click('.qy-words button');
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0][2])).toEqual({titles:['保留']});
    expect(letter).toBe('见字如面。');
  } finally {await act(async()=>root.unmount());}
});

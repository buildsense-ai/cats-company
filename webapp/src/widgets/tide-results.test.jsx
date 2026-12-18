import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ChatMessage from './chat-message';
import { collectResults } from './tide-results';

const file = {name:'课堂活动总结.md',url:'/uploads/report.md',office_revision:'untrusted'};
const group = {type:'text', sender:{isBot:true}, message:{
  id:4, topic_id:'grp_1', from_uid:2, content_blocks:[{type:'file',payload:file}],
}};

it('indexes delivered files without uploads, private tools, other topics, streams or duplicate versions', () => {
  const other = (changes, id) => ({...group,message:{...group.message,id,...changes,
    content_blocks:[{type:'file',payload:{url:'/uploads/' + id + '.md'}}]}});
  const items = collectResults([group, {...group,type:'working',message:other({},5).message},
    other({from_uid:1},6),other({_streaming:true},7),other({topic_id:'grp_2'},8),group],[],1,'grp_1');
  expect(items).toHaveLength(1);
  expect(items[0].category).toBe('文档');
  expect(items[0].file.office_revision).toBeUndefined();
  expect(items[0].file.annotation_source.message_id).toBe(4);
});

it('only adds artifacts referenced by visible assistant text', () => {
  const known = [{id:'a',url:'https://example.org/report',title:'报告'},
    {id:'b',url:'https://example.org/hidden',title:'其他'}];
  const items = collectResults([{...group,message:{id:1,from_uid:2,content:known[0].url}}],known,1,'grp_1');
  expect(items.map(item => item.name)).toEqual(['报告']);
});

it.each([['running','正在执行'],['failed','执行失败'],['completed','执行记录'],['waiting','正在思考']])(
  'renders %s using the existing task signals', async (state, text) => {
    const node = document.createElement('div');
    const root = createRoot(node);
    const work = [{type:'tool_use',content:'read_file',metadata:{id:'a',input:{path:'课堂.md'}}}];
    if (state === 'failed' || state === 'completed') work.push({type:'tool_result',content:'结果',
      metadata:{tool_use_id:'a',is_error:state==='failed'}});
    try {
      await act(async () => root.render(<ChatMessage tide message={{id:23,from_uid:2,content:''}}
        workingOnly workingMessages={work} executionState={state==='waiting' ? undefined : state}
        replyPending={state==='waiting' ? 'waiting' : undefined} senderIsBot senderName="小巴"/>));
      expect(node.textContent).toContain(text);
      if (state==='failed') expect(node.textContent).toContain('1 项出错');
    } finally { await act(async () => root.unmount()); }
  });

it('folds successful runs and leaves failed work available for inspection', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const call = {type:'tool_use', content:'read_file',metadata:{id:'read',input:{path:'notes.md'}}};
  async function render(state, error = false) {
    const messages = [call];
    if (state !== 'running') messages.push({type:'tool_result',content:'result',
      metadata:{tool_use_id:'read',is_error:error}});
    await act(async () => root.render(<ChatMessage tide senderIsBot workingOnly
      message={{id:7,from_uid:2,content:''}} workingMessages={messages} executionState={state}/>));
  }
  const toggle = () => host.querySelector('.v3-working-toggle');
  try {
    await render('running');
    await act(async () => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    await render('completed');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await render('running');
    await act(async () => toggle().click());
    await render('failed',true);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-tool-state="error"]')).toBeTruthy();
  } finally { await act(async () => root.unmount()); }
});

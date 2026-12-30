import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,expect,vi,test} from 'vitest';
import {Simulate} from 'react-dom/test-utils';
import {CuratorChat,useCuratorChat} from './curator-chat';
import {api,getAuthRevision} from '../../../api';

vi.mock('../../../api',()=>({
  getAuthRevision:vi.fn(()=>1),
  api:{getBotDefinitionSkills:vi.fn(async()=>({skills:[]})),createGroup:vi.fn(),getGroupInfo:vi.fn(),
    sendMessage:vi.fn(),getMessages:vi.fn(),getConversationModelConfig:vi.fn(async()=>({})),getAgents:vi.fn(async()=>({agents:[{uid:33,relation:'owner'}]})),previewBotPrompt:vi.fn()},
}));

let root,chat;
const edit=vi.fn();
const board={rev:1};
const props={s:{order:[],title:'夏天'},board,enabled:true,candidates:[],edit,pane:{current:null}};
function Probe(options){chat=useCuratorChat(options);return null}
async function start(){
  let answer;
  const delayed=new Promise(resolve=>{answer=resolve});
  api.previewBotPrompt.mockReturnValueOnce(delayed);
  root=createRoot(document.createElement('div'));
  await act(async()=>root.render(<Probe {...props}/>));
  await act(async()=>{void chat.send('改成春天')});
  expect(chat.pending).toBe(true);
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
  expect(api.previewBotPrompt.mock.calls[0][4]).toEqual({curation:true,searchQuery:''});
  return async()=>act(async()=>answer({answer:'{"reply":"改好了","patch":{"title":"春天"}}'}));
}
afterEach(async()=>{
  await act(async()=>root?.unmount());
  getAuthRevision.mockReturnValue(1);
  vi.clearAllMocks();
});
test('applies exactly one local edit after a valid reply',async()=>{
  const finish=await start();
  await act(async()=>{void chat.send('不要重复发送')});
  await finish();
  expect(edit).toHaveBeenCalledExactlyOnceWith({order:[],title:'春天'},'curate:1');
  expect(chat.pending).toBe(false);
  expect(chat.thread.at(-1).changes).toEqual(['标题']);
});
test.each(['manual','close','switch','cancel'])('ignores late responses after %s',async(cause)=>{
  const finish=await start();
  if(cause==='manual')await act(async()=>root.render(<Probe {...props} buffer={{rev:1}}/>));
  if(cause==='close')await act(async()=>root.render(<Probe {...props} enabled={false}/>));
  if(cause==='switch')getAuthRevision.mockReturnValue(2);
  if(cause==='cancel')await act(async()=>chat.stop());
  await finish();
  expect(edit).not.toHaveBeenCalled();
  expect(chat.pending).toBe(false);
  expect(chat.text).toBe('改成春天');
  expect(chat.thread.at(-1).error).toBe(true);
});

test('shows and edits the actual web query, can opt out, and renders numbered source links',async()=>{
  const container=document.createElement('div');
  root=createRoot(container);
  function Chat(){
    const state=useCuratorChat(props);
    return <CuratorChat chat={state} show={props.s} count={0}/>;
  }
  api.previewBotPrompt.mockResolvedValueOnce({answer:'色块分区 [1]',sources:[{title:'展览',url:'https://museum.example/show'}]});
  await act(async()=>root.render(<Chat/>));
  const field=()=>container.querySelector('[aria-label="联网搜索词"]');
  const toggle=container.querySelector('.web-search-row button');
  expect(field()).toBeNull();
  await act(async()=>Simulate.change(container.querySelector('textarea'),{target:{value:'找找高级艺术展览参考'}}));
  expect(field().value).toBe('高级艺术展览');
  await act(async()=>toggle.click());
  expect(field()).toBeNull();
  await act(async()=>toggle.click());
  await act(async()=>Simulate.change(field(),{target:{value:'沉浸式色彩展'}}));
  await act(async()=>Simulate.submit(container.querySelector('form')));
  expect(api.previewBotPrompt.mock.calls[0][4]).toEqual({curation:true,searchQuery:'沉浸式色彩展'});
  const link=container.querySelector('.web-results a');
  expect(link.href).toBe('https://museum.example/show');
  expect(link.getAttribute('rel')).toContain('noreferrer');
  expect(link.textContent).toContain('museum.example');
  expect(edit).not.toHaveBeenCalled();
  expect(field()).toBeNull();
});

test('a conversational website request offers a visible search without applying an edit',async()=>{
  const container=document.createElement('div');
  root=createRoot(container);
  function Chat(){
    return <CuratorChat chat={useCuratorChat(props)} show={props.s} count={0}/>;
  }
  const text='不够精美，参考一下其他的网站呢';
  api.previewBotPrompt.mockResolvedValueOnce({answer:'试试看左右交错的陈列 [1]。',sources:[{title:'陈列'.repeat(60),url:'https://museum.example/night'}]});
  await act(async()=>root.render(<Chat/>));
  await act(async()=>Simulate.change(container.querySelector('textarea'),{target:{value:text}}));
  expect(container.querySelector('[aria-label="联网搜索词"]')?.value).toBe('线上展览 网站设计 作品陈列 案例');
  expect(api.previewBotPrompt).not.toHaveBeenCalled();
  await act(async()=>Simulate.submit(container.querySelector('form')));
  expect(api.previewBotPrompt.mock.calls[0][4]).toEqual({curation:true,searchQuery:'线上展览 网站设计 作品陈列 案例'});
  expect(container.querySelector('.web-results a').href).toBe('https://museum.example/night');
  expect(container.querySelector('.turn.error')).toBeNull();
  expect(edit).not.toHaveBeenCalled();
});

test('defaults to the last owned workbench assistant, discusses then arranges, direct mode stays explicit',async()=>{
  const home=document.createElement('div');
  root=createRoot(home);
  const {rememberLastTaskAgent}=await import('../../../utils/agent-task-topic');
  const agents=[{uid:33,display_name:'小巴',relation:'owner'},{uid:44,display_name:'工作台小巴',relation:'owner'}];
  rememberLastTaskAgent(77,agents[1]);
  api.getAgents.mockResolvedValueOnce({agents});
  api.createGroup.mockResolvedValue({group:{id:8}});
  api.getGroupInfo.mockResolvedValue({group:{id:8,kind:'agent_task',owner_id:77},members:[{user_id:44},{user_id:77}]});
  api.sendMessage.mockResolvedValueOnce({id:10}).mockResolvedValueOnce({id:12});
  api.getMessages.mockResolvedValueOnce({messages:[{id:11,from_uid:44,reply_to:10,type:'text',content:'先逛食记，再去煮汤圆。'}]})
    .mockResolvedValueOnce({messages:[{id:13,from_uid:44,reply_to:12,type:'text',content:{reply:'已排好',patch:{order:[6,9],exhibit:{layout:'zine'}}}}]});
  const candidates=[{seq:6,title:'环球食记'},{seq:9,title:'小巴汤圆铺'}];
  function Chat(){
    chat=useCuratorChat({...props,owner:77,candidates});
    return <CuratorChat chat={chat} show={props.s} count={2}/>;
  }
  try{
    await act(async()=>root.render(<Chat/>));
    expect(chat.bench.selected).toBe('44');
    await act(async()=>chat.send('想聊聊这两件作品怎么串起来'));
    expect(home.querySelector('.turn.assistant').textContent).toContain('先逛食记');
    expect(edit).not.toHaveBeenCalled();
    await act(async()=>home.querySelector('.turn.assistant .changes button').click());
    expect(edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({order:[6,9],exhibit:{layout:'zine'}}),'curate:2');
    expect(api.createGroup).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    expect(api.previewBotPrompt).not.toHaveBeenCalled();
    await act(async()=>Simulate.change(home.querySelector('[aria-label="策展助手"]'),{target:{value:''}}));
    api.previewBotPrompt.mockResolvedValueOnce({answer:'可以用杂志的版式。'});
    await act(async()=>chat.send('给点建议'));
    expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
  }finally{localStorage.removeItem('catsco_last_task_agent:v1:77')}
});

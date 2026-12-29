import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,expect,vi,test} from 'vitest';
import {useCuratorChat} from './curator-chat';
import {api,getAuthRevision} from '../../../api';

vi.mock('../../../api',()=>({
  getAuthRevision:vi.fn(()=>1),
  api:{getAgents:vi.fn(async()=>({agents:[{uid:33,relation:'owner'}]})),previewBotPrompt:vi.fn()},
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
  expect(api.previewBotPrompt.mock.calls[0][4]).toEqual({curation:true});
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

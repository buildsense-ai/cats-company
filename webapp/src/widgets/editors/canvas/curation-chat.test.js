import {expect, test, vi} from 'vitest';
import {readPlan, makeRequest, askCurator} from './curation-chat';

const works=[
  {seq:2,title:'贴纸',brief:'手机表情',cover:'sensitive-image',note:'review-only',owner:'not-for-chat'},
  {seq:3,title:'拼图',brief:'桌面游戏'},
];
const draft={title:'周末',intro:'随便逛逛',photo:'hen',upload:'sensitive-image',
  order:[2],notes:{2:'玩一玩',4:'not-for-chat'},bg:{kind:'image',upload:'sensitive-image',veil:22},
  colors:{button:'#123456'},positions:{phone:{title:{x:32,y:40,ax:0.5}}}};
const plan=patch=>readPlan(JSON.stringify({reply:'试试看',patch}),draft,works);

test('applies one delta without discarding uploaded photos, manual notes or phone anchors',()=>{
  const patch={bg:{veil:44},colors:{title:'#a8cd89'},order:[3,2],notes:{3:'等朋友的时候玩'},positions:{phone:{title:{y:55}}}};
  const {next,changes}=plan(patch);
  expect(next).toEqual({...draft,bg:{...draft.bg,veil:44},colors:{...draft.colors,...patch.colors},
    order:[3,2],notes:{...draft.notes,...patch.notes},positions:{phone:{title:{x:32,y:55,ax:0.5}}}});
  expect(changes).toContain('参展作品');
  expect(draft.bg.veil).toBe(22);
  expect(plan({photo:2}).next.upload).toBe('');
  expect(plan({bg:{photo:'plane'}}).next.upload).toBe(draft.upload);
  expect(plan({bg:{photo:'plane'}}).next.bg.upload).toBe('');
});

test('no-op, discussion and clarification do not create a new draft',()=>{
  const refs=readPlan('{"reply":"参考色纸。","patch":{},"refs":["paper","paper","constructor","https://invalid.example"]}',draft,works);
  expect(refs.refs).toEqual(['paper']);
  expect(refs.next).toBeNull();
  const fullReply='多一点留白。'.repeat(100)+'第三个方案';
  expect(makeRequest(draft,works,'desktop',[{role:'assistant',text:fullReply}],'用第三个').question).toContain('第三个方案');
  expect(plan({title:'周末'}).next).toBeNull();
  expect(readPlan('{"reply":"你偏爱哪个标题？"}',draft,works).next).toBeNull();
  expect(readPlan('\x60\x60\x60json\n{"reply":"好","patch":{"title":"在路上"}}\n\x60\x60\x60',draft,works).next.title).toBe('在路上');
});

test('rejects the entire edit if one field is invalid or references an unapproved work',()=>{
  for(const patch of [{order:[2,2]},{order:[2,8]},{order:['2']},{notes:{3:'没选中'}},{photo:3},
    {photo:'https://invalid.example'},{bg:{upload:'x'}},{bg:{kind:'other'}},{size:300},
    {positions:{phone:{title:{x:105}}}},{font:'楷体'},{colors:{title:'red'}},{button:'a'.repeat(11)},
    {live:true},{publish:true},{rev:23},JSON.parse('{"__proto__":{"test":true}}')]){
    expect(()=>plan({title:'别改了一半',...patch})).toThrow();
  }
  expect(()=>readPlan('{"reply":"oops","patch":',draft,works)).toThrow();
  expect(()=>readPlan('{"reply":"ok","publish":true}',draft,works)).toThrow();
});

test('bounds context, prioritizes selected works and excludes images and review metadata',()=>{
  const pool=Array.from({length:800},(_,index)=>({...works[1],seq:index+10,brief:'海'.repeat(140)}));
  const {question,prompt}=makeRequest(draft,[...pool,...works],'desktop',
    Array(20).fill({role:'user',text:'字'.repeat(620)}),'新'.repeat(640));
  expect(prompt).not.toMatch(/not-for-chat|review-only|sensitive-image/);
  expect(prompt).toContain('贴纸');
  expect(new TextEncoder().encode(question).length).toBeLessThan(8000);
  expect(new TextEncoder().encode(prompt).length).toBeLessThan(64000);
  const cancelled=[{role:'user',text:'蓝色'},{role:'assistant',text:'已取消',error:true}];
  expect(makeRequest(draft,works,'phone',cancelled,'再试试').question).not.toContain('蓝色');
});

test('uses an owned assistant and forwards subsequent edits with current state',async()=>{
  const api={getAgents:vi.fn().mockResolvedValue({agents:[{relation:'friend',uid:12}]}),
    previewBotPrompt:vi.fn().mockResolvedValue({answer:'{"reply":"好","patch":{"intro":"来玩"}}'})};
  const controller=new AbortController();
  const send=()=>askCurator(api,draft,works,'phone',[{role:'assistant',text:'想用哪种颜色？'}],'再短一点',controller.signal);
  await expect(send()).rejects.toThrow(/小巴/);expect(api.previewBotPrompt).not.toHaveBeenCalled();
  api.getAgents.mockResolvedValue({agents:[{uid:55,is_owner:true},{uid:44,display_name:'小巴',relation:'owner'}]});
  expect((await send()).next.intro).toBe('来玩');
  expect(api.previewBotPrompt).toHaveBeenCalledWith(44,expect.stringContaining('随便逛逛'),expect.stringContaining('想用哪种颜色'),controller.signal);
  controller.abort();
  await expect(send()).rejects.toThrow();
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
});

import {expect, test, vi} from 'vitest';
import {readPlan, makeRequest, askCurator, suggestedQuery, wantsSearch} from './curation-chat';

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

test('keeps independent edits but never accepts invalid settings or unapproved works',()=>{
  for(const patch of [{order:[2,2]},{order:[2,8]},{order:['02']},{notes:{3:'没选中'}},{photo:3},
    {photo:'https://invalid.example'},{bg:{upload:'x'}},{bg:{kind:'other'}},
    {colors:{title:'red'}},{button:'a'.repeat(11)},{exhibit:{chapters:{9:'未选'}}}]){
    const partial=plan({title:'去玩吧',...patch});
    expect(partial.next).toEqual({...draft,title:'去玩吧'});
    expect(partial.notice).toContain('保留了原来的设置');
    expect(()=>plan(patch)).toThrow(/画布保持原样/);
  }
  for(const patch of [{live:true},{publish:true},{rev:23},JSON.parse('{"__proto__":{"test":true}}')]){
    expect(()=>plan({title:'别改了一半',...patch})).toThrow();
  }
  expect(()=>readPlan('{"reply":"oops","patch":',draft,works)).toThrow();
  expect(()=>readPlan('{"reply":"ok","publish":true}',draft,works)).toThrow();
});

test('recovers shorthand and trailing commas without touching literal text or missing braces',()=>{
  const plan=readPlan('{"reply":"来,}玩","patch":{"story":"试试这家小店！","font":"楷体","ink":"#abc","size":"170","bg":{"veil":-4,},},}',draft,works);
  expect(plan.reply).toBe('来,}玩');
  expect(plan.next).toMatchObject({exhibit:{story:'试试这家小店！'},font:2,ink:'#aabbcc',size:150,bg:{veil:0,upload:draft.bg.upload}});
  expect(plan.notice).toContain('已自动修正');
  expect(readPlan('{"patch":{"story":"来玩吧"}}',draft,works).next.exhibit.story).toBe('来玩吧');
  expect(()=>readPlan('{"reply":"好","patch":{"story":"没写完"}',draft,works)).toThrow(/回复不完整/);
});

test('retains valid siblings, ignores invalid work IDs and reports exactly which copy was too long',()=>{
  const edit=plan({order:[2,7],notes:{2:'来玩！',7:'未上架'},exhibit:{story:'进来玩一局',motion:'x',closing:'长'.repeat(101)}});
  expect(edit.next.exhibit).toEqual({story:'进来玩一局'});
  expect(edit.next.notes).toEqual({...draft.notes,2:'来玩！'});
  expect(edit.changes).toEqual(['短评','策展手记']);
  expect(edit.notice).toContain('结语（最多100字）');
  expect(edit.notice).toContain('动效');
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
  expect(api.previewBotPrompt).toHaveBeenCalledWith(44,expect.stringContaining('随便逛逛'),expect.stringContaining('想用哪种颜色'),controller.signal,{searchQuery:''});
  controller.abort();
  await expect(send()).rejects.toThrow();
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
});

const referenceQuestion='找找高级艺术展览参考，要用饱和的色彩和分区和平滑动效';
function curatorAPI(){
  return {
    getAgents:vi.fn().mockResolvedValue({agents:[{uid:44,display_name:'小巴',relation:'owner'}]}),
    previewBotPrompt:vi.fn().mockResolvedValue({answer:'用色块分章 [paper]。让作品跨区移动。[flow][paper]'}),
  };
}
const ask=(api,signal=new AbortController().signal)=>askCurator(api,draft,works,'phone',[],referenceQuestion,signal);

test('sends only the current preview to the model once, never for reference-only turns',async()=>{
  const api=curatorAPI(),capture=vi.fn(()=>'compressed-thumbnail');
  const send=text=>askCurator(api,draft,works,'desktop',[],text,new AbortController().signal,draft,'',capture);
  await send(referenceQuestion);
  expect(capture).not.toHaveBeenCalled();
  api.previewBotPrompt.mockResolvedValueOnce({answer:'{"reply":"来玩吧","patch":{"exhibit":{"story":"灯亮啦，进店刮一张试试！"},"photo":"plane","bg":{"kind":"paper","photo":"shop"},"colors":{"title":"blue"}}}'});
  const plan=await send('策展手记有点怪，应该简单活泼些，邀请人来玩。然后文案和背景也没有关系');
  expect(capture).toHaveBeenCalledTimes(1);
  const [,prompt,question,,options]=api.previewBotPrompt.mock.calls[1];
  expect(options.posterJPEG).toBe('compressed-thumbnail');
  expect(prompt+question).not.toMatch(/compressed-thumbnail|sensitive-image/);
  expect(prompt).toContain('策展手记');
  expect(plan.next.exhibit.story).toContain('灯亮');
  expect(plan.next.bg).toEqual(draft.bg);
  expect(plan.next.upload).toEqual(draft.upload);
  expect(plan.changes).toEqual(['策展手记']);
  expect(plan.notice).toContain('配色');
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(2);
});

test('reference questions use a small read-only context with curated links, not the editing schema',async()=>{
  const api=curatorAPI();
  const plan=await ask(api);
  expect(plan).toEqual({reply:'用色块分章。让作品跨区移动。',refs:['paper','flow'],next:null,changes:[]});
  const [,prompt,question]=api.previewBotPrompt.mock.calls[0];
  expect(JSON.parse(question).request).toBe(referenceQuestion);
  expect(prompt).toContain('贴纸');
  expect(prompt).not.toMatch(/拼图|review-only|not-for-chat|sensitive-image|photoScale|patch/);
  expect(prompt.length).toBeLessThan(900);
  expect(makeRequest(draft,works,'phone',[],'找找高级艺术展览参考，先不改画布').referenceOnly).toBe(true);
  for(const edit of ['找找参考并直接做一版','找一个艺术展览参考，帮我改成紫色','给我三个方向','给我三个展览方向','用第二种分区方式']){
    expect(makeRequest(draft,works,'phone',[],edit).prompt).toContain('patch');
  }
  api.previewBotPrompt.mockResolvedValue({answer:'{"reply":"执行","patch":{"title":"未授权改动"}}'});
  await expect(ask(api)).rejects.toThrow('参考内容');
  expect(draft.title).toBe('周末');
});

test('combined inspiration and design requests still apply a validated edit',async()=>{
  const api=curatorAPI();
  api.previewBotPrompt.mockResolvedValue({answer:JSON.stringify({
    reply:'按色块分区，保留展览标题。',refs:['paper'],patch:{exhibit:{layout:'gallery',motion:'rise'}},
  })});
  const result=await askCurator(api,draft,works,'desktop',[],'找找参考并直接做一版',new AbortController().signal);
  expect(result.next.exhibit).toEqual({layout:'gallery',motion:'rise'});
  expect(result.next.title).toBe(draft.title);
  expect(result.next.upload).toBe(draft.upload);
});

test('only replays known pre-inference failures from legacy servers, once',async()=>{
  vi.useFakeTimers();
  try{
    const api=curatorAPI();
    api.getAgents.mockRejectedValueOnce({status:502});
    api.previewBotPrompt.mockRejectedValueOnce({status:503,data:{error:'当前账号的模型服务不可用'}});
    const result=ask(api);
    await vi.runAllTimersAsync();
    expect((await result).refs).toEqual(['paper','flow']);
    expect(api.getAgents).toHaveBeenCalledTimes(2);
    expect(api.previewBotPrompt).toHaveBeenCalledTimes(2);
    expect(api.previewBotPrompt.mock.calls[1]).toEqual(api.previewBotPrompt.mock.calls[0]);
  }finally{vi.useRealTimers()}
});

test.each([
  [{status:502,data:{error:'模型没有返回文字，请重试'}},'没有返回正文'],
  [{status:502,data:{error:'策展回复未完成'}},'回复没有写完'],
  [{status:503,data:{error:'private upstream details'}},'暂时连不上'],
  [{status:503,code:'preview_relay_unavailable',data:{error:'当前账号的模型服务不可用'}},'中转服务'],
  [{status:503,code:'preview_key_inactive'},'密钥未启用'],
  [{status:503,retryAfter:'2',data:{error:'当前账号的模型服务不可用'}},'账号暂时'],
  [{status:504},'超时'],
  [{status:429},'繁忙'],
  [{status:401},'登录'],
])('does not repeat a model request after %j',async(error,reason)=>{
  const api=curatorAPI();
  api.previewBotPrompt.mockRejectedValue(error);
  await expect(ask(api)).rejects.toThrow(reason);
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
});

test('cancellation stops a pending recovery before the next call',async()=>{
  vi.useFakeTimers();
  try{
    const controller=new AbortController();
    const api=curatorAPI();
    api.previewBotPrompt.mockRejectedValue({status:503,data:{error:'当前账号的模型服务不可用'}});
    const rejected=expect(ask(api,controller.signal)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.runAllTimersAsync();
    await rejected;
    expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
  }finally{vi.useRealTimers()}
});

const onlineSources=[{title:'色光展',url:'https://museum.example/show'}, {title:'不安全',url:'javascript:alert(1)'}];
const askWeb=(api,text=referenceQuestion)=>askCurator(api,draft,works,'phone',[],text,
  new AbortController().signal,draft,'色彩与分区');

test('offers a per-turn web query for reference requests without searching for ordinary edits',()=>{
  for(const q of [referenceQuestion,'联网查一下最新数字艺术展','找找参考并直接做一版','搜一下装置艺术'])expect(wantsSearch(q)).toBe(true);
  for(const q of ['标题改成联网搜索','小巴的联网搜索按钮放在右边','换个颜色','不用联网，找找参考','给我三个展览方向','先不要搜索最新展览'])expect(wantsSearch(q)).toBe(false);
  expect(suggestedQuery(referenceQuestion)).toBe('高级艺术展览 饱和的色彩和分区和平滑动效');
  expect(suggestedQuery('找找艺术展参考，先不改画布')).toBe('艺术展');
  expect(suggestedQuery('展'.repeat(640))).toHaveLength(128);
});

test('web research retains only relay links and valid citation numbers, never changing the canvas',async()=>{
  const api=curatorAPI();
  api.previewBotPrompt.mockResolvedValue({answer:'这里按色块分区 [1]，其他 [2][77]。',sources:onlineSources});
  const plan=await askWeb(api);
  expect(plan).toMatchObject({next:null,refs:[],reply:'这里按色块分区 [1]，其他。',
    sources:[{n:1,title:'色光展',host:'museum.example',url:'https://museum.example/show'}]});
  const [,prompt,question,,opts]=api.previewBotPrompt.mock.calls[0];
  expect(opts).toEqual({searchQuery:'色彩与分区'});
  expect(prompt).not.toMatch(/teamLab|paper|sensitive-image|not-for-chat/);
  expect(JSON.parse(question).request).toBe(referenceQuestion);
  api.previewBotPrompt.mockResolvedValueOnce({answer:'{"reply":"改了","patch":{"title":"不该应用"}}',sources:onlineSources});
  await expect(askWeb(api)).rejects.toMatchObject({sources:[expect.objectContaining({title:'色光展'})]});
});

test('a combined web request uses the normal editor validator and cannot quietly use a local example',async()=>{
  const api=curatorAPI();
  const answer='{"reply":"按色彩分章 [1]","refs":["paper"],"patch":{"exhibit":{"motion":"rise"}}}';
  api.previewBotPrompt.mockResolvedValueOnce({answer,sources:onlineSources});
  const plan=await askWeb(api,'找找艺术参考并直接做一版');
  expect(plan.next.exhibit.motion).toBe('rise');
  expect(plan.refs).toEqual([]);
  expect(plan.sources).toHaveLength(1);
  expect(api.previewBotPrompt.mock.calls[0][1]).not.toMatch(/teamLab|请勿声称实时搜索/);
  api.previewBotPrompt.mockResolvedValueOnce({answer});
  await expect(askWeb(api,'联网查找并直接做一版')).rejects.toThrow('网页来源');
});

test.each([['search_empty','没有找到'],['search_timeout','超时'],['search_limit','额度'],['search_unavailable','暂时不可用']])(
  'does not invoke the relay twice after %s',async(code,reason)=>{
    const api=curatorAPI();
    api.previewBotPrompt.mockRejectedValue({status:503,code,data:{error:'当前账号的模型服务不可用'}});
    await expect(askWeb(api)).rejects.toThrow(reason);
    expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
  });

test('never guesses gallery IDs or silently drops a work after normalizing numbers',()=>{
  const direction={title:'游乐场夜光票根',layout:'gallery',paper:'#112233',ink:'#ffffff',accent:'#ffaabb'};
  const make=patch=>readPlan(JSON.stringify({reply:'好了',patch}),draft,works,{direction});
  const content={intro:'进场啦。',exhibit:{story:'先领一张票。'}};
  for(const order of [['2',2],['8'],['02'],['2.0'],['2e0'],[true],[null],[' 2'],['2件'],['9007199254740993']]){
    expect(()=>make({...content,order})).toThrow(/作品/);
  }
  expect(()=>make({...content,intro:'甲'.repeat(91)})).toThrow(/导语.*90/);
  expect(()=>make({...content,exhibit:{story:'甲'.repeat(241)}})).toThrow(/手记.*240/);
  expect(()=>make({order:[2],intro:'进场啦。'})).toThrow(/缺少策展手记/);
});

test('website inspiration in a follow-up stays read-only and leaves private feedback out of search',async()=>{
  const text='不够精美，参考一下其他的网站呢';
  expect(wantsSearch(text)).toBe(true);
  expect(wantsSearch('有点挤，可以参考一下别人的官网吗？')).toBe(true);
  expect(wantsSearch('不联网，参考一下其他的网站呢')).toBe(false);
  expect(wantsSearch('标题改成参考一下其他网站')).toBe(false);
  expect(wantsSearch('先别参考其他网站')).toBe(false);
  expect(suggestedQuery(text)).toBe('线上展览 网站设计 作品陈列 案例');
  expect(suggestedQuery('不够精美，参考一下博物馆的官网')).toContain('博物馆');
  expect(makeRequest(draft,works,'phone',[],text).referenceOnly).toBe(true);
  expect(makeRequest(draft,works,'phone',[],'参考其他网站，帮我改成紫色',true).referenceOnly).toBeFalsy();
  const api=curatorAPI();
  api.previewBotPrompt.mockResolvedValueOnce({answer:'{"reply":"用留白把第一张票根衬出来 [1]。","patch":{}}',sources:onlineSources});
  const capture=vi.fn();
  const plan=await askCurator(api,draft,works,'desktop',[],text,new AbortController().signal,draft,suggestedQuery(text),capture);
  expect(plan).toMatchObject({reply:'用留白把第一张票根衬出来 [1]。',next:null,changes:[]});
  expect(plan.sources).toHaveLength(1);
  expect(capture).not.toHaveBeenCalled();
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
  expect(api.previewBotPrompt.mock.calls[0][1]).not.toContain('patch');
});

test('plain advice outside known search phrases is readable and can never modify the draft',async()=>{
  const api=curatorAPI();
  api.previewBotPrompt.mockResolvedValueOnce({answer:'开场可以只放一张票根，让人先猜猜今晚有什么。'});
  const reply=await askCurator(api,draft,works,'phone',[],'好像少了点什么，你怎么看？',new AbortController().signal);
  expect(reply).toMatchObject({next:null,changes:[],reply:'开场可以只放一张票根，让人先猜猜今晚有什么。'});
  expect(reply.notice).toContain('画布未改动');
  expect(api.previewBotPrompt).toHaveBeenCalledTimes(1);
  for(const bad of ['建议如下：{"patch":','{"reply":"没写完','\x60\x60\x60json\n{"patch":{}}','[{"patch":{}}]','文字'.repeat(801)]){
    expect(()=>readPlan(bad,draft,works)).toThrow();
  }
});

test('prioritizes explicitly named works without copying private submission fields or cover data',()=>{
  const list=Array.from({length:500},(_,i)=>({seq:100+i,title:'作品'+i,brief:'介绍'.repeat(55)}));
  list.push({seq:777,title:'随手手账',note:'private-note',cover:'sensitive-image',code:'raw-code'});
  const text='挑一些精美的项目串起来，可以有随手手账';
  const {prompt}=makeRequest(draft,[...works,...list],'desktop',[],text);
  expect(prompt).toContain('随手手账');
  expect(prompt).not.toMatch(/private-note|sensitive-image|raw-code|not-for-chat/);
  expect(wantsSearch(text)).toBe(false);
  expect(plan({order:['3','2']}).next.order).toEqual([3,2]);
});

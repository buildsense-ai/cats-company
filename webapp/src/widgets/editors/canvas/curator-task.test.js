import {expect,test,vi} from 'vitest';
import {canSwitch,runTask,taskAnswer} from './curator-task';
import {ownedBots} from './curation-chat';

const agent={uid:44,display_name:'小巴',relation:'owner'};
const topicId='grp_81';
const task={topicId,groupId:81};
const photo={layer:'photo'};
const show={title:'小店',order:[1],upload:'original',bg:{kind:'image',upload:'do-not-send'},fit:'card'};
const patch={fit:'hidden',positions:{desktop:{title:{x:45,ax:.5}}}};
const groupInfo={group:{id:81,kind:'agent_task',owner_id:7},members:[{user_id:7},{user_id:44}]};
function sample(){
  const sent=vi.fn(async()=>({id:12}));
  const api={
    getGroupInfo:vi.fn(async()=>groupInfo),
    sendMessage:sent,
    getMessages:vi.fn(async()=>{
      const turn=sent.mock.calls[0][1].client_msg_id;
      return {messages:[{from_uid:44,id:13,content:JSON.stringify({turn,reply:'配图和标题都改了',patch})}]};
    }),
    uploadImage:vi.fn(async()=>({file_key:'file.jpg',url:'/uploads/file.jpg'})),
  };
  return {api,agent,task,owner:7,candidates:[{seq:1,cover:'private-cover',note:'private-note'}],
    show,context:{...show,focus:photo},thread:[],device:'desktop',text:'这个去掉，旁边的字往中间挪一点',
    check:()=>true,signal:new AbortController().signal};
}

test('an owned task uses one conversation send, a preview and a reference without locking other edits',async()=>{
  const args=sample();
  const plan=await runTask({...args,skill:'design-helper',capture:()=>btoa('preview')});
  const {api}=args;
  expect(api.sendMessage).toHaveBeenCalledTimes(1);
  const [id,msg]=api.sendMessage.mock.calls[0];
  expect(id).toBe(topicId);
  expect(msg.content).toContain('"focus":{"layer":"photo"}');
  expect(msg.content).toContain('design-helper');
  expect(msg.content).not.toMatch(/"scope":|original|do-not-send|private-note|private-cover/);
  expect(msg.content_blocks[1].payload.file_key).toBe('file.jpg');
  expect(api.uploadImage.mock.calls[0][0].type).toBe('image/jpeg');
  expect(plan.next).toEqual({...show,...patch});
  expect(plan.changes).toEqual(['配图','排版']);
});

test('locking a photo leaves type in place and describes only the actual edit',async()=>{
  const args=sample();
  const plan=await runTask({...args,context:{...args.context,scope:photo}});
  expect(plan.next).toEqual({...show,fit:'hidden'});
  expect(plan.reply).not.toContain('标题');
  expect(args.api.uploadImage).not.toHaveBeenCalled();
  expect(args.api.sendMessage.mock.calls[0][1].content_blocks).toBeUndefined();
});

test('only replies from this assistant to this turn can edit the poster',()=>{
  const key={topicId,uid:'44',after:12,turn:'this-turn'};
  const row={topic_id:topicId,id:13,from_uid:'usr44',content:'{"turn":"this-turn","reply":"好了","patch":{},}'};
  for(const change of [{topic_id:'grp_82'},{from_uid:45},{id:12},{deleted_at:1},{content:'稍等'},
    {content:'{"turn":"earlier","reply":"不行"}',reply_to:12}]){
    expect(taskAnswer([{...row,...change}],key)).toBeNull();
  }
  expect(JSON.parse(taskAnswer([row],key))).toEqual({reply:'好了',patch:{}});
  const blocks=[{type:'text',text:'\x60\x60\x60json\n{"reply":"已修改"}\n\x60\x60\x60'}];
  expect(JSON.parse(taskAnswer([{...row,reply_to:12,content_blocks:blocks}],key))).toEqual({reply:'已修改'});
});

test('never deliver a poster to an expanded task or another account',async()=>{
  for(const changed of [{members:[...groupInfo.members,{user_id:90}]},{group:{...groupInfo.group,owner_id:22}},
    {group:{...groupInfo.group,kind:'standard'}},{members:[{user_id:7},{user_id:74}]}]){
    const args=sample();
    args.api.getGroupInfo.mockResolvedValueOnce({...groupInfo,...changed});
    await expect(runTask({...args,capture:()=>btoa('private')})).rejects.toThrow(/成员/);
    expect(args.api.uploadImage).not.toHaveBeenCalled();
    expect(args.api.sendMessage).not.toHaveBeenCalled();
  }
  const args=sample();
  args.check=()=>!args.api.uploadImage.mock.calls.length;
  await expect(runTask({...args,capture:()=>btoa('private')})).rejects.toThrow(/变化/);
  expect(args.api.sendMessage).not.toHaveBeenCalled();
});

test('unavailable workbench features never change a bot default or select a shared bot',()=>{
  expect(ownedBots([agent,{relation:'friend',uid:9},{uid:20,is_owner:false,relation:'owner'}])).toEqual([agent]);
  const enabled={runtime_supported:true,session_model_switching_enabled:true,runtime_conversation_model_supported:true,models:[{id:'m'}]};
  expect(canSwitch(enabled)).toBe(true);
  for(const flag of ['management_enabled','runtime_supported','session_model_switching_enabled','runtime_conversation_model_supported'])
    expect(canSwitch({...enabled,[flag]:false})).toBe(false);
});

test('the gallery direction accepts quoted candidate numbers in one task, preserving artwork',async()=>{
  const args=sample();
  const direction={title:'游乐场夜光票根',concept:'沿着夜光票根逛游乐场',layout:'gallery',paper:'#132143',ink:'#ffffff',accent:'#ffc561'};
  args.context={...args.show,direction};
  args.text='按《游乐场夜光票根》的长廊方向，直接生成整场展览。';
  args.candidates.push({seq:2,title:'拼图'});
  args.api.getMessages.mockImplementationOnce(async()=>({
    messages:[{from_uid:44,id:13,content:JSON.stringify({
      turn:args.api.sendMessage.mock.calls[0][1].client_msg_id,
      reply:'长廊布置好了',patch:{intro:'来领一张夜场票吧。',order:['2',1],notes:{2:'先拼一张票根'},
        story:'灯一亮，先来拼图。',exhibit:{features:{2:true},chapters:{2:'入场'}}},
    })}],
  }));
  const plan=await runTask(args);
  expect(args.api.sendMessage).toHaveBeenCalledTimes(1);
  expect(plan.next).toMatchObject({title:direction.title,order:[2,1],upload:'original',bg:args.show.bg,
    exhibit:{layout:'gallery',story:'灯一亮，先来拼图。',features:{2:true},chapters:{2:'入场'}}});
});

test('with web search off, the selected personal task only returns advice without uploading a poster',async()=>{
  const args=sample();
  args.text='不够精美，参考一下其他的网站呢';
  const capture=vi.fn();
  args.api.getMessages.mockImplementationOnce(async()=>({
    messages:[{from_uid:44,id:13,content:JSON.stringify({
      turn:args.api.sendMessage.mock.calls[0][1].client_msg_id,reply:'让封面多留一点空白。',patch:{},
    })}],
  }));
  const plan=await runTask({...args,capture});
  expect(plan).toMatchObject({next:null,changes:[],reply:'让封面多留一点空白。'});
  expect(capture).not.toHaveBeenCalled();
  expect(args.api.uploadImage).not.toHaveBeenCalled();
  expect(args.api.sendMessage.mock.calls[0][1].content).not.toContain('photoScale');
  const other=sample();
  await expect(runTask({...other,text:args.text})).rejects.toThrow(/参考内容/);
});

test('only accepts plain advice from a final linked reply, never stale progress or partial edits',()=>{
  const key={topicId,uid:'44',after:12,turn:'this-turn'};
  const row={type:'text',topic_id:topicId,id:13,from_uid:'usr44',reply_to:12,content:'留一圈空白试试看。'};
  expect(taskAnswer([row],key)).toBe(row.content);
  for(const change of [{reply_to:11},{from_uid:45},{type:'tool'},{_streaming:true},
    {metadata:{presentation_role:'process'}},{content:'AI文本:稍等'},{content:'上次的方案 {"patch":'}]){
    expect(taskAnswer([{...row,...change}],key)).toBeNull();
  }
  const structured={...row,id:14,content:'{"turn":"this-turn","reply":"好了","patch":{"intro":"进来玩"}}'};
  expect(JSON.parse(taskAnswer([row,structured],key)).patch.intro).toBe('进来玩');
});

test('even valid-looking edits from progress, tools or a streaming fragment cannot change the exhibition',()=>{
  const key={topicId,uid:'44',after:12,turn:'this-turn'};
  const row={topic_id:topicId,id:13,from_uid:'usr44',reply_to:12,content:'{"turn":"this-turn","reply":"好了","patch":{"order":[2]}}'};
  for(const change of [{type:'tool'},{_streaming:true},{metadata:{presentation_role:'process'}},
    {content_blocks:[{type:'text',presentation_role:'process',text:row.content}]}]){
    expect(taskAnswer([{...row,...change}],key)).toBeNull();
  }
});

test('a final JSON object decoded by the message history endpoint edits the current task immediately',async()=>{
  const args=sample();
  args.text='看看现在已经有的项目，选比较精美的串吧。可以有环球食记、煮汤圆和随手刊，还可以有其他的';
  args.candidates=[{seq:1,title:'环球食记 · Food Atlas'},{seq:6,title:'把你煮了！·小巴汤圆铺'},{seq:9,title:'随手手账'}];
  const poll=args.api.getMessages.mockImplementationOnce(async()=>({messages:[{
    type:'text',msg_type:'text',from_uid:44,id:13,topic_id:topicId,content:{
      turn:args.api.sendMessage.mock.calls[0][1].client_msg_id,reply:'从世界餐桌走到自己的厨房，最后把今天写下来。',
      patch:{order:['1',6,9],exhibit:{layout:'gallery',features:{1:true},chapters:{6:'回到厨房'}}},
    },
  }]})).mockRejectedValueOnce(Error('missed a valid final reply'));
  const result=await runTask(args);
  expect(poll).toHaveBeenCalledOnce();
  expect(result.next).toMatchObject({order:[1,6,9],exhibit:{layout:'gallery',features:{1:true},chapters:{6:'回到厨房'}}});
  expect(args.api.sendMessage).toHaveBeenCalledOnce();
  expect(args.api.sendMessage.mock.calls[0][1].content).toContain('随手手账');
});

test('object replies require a verified turn or explicit reply and cannot cross task boundaries',()=>{
  const key={topicId,uid:'44',after:12,turn:'this-turn'};
  const row={id:13,topic_id:topicId,from_uid:44,type:'text',reply_to:12,content:{reply:'好了',patch:{order:[9,6]}}};
  expect(JSON.parse(taskAnswer([row],key))).toEqual(row.content);
  for(const change of [{reply_to:0},{topic_id:'grp_82'},{from_uid:45},{deleted_at:1},
    {content:{...row.content,turn:'earlier'}},{reply_to:11,content:{...row.content,turn:key.turn}},
    {type:'tool'},{metadata:{presentation_role:'process'}},{_streaming:true}]){
    expect(taskAnswer([{...row,...change}],key)).toBeNull();
  }
});

test('a malformed linked final result ends the wait without sending the request again',async()=>{
  const args=sample();
  args.api.getMessages.mockResolvedValueOnce({messages:[{type:'text',from_uid:44,id:13,reply_to:12,
    content_blocks:[{type:'text',presentation_role:'result',text:'{"patch":{"order":['}]}]});
  await expect(runTask(args)).rejects.toThrow('修改方案不完整');
  expect(args.api.getMessages).toHaveBeenCalledOnce();
  expect(args.api.sendMessage).toHaveBeenCalledOnce();
});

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

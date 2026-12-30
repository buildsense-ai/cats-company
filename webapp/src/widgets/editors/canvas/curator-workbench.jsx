import React,{useEffect,useRef,useState} from 'react';
import {ChevronDown,Layers3} from 'lucide-react';
import {api,getAuthRevision} from '../../../api';
import {readLastTaskAgent} from '../../../utils/agent-task-topic';
import {ownedBots} from './curation-chat';
import {botID,botName,openTask,runTask,canSwitch,verifyTask} from './curator-task';
import {isConversationOverrideActive} from '../../../utils/conversation-model-state';

export function useCuratorWorkbench(owner,enabled,title){
  const [agents,setAgents]=useState(null),[selected,pick]=useState('');
  const [task,setTask]=useState(null),[config,setConfig]=useState(null);
  const [skills,setSkills]=useState([]),[skill,setSkill]=useState('');
  const [busy,wait]=useState(false),[error,fail]=useState('');
  const session=useRef(getAuthRevision()),version=useRef(0);
  const current=n=>version.current===n&&getAuthRevision()===session.current;
  const agent=agents?.find(item=>botID(item)===selected);
  const active=!!owner&&!!agent;
  useEffect(()=>()=>{version.current++},[]);
  useEffect(()=>{
    if(!owner||!enabled||agents!==null)return;
    const ctrl=new AbortController();
    api.getAgents({signal:ctrl.signal,timeoutMs:10000}).then(result=>{
      if(ctrl.signal.aborted||getAuthRevision()!==session.current)return;
      const list=ownedBots(result.agents||[]);
      const last=readLastTaskAgent(owner);
      setAgents(list);
      pick(botID(list.find(a=>botID(a)===last)||list.find(a=>botName(a)==='小巴')||list[0]));
    }).catch(()=>{if(!ctrl.signal.aborted){setAgents([]);fail('暂时读不到助手列表。')}});
    return ()=>ctrl.abort();
  },[owner,enabled,agents]);
  useEffect(()=>{
    if(!active)return;
    let cancelled=false;
    api.getBotDefinitionSkills(selected).then(result=>{
      if(cancelled||getAuthRevision()!==session.current)return;
      const choices=(result.skills||[]).filter(s=>s.enabled!==false&&s.skillId)
        .map(s=>({id:String(s.skillId),name:s.displayName||s.name||s.skillId}));
      setSkills(choices);
    }).catch(()=>{if(!cancelled)setSkills([])});
    return ()=>{cancelled=true};
  },[selected,active]);
  function reset(){
    version.current++;setTask(null);setConfig(null);setSkill('');fail('');wait(false);
  }
  function select(id){
    reset();pick(id);setSkills([]);
  }
  async function connect(n){
    if(!active||!current(n))throw Error('账号已切换，请重新打开策展页。');
    if(task)return task;
    const created=await openTask(agent,title);
    if(!current(n))throw Error('当前任务已切换。');
    setTask(created);
    window.dispatchEvent(new Event('cc:data-changed'));
    return created;
  }
  async function model(id){
    if(!active||busy)return;
    const n=version.current;
    wait(true);fail('');
    try{
      const topic=await connect(n);
      await verifyTask(api,topic,owner,agent);
      if(!current(n))return;
      const choice=config?.models?.find(m=>m.id===id);
      if(id&&id!=='inherit'&&!choice)throw Error();
      const result=id?await api.updateConversationModelConfig(selected,topic.topicId,choice?
        {kind:'catalog',model_id:choice.id,reasoning_effort:choice.default_reasoning_effort||''}:{kind:'inherit'}):
        await api.getConversationModelConfig(selected,topic.topicId);
      if(!current(n))return;
      setConfig(result);
      if(!canSwitch(result))fail('这个助手暂不支持按任务切换模型，沿用默认模型。');
    }catch{
      if(current(n))fail('未能确认任务模型，请重试。');
    }finally{if(current(n))wait(false)}
  }
  async function run(args){
    const n=version.current;
    const topic=await connect(n);
    if(!args.check()||!current(n))throw Error('任务已变化。');
    if(!config){
      api.getConversationModelConfig(selected,topic.topicId).then(value=>{
        if(current(n))setConfig(previous=>previous||value);
      }).catch(()=>{});
    }
    return runTask({...args,api,owner,task:topic,agent,skill,check:()=>current(n)&&args.check()});
  }
  return {owner,agents,selected,select,active,task,config,model,skills,skill,setSkill,busy,error,run,reset,
    loading:!!owner&&agents===null};
}

export function WorkbenchControls({bench,disabled,online,change}){
  const {agents,selected,active,task,config,skills,skill,setSkill,error}=bench;
  const value=isConversationOverrideActive(config)?config.desired?.model_id:'inherit';
  return <>
    <div className="desk-tools">
      <label><select aria-label="策展助手" value={selected} disabled={disabled||bench.loading} onChange={e=>change(e.target.value)}>
        {bench.loading?<option value="">读取助手中…</option>:<option value="">直接对话</option>}
        {agents?.map(a=><option key={botID(a)} value={botID(a)}>{botName(a)}</option>)}
      </select><ChevronDown size={13}/></label>
      {(!active||online)&&!bench.loading&&<span className="direct-model" title="使用当前账号的模型额度，不新建工作台任务">GLM-5.3-Flash</span>}
      {active&&!online&&(canSwitch(config)?<label>
        <select aria-label="仅此任务的模型" value={value} disabled={disabled} onChange={e=>bench.model(e.target.value)}>
          <option value="inherit">跟随助手</option>
          {config.models.map(m=><option key={m.id} value={m.id} disabled={m.available===false||m.enabled===false}>{m.label||m.id}</option>)}
        </select><ChevronDown size={13}/>
      </label>:<button disabled={disabled} onClick={()=>bench.model()} title="只设置当前策展任务的模型">
        {bench.busy?'连接中…':config?'默认模型':task?'查看模型':'建任务选模型'}
      </button>)}
      {active&&!online&&skills.length>0&&<label className="desk-skills"><Layers3 size={13}/>
        <select aria-label="本轮使用的技能" value={skill} disabled={disabled} onChange={e=>setSkill(e.target.value)}>
          <option value="">技能</option>
          {skills.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>}
    </div>
    {error&&<div role="alert" className="desk-warning">{error}</div>}
  </>;
}

// Browser bridge. The server issues an ephemeral nonce, never its API key.
let token;
const label=document.getElementById('model-label');
const box=document.getElementById('connect');
const form=box.querySelector('form');
const field=form.querySelector('input');
const stateText={ready:'已连接',rejected:'密钥无效',configured:'已配置',missing:'连接模型'};
function show(data){
  if(data.token)token=data.token;
  label.textContent='AnyRouter · '+stateText[data.state];
  label.dataset.state=data.state;
  box.querySelector('output').textContent='当前状态　'+stateText[data.state];
}
async function status(){
  const r=await fetch('/local/status',{headers:{'X-Curator':'local'},cache:'no-store'});
  if(!r.ok)throw Error();
  show(await r.json());
}
async function send(url,data,signal,progress,refreshed=false){
  if(!token)await status();
  const r=await fetch('/local/'+url,{method:'POST',headers:{'Content-Type':'application/json','X-Curator':token},signal,body:JSON.stringify(data)});
  if(r.status===403&&!refreshed){await status();return send(url,data,signal,progress,true)}
  let result;
  if(r.headers.get('content-type')?.includes('application/x-ndjson')){
    const reader=r.body.getReader(),decoder=new TextDecoder();
    let buffer='';
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      buffer+=decoder.decode(value,{stream:true});
      const lines=buffer.split('\n');buffer=lines.pop();
      for(const line of lines){
        if(!line)continue;
        const msg=JSON.parse(line);
        if(msg.progress)progress?.(msg.progress);else result=msg;
      }
    }
    if(!result)throw Error('生成中断，上一版已保留。');
  }else result=await r.json();
  if(!r.ok||result.error){
    if([403,401].includes(r.status))await status().catch(()=>{});
    throw Error(result.error||'请重新打开本机服务。');
  }
  return result;
}
label.onclick=()=>{form.reset();box.showModal();status().catch(()=>{box.querySelector('output').textContent='请先启动本机服务。'})};
box.querySelector('.close').onclick=()=>box.close();
box.onclose=()=>form.reset();
form.onsubmit=async e=>{
  e.preventDefault();
  const key=field.value.trim();
  if(!key)return;
  field.value='';
  try{show(await send('session',{key}));box.close()}catch(err){box.querySelector('output').textContent=err.message}
};
box.querySelector('.forget').onclick=async()=>{
  field.value='';
  try{show(await send('session',{key:''}))}catch(err){box.querySelector('output').textContent=err.message}
};
status().catch(()=>{label.textContent='本机服务未启动'});
// A single local adapter, scoped to the demo. No platform accounts are queried.
export const getAuthRevision=()=>0;
export const api={
  async getAgents(){return {agents:[{id:1,display_name:'小巴',relation:'owner'}]}},
  compilePart:(input,signal)=>send('compile',input,signal),
  async previewBotPrompt(_,prompt,question,signal,progress){
    try{
      if(typeof progress!=='function')progress=undefined;
      const result=await send('talk',{prompt,question,stream:!!progress},signal,progress);
      show({state:'ready'});return result;
    }catch(err){
      if(err instanceof TypeError)throw Error('本机服务未连接。请重新启动本机服务，再刷新本页。');
      throw err;
    }
  }
};

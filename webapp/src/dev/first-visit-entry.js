// This entry is loaded only by the isolated first-visit Vite server.
import './first-visit.css';
const key = 'cc-demo:first-visit';
const fresh = () => ({
  user: { uid: crypto.getRandomValues(new Uint32Array(1))[0] || 7001, username: '', display_name: '', account_type: 'human', created_at: new Date().toISOString().split('.')[0] + 'Z' },
  claimed: false, groups: [], messages: [], personal: {}, skills: [],
  definition: { selected: 'default' }, revision: 1,
});
const agent = { uid: 501, id: 501, user_id: 501, username: 'xiaoba', display_name: '小巴',
  role: '助手', relation: 'owner', is_owner: true, is_cloud: true, account_type: 'bot', is_bot: true, online: true, status: 'online', tenant_name: 'demo' };
const state = JSON.parse(sessionStorage.getItem(key) || 'null') || fresh();
const save = () => sessionStorage.setItem(key, JSON.stringify(state));
const skills = [
  { id: 'demo/summary', name: '会议纪要', description: '把会议记录整理成结论和待办。', category: '办公协作' },
  { id: 'demo/ideas', name: '写作搭档', description: '把一个想法写成可以分享的短文。', category: '内容写作' },
].map(skill => ({...skill, latestVersion: '1.0.0', author: {name:'CatsCo',displayName:'CatsCo'}, publishedAt: '2026-11-01T08:00:00Z', contentHash:'a'.repeat(64)}));
function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers:{'Content-Type':'application/json'} });
}
function answer(question, prompt) {
  const brief = /这次.*简短|只讲重点|尽量简短/.test(question + prompt);
  const detail = /这次.*详细/.test(question) || (!brief && /详细展开|说清依据|分步说明/.test(prompt));
  if (/工作汇报\s*PPT/i.test(question)) return brief ? '这次汇报最想讲哪几件事？' : '这次汇报最想讲哪几件事？把手头的进展或数据发给我，我来帮你安排每一页。';
  if (/整理电脑桌面/.test(question)) return brief ? '把桌面截图发给我，我帮你分分类。' : '把桌面截图发给我吧。我会按你有哪些文件列个分类清单，你看看这样找东西顺不顺手。';
  if (/晚饭|晚餐|菜单|鸡蛋|面条/.test(question)) {
    if (detail) return '可以做鸡蛋面。先煎蛋，盛出来后用同一口锅烧水下面，最后加青菜和煎好的蛋。这样做用料少，也少洗一个锅。';
    if (!brief && /十分钟/.test(question) && /面条/.test(question)) return '来碗青菜鸡蛋面吧。先煎个蛋，直接加水。水开后下面，按包装上的时间煮，最后一分钟放青菜。出锅前加点盐就好。';
    return brief ? '做碗鸡蛋面，十分钟左右。' : '今晚吃鸡蛋面怎么样？加一把青菜，简单也舒服。';
  }
  if (/会议|纪要/.test(question)) return brief ? '把会议记录发我，我来整理结论和待办。' : '把会议记录贴过来吧。我会整理成会议结论、负责人和下一步三部分。';
  if (/番茄钟/.test(question)) return brief ? '先用专注 25 分钟、休息 5 分钟？' : '我们可以先做一个 25 分钟专注、5 分钟休息的番茄钟。你想要提示音吗？';
  if (/网页|网站/.test(question)) return brief ? '网页准备给谁看？' : '一起做吧。你想做给谁看？知道读者后，我们就能先定首页的内容。';
  if (/邀约|周末.*见面/.test(question)) return brief ? '周末有空见一面吗？你哪天方便？' : '周末想约你出来坐坐，你周六还是周日方便？时间我们一起定。';
  return brief ? '你最想先解决哪一部分？' : '你希望最后得到什么样的结果？可以告诉我一个例子，我们从那里开始。';
}
const sockets = new Set();
function appendMessage(group, sender, text, metadata = {}) {
  const id = state.messages.length + 1, topic = 'grp_' + group.id, now = new Date().toISOString();
  const m = { id, seq_id:id, topic_id:topic, from_uid:sender.uid, from_name:sender.display_name, content:text, type:'text', created_at:now, role:sender.is_bot?'assistant':'user', ...metadata };
  state.messages.push(m);
  setTimeout(() => {
    const data = { ...m, seq:id, from:'usr'+sender.uid, topic, ts:now };
    for (const socket of sockets) socket.onmessage?.({data:JSON.stringify({data})});
  }, sender.is_bot ? 180 : 0);
  return m;
}
async function service(path, query, method, body) {
  const user = state.user;
  if (path === '/api/auth/register') {
    if (body.code !== '123456') return response({error:'本地体验验证码为 123456'}, 400);
    state.registered = true; save(); return {};
  }
  if (path === '/api/auth/login') {
    if (!state.registered) return response({error:'请先使用本地体验资料注册'}, 400);
    return {...user, token:'preview.'+btoa(JSON.stringify({userId:user.uid,exp:Math.floor(Date.now()/1000)+86400}))+'.local'};
  }
  if (path === '/api/auth/send-code') return {};
  if (path === '/api/me') return user;
  if (path === '/api/me/update') { user.display_name = body.display_name.trim(); save(); return user; }
  if (path === '/api/relay/invite/redeem') {
    if (body.code.toUpperCase() !== 'XIAOBA') return response({error:'本地体验邀请码为 XIAOBA'},400);
    state.claimed = true; save();
    if (!user.display_name) localStorage.setItem('cc_workspace_onboarding_v1:'+user.uid,'dismissed');
    return {success:true};
  }
  const agents = state.claimed ? [{...agent, avatar_url:state.avatar || '', first_task_started:state.groups.length > 0}] : [];
  if (path === '/api/agents') return {agents};
  if (path === '/api/bots' && method === 'PATCH') { state.avatar = body.avatar_url; save(); return {}; }
  if (path === '/api/bots') return {bots:agents};
  if (path === '/api/friends') return {friends:agents};
  if (path === '/api/bots/model-config') return {configured:true, status:'applied', desired:{kind:'catalog',model_id:'demo'}, applied:{kind:'catalog',model_id:'demo'},models:[{id:'demo',label:'体验模型'}]};
  if (path === '/api/agents/prompt' || path === '/api/bots/definition' || path === '/api/bots/definition/prompt') {
    if (method === 'PATCH') {state.definition = body.prompt; state.revision++; save();}
    return {configured:true, revision:state.revision, definition:{prompt:state.definition}, runtime:{appliedRevision:state.revision}};
  }
  if (path === '/api/bots/definition/prompt-preview') return {answer:answer(body.question, body.prompt)};
  if (path === '/api/groups/create') {
    const group = {id:state.groups.length+1,name:body.name,owner_id:user.uid, agent_ids:[agent.uid], member_count:2,
      kind:'agent_task', is_agent_task:true, has_bot:true, created_at:new Date().toISOString(), prompt:state.definition.selected==='custom'?state.definition.customSystemPrompt:''};
    state.groups.unshift(group);save();return {group,topic:'grp_'+group.id};
  }
  if (path === '/api/groups') return {groups:state.groups};
  if (path === '/api/groups/info') return {group:state.groups.find(g=>g.id===Number(query.get('id'))),members:[{...user,user_id:user.uid},agent]};
  if (path === '/api/messages/send') {
    const group = state.groups.find(g=>'grp_'+g.id===body.topic_id);
    if (!group) return response({error:'请先新建任务'},400);
    const message = appendMessage(group,user,body.content,{client_msg_id:body.client_msg_id});
    const task = [], prefs = {};
    for (const clause of String(body.content).split(/[，,。；;！!\n]+/u).map(s=>s.trim()).filter(Boolean)) {
      const name = clause.match(/^(?:以后)?(?:请)?叫我([\p{L}\p{N}· _-]{1,24})$/u);
      if (name && !/帮我|我想/.test(name[1])) prefs.name = name[1].trim();
      else if (/^(以后|今后)(都)?(回答|回复)?(简短|简洁)(一点|点)?$/.test(clause)) prefs.style = '尽量简短';
      else if (/^(以后|今后)(都)?(回答|回复)?详细(一点|点)?$/.test(clause)) prefs.style = '详细展开';
      else task.push(clause);
    }
    Object.assign(state.personal,prefs);
    let reply = task.length ? answer(task.join('，'),[group.prompt,state.personal.style].filter(Boolean).join('\n')) : '好，记住了。';
    if (prefs.name) reply = prefs.name+'，'+reply;
    appendMessage(group,agent,reply);save();return {message, id:message.id, seq_id:message.id};
  }
  if (path === '/api/messages') return {messages:state.messages.filter(m=>m.topic_id===query.get('topic_id')).slice().reverse()};
  if (method === 'GET' && path === '/api/conversations/fork') return response({error:'session_fork_not_found'},404);
  if (path === '/api/conversations') return {conversations:state.groups.map(g=>({...g,topic:'grp_'+g.id,topic_id:'grp_'+g.id,group_id:g.id,is_group:true}))};
  if (path === '/api/skillhub/skills' || path.endsWith('/catalogue/skills')) return {skills,items:skills,total:skills.length};
  if (path.startsWith('/api/skillhub/skills/')) {
    const skill = skills.find(s=>decodeURIComponent(path).includes(s.id));
    return {skill,...skill,versions:[{version:'1.0.0'}]};
  }
  if (path === '/api/bots/definition/skills' || path === '/api/agents/skills') {
    if (method==='PATCH' || method==='PUT') {state.skills=body.skills || [];save();}
    return {botId:String(agent.uid),revision:1,skills:state.skills};
  }
  if (path.startsWith('/v1/images/')) {
    const sample = await fetch('/src/dev/persona-fox.jpg');
    const bytes = new Uint8Array(await sample.arrayBuffer());
    return {data:[{b64_json:btoa(Array.from(bytes,n=>String.fromCharCode(n)).join(''))}]};
  }
  if (path === '/api/upload' && query.get('type') === 'image') return {url:'/src/dev/persona-fox.jpg'};
  if (method === 'GET') return {items:[],groups:[],messages:[],skills:[],applications:[],projects:[],devices:[],friends:[],agents:[],total:0};
  if (/read|presence|sync|register-device/.test(path)) return {};
  return response({error:'此操作未接入本地演示。'},400);
}
function install() {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, options = {}) => {
    const url = new URL(input.url || input,location.href);
    if (url.protocol === 'data:' || url.protocol === 'blob:') return nativeFetch(input,options);
    if (url.origin !== location.origin) return response({error:'此体验使用本地数据'},403);
    if (!/^\/(api|local|local-xiaoba|v1|v0)\//.test(url.pathname)) return nativeFetch(input,options);
    const body = typeof options.body === 'string' ? JSON.parse(options.body || '{}') : {};
    const data = await service(url.pathname,url.searchParams,options.method || 'GET',body);
    return data instanceof Response ? data : response(data);
  };
  const NativeSocket = window.WebSocket;
  class DemoSocket {
    readyState = 0;
    constructor(){sockets.add(this);queueMicrotask(()=>{if(sockets.has(this)){this.readyState=1;this.onopen?.();}});}
    send(){}
    close(){sockets.delete(this);this.readyState=3;this.onclose?.();}
  }
  window.WebSocket = class extends NativeSocket {
    constructor(url,...args){if(new URL(url,location.href).pathname==='/v0/channels') return new DemoSocket();super(url,...args);}
  };
}
if (location.pathname === '/first-visit') {
  sessionStorage.removeItem(key);
  sessionStorage.setItem('oc_token','');
  sessionStorage.removeItem('oc_user');
  location.replace('/register');
} else if (location.pathname === '/guide-preview/styles') {
  import('./guide-styles-preview').then(({ mountGuideStyles }) => mountGuideStyles());
} else if (/^\/guide-preview\/(drag|skills|devices)\/?$/.test(location.pathname)) {
  // Use a demo identity in memory. Keep the tab's original login on return.
  install();
  const savedToken = sessionStorage.getItem('oc_token');
  sessionStorage.setItem('oc_token', 'context-guide-fixture');
  const restoreTab = () => {
    if (savedToken === null) sessionStorage.removeItem('oc_token');
    else sessionStorage.setItem('oc_token', savedToken);
    window.removeEventListener('pagehide', restoreTab);
  };
  window.addEventListener('pagehide', restoreTab);
  import('../auth-session.js').finally(restoreTab)
    .then(() => import('./context-guides-preview.jsx'))
    .then(({ mountPreview }) => mountPreview(agent, skills));
} else {
  install();
  void import('../index.jsx');
}

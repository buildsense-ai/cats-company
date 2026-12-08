// This entry is loaded only by the isolated first-visit Vite server.
import './first-visit.css';
import { WORKSPACE_ONBOARDING_DISMISSED_VALUE, workspaceOnboardingStorageKey } from '../utils/workspace-onboarding';
import { workbenchEditContract } from '../views/personal-workbench-edit';
import { updatedReportAttachment, workbenchResultsFiles, workbenchResultsHistory, workbenchResultsSample } from './personal-workbench-results-preview';
const key = 'cc-demo:first-visit';
const fresh = () => ({
  user: { uid: crypto.getRandomValues(new Uint32Array(1))[0] || 7001, username: '', display_name: '', account_type: 'human', created_at: new Date().toISOString().split('.')[0] + 'Z' },
  claimed: false, groups: [], messages: [], personal: {}, skills: [],
  definition: { selected: 'default' }, revision: 1,
});
const agent = { uid: 501, id: 501, user_id: 501, username: 'xiaoba', display_name: '小巴',
  role: '助手', relation: 'owner', is_owner: true, is_cloud: true, account_type: 'bot', is_bot: true, online: true, status: 'online', tenant_name: 'demo' };
const sharedAgent = { uid: 502, id: 502, user_id: 502, username: 'doc_buddy', display_name: '文档搭档',
  description: '帮你整理会议纪要，把长文档归纳成重点。', relation: 'friend', is_owner: false, owner_id: 6401,
  is_cloud: true, account_type: 'bot', is_bot: true, online: true };
const state = JSON.parse(sessionStorage.getItem(key) || 'null') || fresh();
const save = () => sessionStorage.setItem(key, JSON.stringify(state));
const demoReviewKey = 'cc-demo:app-review';
const demoReviewApps = {
  'demo-report': '教学成果展示',
  'demo-notes': '课堂备课记录',
};
function demoReviewService(path, query, method, body) {
  if (!state.appReviewRole) return undefined;
  if (path === '/api/upload' && method === 'POST' && query.get('type') === 'image'
    && body instanceof File && body.type === 'image/jpeg') {
    const fileKey = `${crypto.randomUUID()}.jpg`;
    return { file_key: fileKey, url: `/uploads/images/${fileKey}`, size: body.size, mime_type: body.type };
  }
  const owner = state.appReviewRole === 'owner';
  const viewerUID = 7002;
  const db = JSON.parse(localStorage.getItem(demoReviewKey) || '{}');
  const match = path.match(/^\/api\/artifacts\/annotation-access\/([^/]+)(?:\/(members|conversation))?$/);
  const modeApp = path === '/api/artifacts/annotation-access' ? query.get('app') : null;
  const id = match?.[1] || modeApp || body?.app || body?.gateway_annotations?.app_id;
  if (!Object.hasOwn(demoReviewApps, id)) return undefined;
  const app = { id, title: demoReviewApps[id] };
  const row = db[id] || { status: 'none', messages: [] };
  const mode = row.mode || 'approval';
  const status = owner ? 'owner' : mode === 'open' ? 'approved' : row.status;
  const approved = status === 'approved' || owner;
  if (match?.[2] === 'members') return owner
    ? { mode, members: row.status === 'none' ? [] : [{ viewer_uid: viewerUID, name: '体验评审员', status: row.status, note: row.note }] }
    : response({ error: 'artifact_annotation_owner_required' }, 403);
  if (match?.[2] === 'conversation') return approved
    ? { messages: row.messages } : response({ error: 'artifact_annotation_approval_required' }, 403);
  if (modeApp && method === 'PUT') {
    if (!owner) return response({ error: 'artifact_annotation_permission_required' }, 403);
    if (!['approval', 'open'].includes(body.mode)) return response({ error: 'artifact_request_invalid' }, 400);
    db[id] = { ...row, mode: body.mode };
    localStorage.setItem(demoReviewKey, JSON.stringify(db));
    return { mode: body.mode };
  }
  if (modeApp && method === 'GET') return { allowed: approved, can_manage: owner, mode, friends: [] };
  if (match && method === 'GET') return { status, app };
  if (match && method === 'POST') {
    if (body.action === 'request' && !owner && status === 'none') {
      row.status = 'pending';
      row.note = body.note;
    } else if (!owner) return response({ error: 'artifact_annotation_owner_required' }, 403);
    else if (body.viewer_uid !== viewerUID) return response({ code: 'artifact_annotation_member_invalid' }, 400);
    else if (body.action === 'grant' || body.action === 'approve' && row.status === 'pending') row.status = 'approved';
    else if (body.action === 'deny' && row.status === 'pending') row.status = 'denied';
    else if (body.action === 'revoke' && row.status === 'approved') row.status = 'revoked';
    else return response({ error: 'artifact_annotation_status_changed' }, 409);
    db[id] = row;
    localStorage.setItem(demoReviewKey, JSON.stringify(db));
    return { status: row.status };
  }
  if (path === '/api/artifacts/launch') {
    const page = new URL('/src/dev/artifact-annotation-preview.html', location.origin);
    page.searchParams.set('title', app.title);
    if (!body.annotation_review) return { launch_url: page.href };
    if (!approved) return response({ code: 'artifact_annotation_approval_required' }, 403);
    const ref = 'aob_' + crypto.randomUUID();
    return { launch_url: page.href, open_binding: {
      contract_version: 'catsco.artifact-open-binding.v1', open_ref: ref, topic_id: 'grp_901', app_id: id,
      agent_uid: 501, app_origin: location.origin, expires_at: new Date(Date.now() + 1800000).toISOString(),
    } };
  }
  if (path === '/api/artifacts/annotations') {
    if (!approved) return response({ code: 'artifact_annotation_approval_required' }, 403);
    const duplicate = row.messages.find(message => message.client_msg_id === body.client_msg_id);
    if (duplicate) return { id: duplicate.id };
    const sent = { id: row.messages.length + 1, from_agent: false, content: body.content, client_msg_id: body.client_msg_id };
    row.messages.push(sent);
    db[id] = row;
    localStorage.setItem(demoReviewKey, JSON.stringify(db));
    window.setTimeout(() => {
      const latest = JSON.parse(localStorage.getItem(demoReviewKey) || '{}');
      if (!latest[id]?.messages.some(message => message.client_msg_id === sent.client_msg_id)) return;
      const history = latest[id].messages;
      history.push({ id: history.length + 1, from_agent: true, content: '收到，这是这次批注的预览附件。',
        content_blocks: [{ type: 'file', payload: { name: '教学成果展示.html', url: '/demo-artifacts/teaching-report.html' } }] });
      localStorage.setItem(demoReviewKey, JSON.stringify(latest));
    }, 1400);
    return { id: sent.id };
  }
  return undefined;
}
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
function answerWorkbenchEdit(text) {
  const marker = '\n\n用户要求：';
  const at = text.indexOf(marker);
  const data = text.slice(0, at).split('\n\n工作台资料：').at(-1);
  const { current, items } = JSON.parse(data);
  const request = text.slice(at + marker.length);
  const changes = {};
  const title = request.match(/(?:名称|标题|名字)(?:改成|改为|换成)[：:\s]*[「“"]?([^」”"。\n，,]+)/u)?.[1]?.trim();
  const bio = request.match(/简介(?:改成|改为|换成)[：:\s]*[「“"]?([^」”"\n]+)/u)?.[1]?.trim();
  if (title) changes.title = title.replace(/[。！？]$/u, '');
  if (bio) changes.bio = bio;
  if (request.includes('列表')) changes.layout = 'list';
  else if (request.includes('卡片版式')) changes.layout = 'grid';
  const sections = { 图片: 'image', 文件: 'file', 应用: 'app', 常用工具: 'shortcuts' };
  for (const [label, id] of Object.entries(sections)) {
    if (request.includes('隐藏' + label)) changes.modules = (changes.modules || current.modules).filter(key => key !== id);
    if (request.includes('显示' + label)) changes.modules = [...new Set([...(changes.modules || current.modules), id])];
  }
  if (request.includes('文件放在图片前面') && current.modules.includes('file')) {
    changes.modules = ['file', ...(changes.modules || current.modules).filter(id => id !== 'file')];
  }
  const targeted = items.find(item => request.includes('的条目 ID：' + item.id));
  if (targeted && /隐藏这(一)?(项|张|个)|把它隐藏/.test(request)) changes.hiddenIds = [...new Set([...current.hiddenIds, targeted.id])];
  if (!Object.keys(changes).length) return '你想改名称、简介、版式，还是调整哪些分类显示？可以具体说一下。';
  return '我把这几项整理成了修改建议，你可以先看一下。\n\n```json\n' +
    JSON.stringify({ contract: workbenchEditContract, changes }) + '\n```';
}
const sockets = new Set();
function appendMessage(topic, sender, text, metadata = {}) {
  const id = state.messages.length + 1, now = new Date().toISOString();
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
  const review = demoReviewService(path, query, method, body);
  if (review !== undefined) return review;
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
    return {success:true};
  }
  const ownedAgents = state.claimed ? [{...agent, avatar_url:state.avatar || '', first_task_started:state.groups.length > 0}] : [];
  const agents = state.claimed && state.personalHomeSample ? [...ownedAgents, sharedAgent] : ownedAgents;
  const directTopic = uid => `p2p_${Math.min(user.uid, uid)}_${Math.max(user.uid, uid)}`;
  if (path === '/api/agents') return {agents};
  if (path === '/api/agents/open') {
    const assistant = agents.find(item => item.uid === Number(body.agent_uid));
    if (!assistant) return response({error:'暂时无法打开助手'}, 404);
    const topic = directTopic(assistant.uid);
    return { topic, agent: { ...assistant, topic_id: topic } };
  }
  if (path === '/api/bots' && method === 'PATCH') { state.avatar = body.avatar_url; save(); return {}; }
  if (path === '/api/bots') return {bots:ownedAgents};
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
    const topic = body.topic_id;
    const group = state.groups.find(g=>'grp_'+g.id===topic);
    const responder = group ? agent : agents.find(item => directTopic(item.uid) === topic);
    if (!responder) return response({error:'请先新建任务'}, 400);
    const prompt = group ? group.prompt : (responder.is_owner && state.definition.selected === 'custom' ? state.definition.customSystemPrompt : '');
    const message = appendMessage(topic,user,body.content,{client_msg_id:body.client_msg_id});
    if (group?.name === '编辑个人工作台' && String(body.content).includes(workbenchEditContract)) {
      appendMessage(topic, responder, answerWorkbenchEdit(body.content));
      save();
      return {message, id:message.id, seq_id:message.id};
    }
    const task = [], prefs = {};
    for (const clause of String(body.content).split(/[，,。；;！!\n]+/u).map(s=>s.trim()).filter(Boolean)) {
      const name = clause.match(/^(?:以后)?(?:请)?叫我([\p{L}\p{N}· _-]{1,24})$/u);
      if (name && !/帮我|我想/.test(name[1])) prefs.name = name[1].trim();
      else if (/^(以后|今后)(都)?(回答|回复)?(简短|简洁)(一点|点)?$/.test(clause)) prefs.style = '尽量简短';
      else if (/^(以后|今后)(都)?(回答|回复)?详细(一点|点)?$/.test(clause)) prefs.style = '详细展开';
      else task.push(clause);
    }
    Object.assign(state.personal,prefs);
    let reply = task.length ? answer(task.join('，'),[prompt,state.personal.style].filter(Boolean).join('\n')) : '好，记住了。';
    if (prefs.name) reply = prefs.name+'，'+reply;
    appendMessage(topic,responder,reply);save();return {message, id:message.id, seq_id:message.id};
  }
  if (state.workbenchResultsSample && path === '/api/messages') {
    return workbenchResultsHistory(state.messages, query) || response({ error: 'message not found in topic' }, 404);
  }
  if (path === '/api/messages') return {messages:state.messages.filter(m=>m.topic_id===query.get('topic_id')).slice().reverse()};
  if (method === 'GET' && path === '/api/conversations/fork') return response({error:'session_fork_not_found'},404);
  if (path === '/api/conversations') return {conversations:state.groups.map(g=>({...g,topic:'grp_'+g.id,topic_id:'grp_'+g.id,group_id:g.id,is_group:true}))};
  if (method === 'POST' && path === '/api/artifacts/personal-workbench/open') {
    if (!state.workbench) {
      state.workbench = {id: crypto.randomUUID().replaceAll('-', ''), revision: 1, definition: body.initial};
      save();
    }
    return {app: state.workbench};
  }
  if (method === 'PUT' && path.startsWith('/api/artifacts/personal-workbench/')) {
    const id = path.split('/').at(-1);
    if (state.workbench?.id !== id) return response({error:'personal_workbench_not_found'}, 404);
    if (body.revision !== state.workbench.revision) {
      return response({error:'personal_workbench_revision_conflict', app:state.workbench}, 409);
    }
    state.workbench = {id, revision:body.revision + 1, definition:body.definition};
    save();
    return {app:state.workbench};
  }
  if (path === '/api/artifacts/apps' && state.appReviewRole === 'owner') return {apps: Object.entries(demoReviewApps).map(([id, title]) => ({
    id, title, agent: '501', creator_uid: user.uid, can_manage: true, can_manage_annotations: true, url: `https://artifact.catsco.cc/${id}/`,
  }))};
  if (path === '/api/artifacts/apps') return {apps: state.personalHomeSample ? [
    {id:'demo-report',title:'教学成果展示',creator_uid:user.uid,url:'/demo-artifacts/teaching-report.html'},
  ] : []};
  if (path === '/api/agents/501/artifacts') return {artifacts:[]};
  if (path === '/api/artifacts/launch') return {launch_url:'/demo-artifacts/teaching-report.html'};
  if (state.workbenchResultsSample && path === '/api/files/version-bindings' && method === 'GET') {
    if (query.get('topic_id') === 'grp_1' && query.get('source_message_id') === '2' && query.get('source_attachment_index') === '0') {
      return { latest: updatedReportAttachment };
    }
    return response({ error: 'file version binding not found' }, 404);
  }
  const filesTopic = state.workbenchResultsSample && path.match(/^\/api\/topics\/(grp_[\d]+)\/files$/);
  if (filesTopic) return { files: workbenchResultsFiles(state.messages, filesTopic[1]) };
  if (path.startsWith('/api/topics/') && path.endsWith('/files')) return {files: state.personalHomeSample && path === '/api/topics/grp_1/files' ? [
    {id:'docs-1',type:'file',name:'上课总结.md',message_id:2,created_at:state.messages.find(message => message.id === 2)?.created_at,url:'/demo-artifacts/teaching-summary.md'},
    {id:'image-1',type:'image',name:'课堂活动截图.png',message_id:3,created_at:state.messages.find(message => message.id === 3)?.created_at,url:'/demo-artifacts/catsco-tutorial-sample.png'},
  ] : []};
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
    const body = options.body instanceof File ? options.body
      : typeof options.body === 'string' ? JSON.parse(options.body || '{}') : {};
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
const reviewDemo = location.pathname.match(/^\/app-review-demo\/(owner|viewer)$/);
if (reviewDemo) {
  const preview = fresh();
  preview.appReviewRole = reviewDemo[1];
  const owner = preview.appReviewRole === 'owner';
  preview.user.uid = owner ? 7001 : 7002;
  preview.user.display_name = owner ? '应用所有者' : '体验评审员';
  preview.claimed = owner;
  preview.registered = true;
  localStorage.setItem(workspaceOnboardingStorageKey(preview.user.uid), WORKSPACE_ONBOARDING_DISMISSED_VALUE);
  sessionStorage.setItem(key, JSON.stringify(preview));
  sessionStorage.setItem('oc_user', JSON.stringify(preview.user));
  sessionStorage.setItem('oc_token', 'preview.' + btoa(JSON.stringify({ userId: preview.user.uid, exp: Math.floor(Date.now()/1000) + 86400 })) + '.local');
  location.replace('/?app_review=demo-report');
} else if (location.pathname === '/personal-home-results-preview') {
  if (!state.workbenchResultsSample) {
    const preview = fresh();
    preview.user.display_name = '小林';
    preview.claimed = true;
    preview.registered = true;
    preview.personalHomeSample = true;
    preview.workbenchResultsSample = true;
    Object.assign(preview, workbenchResultsSample(preview.user, agent));
    localStorage.setItem(workspaceOnboardingStorageKey(preview.user.uid), WORKSPACE_ONBOARDING_DISMISSED_VALUE);
    sessionStorage.setItem(key, JSON.stringify(preview));
    sessionStorage.setItem('oc_user', JSON.stringify(preview.user));
    sessionStorage.setItem('oc_token', 'preview.' + btoa(JSON.stringify({ userId: preview.user.uid, exp: Math.floor(Date.now()/1000) + 86400 })) + '.local');
    sessionStorage.setItem(`cc_personal_home_v1:${preview.user.uid}:search`, '课堂活动');
  }
  location.replace('/?personal_home_preview=1&sample=results');
} else if (location.pathname === '/personal-home-preview' && state.personalHomeSample) {
  location.replace('/?personal_home_preview=1');
} else if (location.pathname === '/personal-home-preview') {
  const preview = fresh();
  preview.user.display_name = '小林';
  preview.claimed = true;
  preview.registered = true;
  preview.personalHomeSample = true;
  preview.groups = [{ id: 1, name: '课堂活动整理', owner_id: preview.user.uid, has_bot: true }];
  preview.messages = ['帮我整理一下今天的课堂活动。', '这是今天的上课总结。', '这张图是课堂活动记录。'].map((content, index) => ({
    id: index + 1, seq_id: index + 1, topic_id: 'grp_1', content, type: 'text', created_at: new Date().toISOString(),
    from_uid: index === 0 ? preview.user.uid : agent.uid,
    from_name: index === 0 ? preview.user.display_name : agent.display_name,
    role: index === 0 ? 'user' : 'assistant',
  }));
  localStorage.setItem(workspaceOnboardingStorageKey(preview.user.uid), WORKSPACE_ONBOARDING_DISMISSED_VALUE);
  sessionStorage.setItem(key, JSON.stringify(preview));
  sessionStorage.setItem('oc_user', JSON.stringify(preview.user));
  sessionStorage.setItem('oc_token', 'preview.' + btoa(JSON.stringify({userId:preview.user.uid,exp:Math.floor(Date.now()/1000)+86400})) + '.local');
  location.replace('/?personal_home_preview=1');
} else if (location.pathname === '/first-visit') {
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

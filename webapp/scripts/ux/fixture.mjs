// Runs before the production entry point in each fresh top-level document.
export function installFixture({site, tasks, delay, theme}) {
  if (window !== top || location.origin !== site) return;
  const user = {
    uid:7010, username:'demo', display_name:'夏小雨', account_type:'human', created_at:'2026-08-22T11:45:00Z',
  };
  const agent = {
    uid:501, id:501, user_id:501, username:'xiaoba', display_name:'小巴', relation:'owner',
    is_owner:true, is_cloud:true, account_type:'bot', is_bot:true, online:true, status:'online',
    tenant_name:'demo', first_task_started:true,
  };
  const agents = [agent, {
    ...agent, uid:502, id:502, user_id:502, username:'doc_buddy', display_name:'文档搭档',
    relation:'friend', is_owner:false, owner_id:6401,
  }];
  localStorage.setItem('catsco_theme', theme);
  localStorage.setItem('cc_workspace_onboarding_v1:7010', 'dismissed');
  sessionStorage.setItem('oc_user', JSON.stringify(user));
  const payload = {userId:user.uid, exp:Math.floor(Date.now() / 1000) + 86400};
  sessionStorage.setItem('oc_token', 'preview.' + btoa(JSON.stringify(payload)) + '.local');

  const names = ['课堂活动整理', '十二月项目复盘', '下季度提案', '设计部门的周会纪要及下一阶段项目合作方向列表（修订版）', '整理产品会议纪要', '周五晚餐'];
  const firstReply = [
    '整理好了课堂记录。', '', '|分组|人数|下一步|', '|---|---:|---|',
    '|一组|7|周五交材料，周末发给其他同学确认。|', '|二组|5|整理发言要点，放到班级共享目录。|', '', '如有更新请告诉我。',
  ].join('\n');
  const secondReply = '本月的复盘分为三个部分。\n\n1. 本月完成的目标\n2. 遇到的困难与调整\n3. 下月重点事项';
  const proposal = [
    '|项目名称|牵头部门和联系人|计划开始日期|预计交付日期|预算上限（元）|本季度实际使用金额（元）|完成比例|下个阶段需要协作的具体事项|',
    '|---|---|---|---|---:|---:|---:|---|',
    ...Array.from({length:12}, (_, i) => '|活动 ' + (i + 1) + '|项目组|2026-09-01|2026-12-31|15000|9600|64%|安排下季度的合作会议及确认时间|'),
  ].join('\n');
  const now = Date.now();
  const groups = Array.from({length:tasks}, (_, i) => {
    const id = i + 1;
    const stamp = new Date(now - id * 600000).toISOString();
    return {
      id, name:names[i] || '项目记录 · ' + String(id).padStart(2, '0'), owner_id:user.uid, agent_ids:[agent.uid],
      has_bot:true, is_agent_task:true, kind:'agent_task', created_at:stamp, updated_at:stamp,
      ...(id > 6 && id < 10 ? {project_id:1} : {}),
    };
  });
  const conversations = groups.map(group => {
    const topic = 'grp_' + group.id;
    return {...group, id:topic, topic, topic_id:topic, group_id:group.id, is_group:true};
  });
  const messages = groups.flatMap(({id, name}) => Array.from({length:id === 3 ? 54 : 2}, (_, index) => {
    const seq = index + 1;
    const author = seq % 2 ? user : agent;
    let content = '帮我处理一下' + name + '。';
    if (theme === 'tide' && id === 1) content += '放到内容共创的备课材料里。';
    if (author === agent) {
      content = id === 1 ? firstReply : id === 2 ? secondReply : name + '，已整理第 ' + seq / 2 + ' 条。';
      if (seq === 54) content += '\n\n' + proposal;
    }
    return {
      id:id * 100 + seq, seq_id:seq, topic_id:'grp_' + id, content, type:'text',
      created_at:new Date(now - id * 600000 + seq * 500).toISOString(),
      from_uid:author.uid, from_name:author.display_name, role:author === user ? 'user' : 'assistant',
    };
  }));
  const projects = ['内容共创', '品牌设计', '日常安排', '秋季复盘'].map((name, i) => ({id:i + 1, name}));
  const codes = Array.from({length:5}, (_, i) => ({code:'DEMO-' + (110 + i), redeemed:i % 3 === 0, reward_credits:i === 0 ? 100 : 0}));
  const report = '/demo-artifacts/teaching-report.html';
  const model = {kind:'catalog', model_id:'demo'};
  let workbench;
  const likedWorks = new Set();
  function workStats(seq) {
    const liked = likedWorks.has(seq);
    return {liked, likes:liked ? 1 : 0};
  }

  const nativeFetch = window.fetch.bind(window);
  window.auditCalls = [];
  window.latency = {};
  window.problems = {};
  window.fetch = async (input, options = {}) => {
    const url = new URL(input.url || input, location.href);
    const {pathname:p, searchParams:q} = url;
    if (url.origin !== site || !(p.startsWith('/api/') || p.startsWith('/local-xiaoba/api/') || p.startsWith('/qingjian-review/api/'))) return nativeFetch(input, options);
    const row = {p:p + url.search, method:options.method || input.method || 'GET', start:Math.round(performance.now())};
    window.auditCalls.push(row);
    if (window.firstRosterGate && (p === '/api/agents' || p === '/api/groups/info')) {
      await window.firstRosterGate;
    }
    const ms = window.latency[p] ?? delay;
    if (ms) await new Promise(resolve => setTimeout(resolve, ms));
    row.end = Math.round(performance.now());
    if ((options.signal || input.signal)?.aborted) {
      row.abort = true;
      throw new DOMException('cancel', 'AbortError');
    }
    if (window.problems[p]) return Response.json({error:'服务暂时不可用'}, {status:window.problems[p]});
    switch (p) {
      case '/api/me': return Response.json(user);
      case '/api/push/config':
      case '/api/memories/availability': return Response.json({enabled:false});
      case '/api/admin/relay/access':
      case '/api/service-agents/catalog/access': return Response.json({allowed:false});
      case '/api/relay/usage': return Response.json({summary:null});
      case '/api/relay/config': return Response.json({});
      case '/api/devices': return Response.json({devices:[]});
      case '/api/agents/quota': return Response.json({configured:false, shared:true});
      case '/api/tutorial-tasks': return Response.json({tasks:[], limit:6});
      case '/api/cloud-workers': return Response.json({workers:[]});
      case '/api/beta-ops/page-events': return Response.json({ok:true});
      case '/api/friends/pending': return Response.json({requests:[]});
      case '/api/friends': return Response.json({friends:agents});
      case '/api/agents': return Response.json({agents});
      case '/api/bots': return Response.json({bots:[agent]});
      case '/api/bots/model-config':
        return Response.json({uid:Number(q.get('uid')), runtime_supported:true, management_enabled:true,
          configured:true, status:'applied', desired:model, applied:model,
          models:[{id:'demo', label:'体验模型', reasoning_efforts:['medium','high']}]});
      case '/api/conversations/model':
        // UX fixtures model the legacy plan path: the product falls back to
        // the bot-level model-config endpoint above without sending errors.
        return Response.json({uid:Number(q.get('uid')), topic_id:q.get('topic_id') || '',
          runtime_supported:true, management_enabled:true, configured:true, status:'applied',
          source:'bot', conversation_override:false, conversation_revision:0,
          session_model_switching_enabled:false, runtime_version:'1.8.5',
          runtime_conversation_model_supported:true, runtime_conversation_model_min_version:'1.8.5',
          desired:model, applied:model,
          models:[{id:'demo', label:'体验模型', reasoning_efforts:['medium','high']}]});
      case '/api/groups': return Response.json({groups});
      case '/api/groups/create': {
        if (!window.firstTurnGate) return nativeFetch(input, options);
        const id = groups.length + 1;
        const topic = 'grp_' + id;
        const group = {...groups[0], id, name:JSON.parse(options.body).name, created_at:new Date().toISOString()};
        groups.unshift(group);
        conversations.unshift({...group, id:topic, topic, topic_id:topic, group_id:id, is_group:true});
        return Response.json({group, topic_id:topic, group_id:id});
      }
      case '/api/messages/send': {
        if (!window.firstTurnGate) return nativeFetch(input, options);
        await window.firstTurnGate;
        const sent = {...JSON.parse(options.body), id:groups[0].id * 100 + 1, seq_id:1,
          from_uid:user.uid, from_name:user.display_name, role:'user', created_at:new Date().toISOString()};
        messages.push(sent);
        return Response.json(sent);
      }
      case '/api/groups/info':
        return Response.json({group:groups.find(g => g.id === Number(q.get('id'))), members:[{...user, user_id:user.uid}, agent]});
      case '/api/conversations': return Response.json({conversations});
      // The product expects a 404 for a conversation without a fork.
      case '/api/conversations/fork': return Response.json({error:'session_fork_not_found'}, {status:404});
      case '/api/projects/topic': {
        if (theme !== 'tide') return nativeFetch(input, options);
        const data = JSON.parse(options.body);
        const task = conversations.find(c=>c.topic_id === data.topic_id);
        if (!task || !projects.some(p=>p.id === data.project_id)) return Response.json({}, {status:400});
        task.project_id = data.project_id;
        groups.find(g=>g.id === task.group_id).project_id = data.project_id;
        return Response.json({ok:true});
      }
      case '/api/projects': return Response.json({projects});
      case '/api/messages': {
        const limit = Number(q.get('limit')) || 50;
        const before = Number(q.get('before_id'));
        const rows = messages.filter(m => m.topic_id === q.get('topic_id') && (!before || m.id < before));
        return Response.json({messages:rows.slice(-limit), has_more:rows.length > limit, has_newer:false});
      }
      case '/api/messages/search':
        return Response.json({results:messages.filter(m => m.content.includes(q.get('q'))).map(m => ({
          message_id:m.id, topic_id:m.topic_id, topic_name:conversations.find(c => c.id === m.topic_id)?.name,
          content_type:'message', snippet:m.content, created_at:m.created_at,
        }))});
      case '/api/user-referrals': return Response.json({can_invite:true, codes, limit:20});
      case '/api/artifacts/personal-workbench/open':
        workbench ??= {id:crypto.randomUUID().replaceAll('-', ''), revision:1, definition:JSON.parse(options.body).initial};
        return Response.json({app:workbench});
      case '/api/v1/artifact-v2/apps':
        return Response.json({ apps:[], app_domain:'app.catsco.fun' });
      case '/qingjian-review/api/vault-covers': return Response.json({uid:user.uid,covers:{}});
      case '/qingjian-review/api/like':
      case '/qingjian-review/api/admirers': {
        const {seq, enabled} = JSON.parse(options.body);
        if (p.endsWith('/like')) {
          if (enabled) likedWorks.add(seq);
          else likedWorks.delete(seq);
        }
        const stats = workStats(seq);
        return Response.json({...stats, names:stats.liked ? [user.display_name] : [], next:null});
      }
      case '/qingjian-review/api/open': {
        const {seq, reference} = JSON.parse(options.body);
        return Response.json({url:site + '/demo-artifacts/lesson.html',
          ...(seq === 1 && reference ? {repository:site + '/git/lesson.git', revision:'abc1234'} : {})});
      }
      case '/qingjian-review/api/gallery':
        return Response.json({ uid:options.headers?.Authorization ? String(user.uid) : '', admin:false, items:[
          {seq:1, ...workStats(1), id:'app:lesson', slug:'lesson', title:'课堂日历', category:'学习',
            author:user.display_name, version:1, brief:'课程安排', instructions:'选择一天查看课程'},
          {seq:2, ...workStats(2), id:'app:note', slug:'note', title:'随手记', category:'生活',
            author:user.display_name, version:1, brief:'记下灵感', instructions:'新建笔记'},
        ] });
      case '/api/artifacts/apps':
        // Fill the first row under the filter with gateway cards. Launches stay local.
        if (q.has('agent')) return Response.json({apps:['教学成果展示','课程日历','教研笔记'].map((title, i) => ({
          id:'demo-' + i, title, agent:agent.uid, can_manage:i === 0, url:'https://artifact.catsco.cc/demo-' + i + '/',
        }))});
        return Response.json({apps:[{id:'demo-report', title:'教学成果展示', creator_uid:user.uid, url:report}]});
      case '/api/agents/501/artifacts':
      case '/api/agents/502/artifacts': return Response.json({artifacts:[]});
      case '/api/artifacts/launch': return Response.json({launch_url:report});
      case '/api/bots/definition/skills':
      case '/api/agents/skills': return Response.json({botId:'501', revision:1, skills:[]});
      case '/api/bots/body-status': return Response.json({bot_uid:501, state:'unbound', active:false, bound:false});
      case '/api/skillhub/marketplace/capabilities': return Response.json({enabled:false});
      case '/api/skillhub/publisher-profile/sync': return Response.json({synced:true});
      case '/api/skillhub/publications/capabilities': return Response.json({workspaceDurableCreateEnabled:false});
      case '/local-xiaoba/api/store':
      case '/api/skillhub/skills': return Response.json({skills:[], items:[], total:0});
    }
    if (p === '/api/workbench/files' || /^\/api\/topics\/grp_\d+\/files$/.test(p)) {
      const file = {topic_id:'grp_1', message_id:102, created_at:messages[1]?.created_at};
      const files = [
        {...file, id:'docs-1', type:'file', name:'上课总结.md', url:'/demo-artifacts/teaching-summary.md'},
        {...file, id:'image-1', type:'image', name:'课堂活动截图.png', url:'/demo-artifacts/catsco-tutorial-sample.png'},
      ];
      if (window.workbenchTestFile) files.push(window.workbenchTestFile);
      const selected = p === '/api/workbench/files' ? files : files.filter(item => p === '/api/topics/' + item.topic_id + '/files');
      return Response.json({files:selected, has_more:false});
    }
    // Unexpected API and asset requests hit the isolated static server, exposing real 404s.
    return nativeFetch(input, options);
  };
}

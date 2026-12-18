import { describe, it, expect } from 'vitest';
import { briefTitle, suggestProject, modelTitle, summarizeTask, modelProjects } from './tide-tasks';

describe('晴间任务', () => {
  it('提取请求中的动作和目标', () => {
    expect(briefTitle('你好，请帮我设计一个新的主题，可以吗？')).toBe('设计新的主题');
    expect(briefTitle('')).toBe('');
    expect(briefTitle('帮我整理一下旅行清单，分成三类')).toBe('整理旅行清单');
  });
  it('用正文匹配，跳过含糊归属', () => {
    const projects = [{id:1,name:'旅行'}, {id:2,name:'财务'}];
    const match = content => suggestProject({name:'请继续'}, projects, [{content}], new Map());
    expect(match('旅行攻略')).toBe(projects[0]);
    expect(match('旅行和财务')).toBeNull();
    expect(match('收到')).toBeNull();
    expect(suggestProject({name:'继续'}, projects, [{content:'核对上月的酒店机票行程'}], new Map([[1,['酒店机票行程']]]))).toBe(projects[0]);
  });
});

it('模型摘要优先，失败时不阻塞发送', async () => {
  const agent = {uid:42};
  const api = {previewBotPrompt: async (uid,prompt,data) => {
    expect(uid).toBe(42);
    expect(JSON.parse(data).text).toBe('设计一个新的天气主题');
    return {answer:'{"title":"晴间视觉设计"}'};
  }};
  expect(await modelTitle(api,agent,'设计一个新的天气主题')).toBe('晴间视觉设计');
  await expect(modelTitle({},agent,'设计一个新的天气主题')).rejects.toThrow();
});

it('从正文直接分配项目，拒绝未知索引，允许不分类', async () => {
  const rows = [{chat:{name:'继续'},messages:[{content:'给雪景增加细节'}]}, {chat:{name:'稍后'},messages:[]}];
  const projects = [{id:4,name:'界面设计'}];
  const run = answer => modelProjects({previewBotPrompt: async (uid,prompt,data) => {
    expect(data).toContain('雪景');
    return {answer};
  }},{uid:7},projects,new Map(),rows,()=>true);
  expect(await run('{"matches":[0,null]}')).toEqual([{chat:rows[0].chat,project:projects[0]}]);
  await expect(run('{"matches":[42,null]}')).rejects.toThrow();
});

it('用对话正文生成标题，保留头像并尊重手动改名', async () => {
  const topic = {topicId:'grp_10',groupId:10,name:'你好'};
  let name = topic.name;
  const writes = [];
  const api = {
    getMessages: async () => ({messages:[{content:'编制海岛旅行预算'}]}),
    previewBotPrompt: async (_,prompt,data) => {
      expect(JSON.parse(data).text).toContain('海岛旅行预算');
      return {answer:'标题：海岛旅行预算表'};
    },
    getGroupInfo: async () => ({group:{name,avatar_url:'portrait'}}),
    updateGroup: async (...args) => writes.push(args)
  };
  const run = () => summarizeTask(api,topic,{uid:42},'你好',()=>true);
  expect(await run()).toBe('海岛旅行预算表');
  name = '手动修改';
  await run();
  expect(writes).toEqual([[10,'海岛旅行预算表','portrait']]);
});

it('matches text blocks and excludes tool output from project suggestions', () => {
  const projects = [{id:1,name:'旅行'}, {id:2,name:'财务'}];
  expect(suggestProject({name:'继续'},projects,[
    {type:'tool_result',content:'财务'},
    {content_blocks:[{type:'text',text:'安排行程和旅行预算'}]}
  ],new Map())).toBe(projects[0]);
});

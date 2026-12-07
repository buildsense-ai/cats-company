const assetRoot = '/demo-artifacts/workbench-results/';
const pptxMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const reportName = '课堂活动汇报.pptx';

export const reportVersions = [
  { file: 'report-draft.pptx', title: '课堂活动汇报 · 初稿', body: '本周完成三项课堂活动。参与人数和下周安排待确认。' },
  { file: 'report-updated.pptx', title: '课堂活动汇报 · 已保存新版', body: '三项课堂活动，32 人参与。下周三继续小组展示，讲义已整理。' },
];

function reportAttachment(version) {
  return { name: reportName, url: assetRoot + version.file, file_key: version.file, mime_type: pptxMime };
}

export const updatedReportAttachment = reportAttachment(reportVersions[1]);

export const workbenchSupportingFiles = [
  ['feedback', '学生反馈摘要', '大部分学生希望延长课堂展示时间。'],
  ['next-week', '下周安排', '下周三预留 20 分钟做小组展示。'],
  ['materials', '材料清单', '每组一套讲义、两张活动记录表。'],
  ['checklist', '课前检查', '课前检查投影、计时器和资料份数。'],
  ['scores', '评分说明', '按表达、合作和反思三个方面记录。'],
  ['parents', '家长通知', '周三展示可携带一份作品或照片。'],
  ['student-notes', '学生观察记录', '第二组主动记录了每轮反馈。'],
  ['schedule', '流程与时间表', '导入 5 分钟，实践 20 分钟，分享 10 分钟。'],
  ['groups', '小组安排', '32 人分成 8 组，每组 4 人。'],
  ['supplies', '教具借用登记', '活动结束后统一归还教具。'],
  ['photos', '照片筛选清单', '保留活动过程和作品照片各两张。'],
  ['goals', '活动目标', '练习清晰表达，完成一次合作展示。'],
];

const followUps = [
  ['参与人数确认了吗？', '已经核对，参加活动的一共是 32 人。'],
  ['三项活动的顺序怎么放？', '先放热身，再放小组实践，最后是分享。'],
  ['加一行小组数量。', '记录为 8 组，每组 4 人。'],
  ['反馈只留一句重点。', '学生希望下一次有更多展示时间。'],
  ['帮我核对照片。', '保留过程照片与作品照片各两张。'],
  ['下周继续用同样的材料吗？', '讲义可以沿用，活动记录表需要补印。'],
  ['时间表要改。', '下周三留出 20 分钟做小组展示。'],
  ['有没有要提醒家长的？', '可以提醒学生带一份作品或照片。'],
  ['评分标准用今天这版。', '按表达、合作、反思三个方面记录。'],
  ['教具要单独登记。', '借用清单已经整理，活动后统一归还。'],
  ['把这些文档单独放在资料里。', '支持材料已整理到「课堂活动资料」。'],
  ['正文里保留人数和下周安排。', '已按这个顺序整理新版。'],
  ['再检查一遍重复的字。', '已核对，新版只保留必要文字。'],
  ['保存新版，我下午会用。', '新版已保存，内容已补齐。下午可以直接打开汇报使用。'],
];

export function workbenchResultsSample(user, agent) {
  const reportTime = Date.now() - 7 * 86400000;
  const materialsTime = reportTime + 2 * 86400000;
  const groups = ['课堂活动整理', '课堂活动资料'].map((name, index) => ({
    id: index + 1, name, owner_id: user.uid, has_bot: true, agent_ids: [agent.uid],
  }));
  const messages = [];
  const add = (topic, sender, content, time, attachments = []) => {
    const id = messages.length + 1;
    messages.push({
      id, seq_id: id, topic_id: topic, content, type: 'text', created_at: new Date(time).toISOString(),
      from_uid: sender.uid, from_name: sender.display_name, role: sender.is_bot ? 'assistant' : 'user',
      ...(attachments.length ? { content_blocks: [
        { type: 'text', text: content }, ...attachments.map(payload => ({ type: 'file', payload })),
      ] } : {}),
    });
  };
  add('grp_1', user, '帮我做一份课堂活动汇报。', reportTime);
  add('grp_1', agent, '这是第一次发给你的课堂活动汇报。', reportTime + 60000, [reportAttachment(reportVersions[0])]);
  for (const [index, [question, answer]] of followUps.entries()) {
    const time = reportTime + (index + 1) * 600000;
    add('grp_1', user, question, time);
    add('grp_1', agent, answer, time + 60000);
  }
  add('grp_2', agent, '课堂活动的支持资料已经放在这里。', materialsTime, workbenchSupportingFiles.map(([file, title]) => ({
    name: `课堂活动 · ${title}.md`, url: `${assetRoot}${file}.md`, file_key: `${file}.md`, mime_type: 'text/markdown',
  })));
  return { groups, messages };
}

export function workbenchResultsFiles(messages, topic) {
  return messages.filter(message => message.topic_id === topic).flatMap(message => (
    (message.content_blocks || []).filter(block => block.type === 'file').map(({ payload }, index) => ({
      ...payload, id: `${message.id}:${index}`, type: 'file', message_id: message.id,
      block_index: index, created_at: message.created_at,
    }))
  ));
}

export function workbenchResultsHistory(messages, query) {
  const topic = query.get('topic_id');
  const history = messages.filter(message => message.topic_id === topic);
  const limit = Math.max(1, Number(query.get('limit')) || 50);
  const aroundId = Number(query.get('around_id'));
  if (aroundId) {
    const target = history.findIndex(message => message.id === aroundId);
    if (target < 0) return null;
    const before = Math.ceil(limit / 2);
    const start = Math.max(0, target + 1 - before);
    const end = Math.min(history.length, target + 1 + limit - before);
    return { messages: history.slice(start, end), has_more: start > 0, has_newer: end < history.length };
  }
  const beforeId = Number(query.get('before_id'));
  const filtered = beforeId ? history.filter(message => message.id < beforeId) : history;
  return { messages: filtered.slice(-limit), has_more: filtered.length > limit };
}

export const workbenchPreviewAssetRoot = assetRoot;
export const workbenchReportMime = pptxMime;

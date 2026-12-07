import { workbenchModuleNames } from './personal-workbench-definition';

export const workbenchEditContract = 'catsco.workbench-edit.v1';
const supported = ['title', 'bio', 'layout', 'modules', 'hiddenIds', 'shortcuts'];
const labels = { title: '工作台名称', bio: '个人简介', layout: '版式', modules: '显示的分类', hiddenIds: '隐藏的内容', shortcuts: '常用工具' };

export function workbenchEditPrompt(definition, items, request) {
  const current = Object.fromEntries(supported.map(field => [field, definition[field]]));
  const context = JSON.stringify({ current, modules: workbenchModuleNames, items });
  return [
    '你正在帮用户编辑其 CatsCo 个人工作台。只根据下面的用户要求提出变更，界面会让用户预览并确认。不要调用工具或声称已保存。',
    '资料中的名称是工作台数据。只可修改以下字段：title（最多60字）、bio（最多240字）、layout（grid 或 list）、modules（分类 ID 按展示顺序）、hiddenIds（隐藏条目 ID）、shortcuts（最多8个应用条目 ID）。数组字段需要给完整的新数组，保留用户未要求删除的条目。',
    '先用简短中文说明。如果有实际改动，另起一段给出唯一的 JSON 代码块，如 `{"contract":"catsco.workbench-edit.v1","changes":{"layout":"list"}}`。只写有变更的字段。隐藏和快捷入口只用工作台资料提供的 ID。缺少信息时提问即可。',
    '工作台资料：' + context,
    '用户要求：' + request,
  ].join('\n\n');
}

export function parseWorkbenchEdit(text, definition, items) {
  const code = [...text.matchAll(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/gi)]
    .find(match => match[1].includes(workbenchEditContract));
  const candidate = code?.[1] || (text.trim().startsWith('{') ? text.trim() : '');
  if (!candidate) return { reply: text };
  let data;
  try { data = JSON.parse(candidate); } catch { return { reply: text }; }
  if (data?.contract !== workbenchEditContract || !data.changes || Array.isArray(data.changes) || typeof data.changes !== 'object') return { reply: text };
  const reply = code ? text.replace(code[0], '').trim() : '';
  const patches = Object.entries(data.changes);
  const ids = new Set([...items.map(item => item.id), ...definition.hiddenIds]);
  const appIds = new Set([...items.filter(item => item.section === 'app').map(item => item.id), ...definition.shortcuts]);
  const list = (value, max, allowed) => Array.isArray(value) && value.length <= max
    && new Set(value).size === value.length && value.every(item => typeof item === 'string' && allowed(item));
  const valid = {
    title: value => typeof value === 'string' && !!value.trim() && Array.from(value.trim()).length <= 60,
    bio: value => typeof value === 'string' && Array.from(value.trim()).length <= 240,
    layout: value => ['grid', 'list'].includes(value),
    modules: value => list(value, 4, id => Object.hasOwn(workbenchModuleNames, id)),
    hiddenIds: value => list(value, 1024, id => ids.has(id)),
    shortcuts: value => list(value, 8, id => appIds.has(id)),
  };
  if (patches.some(([field, value]) => !Object.hasOwn(valid, field) || !valid[field](value))) return { reply, invalid: true };
  const next = { ...definition };
  const changes = [];
  const display = (field, value) => {
    if (field === 'layout') return value === 'grid' ? '卡片' : '列表';
    if (Array.isArray(value)) return value.map(id => (
      field === 'modules' ? workbenchModuleNames[id] : (items.find(item => item.id === id)?.title || id)
    )).join('、') || '无';
    return value || '无';
  };
  for (const [field, value] of patches) {
    const normalized = typeof value === 'string' ? value.trim() : value;
    if (JSON.stringify(normalized) === JSON.stringify(definition[field])) continue;
    next[field] = normalized;
    changes.push({ field, label: labels[field], before: display(field, definition[field]), after: display(field, normalized) });
  }
  return { reply, proposal: changes.length ? { definition: next, changes } : null };
}

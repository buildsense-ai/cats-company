import { previewStorage } from './tide-storage';
// Development fixtures only. No requests, real identities or deployment credentials.
const key = 'catsco.tide.lab.v1';
export const roles = {
  author: '创作者',
  reviewer: '审核员',
  visitor: '访客',
  admin: '管理员',
};

export const works = [
  { id: 'dawn', title: '潮汐信笺', description: '为此刻的心情调一片海，把一句话写进日出。', author: '林由', category: '生活' },
  { id: 'garden', title: '一朵花的练习', description: '改变花瓣的数量与层次，画一朵几何花。', author: '折枝', category: '设计' },
  { id: 'orbit', title: '行星钟', description: '用行星的公转，感受分与秒。', author: '阿松', category: '工具' },
];
export const source = { id: 'mine', title: '暮色来信', description: '写一句给未来的自己，调出今天的晚霞。', author: '我', category: '生活', version: '1.0' };

export function readLab() {
  const raw = previewStorage.getItem(key);
  return raw ? JSON.parse(raw) : { revision: 0, status: 'draft', form: { ...source }, log: [] };
}

const author = ['author'];
const staff = ['reviewer', 'admin'];
const rules = {
  save: [author, ['draft', 'returned', 'offline'], 'draft', '保存草稿'],
  submit: [author, ['draft', 'returned', 'offline'], 'pending', '提交审核'],
  withdraw: [author, ['pending'], 'draft', '撤回投稿'],
  revise: [staff, ['pending', 'published'], null, '保存展示信息'],
  return: [staff, ['pending'], 'returned', '退回修改'],
  approve: [staff, ['pending'], 'published', '模拟上架'],
  remove: [['admin'], ['published'], 'offline', '下架'],
};

export const copyFields = {title:'名称',description:'介绍',category:'分类',tags:'标签',instructions:'使用说明'};
export function copyOf(form) {
  return Object.fromEntries(Object.keys(copyFields).map(k=>[k,form[k] || '']));
}

export function transition(record, role, action, form, note = '') {
  const rule = rules[action];
  if (!rule || !rule[0].includes(role) || !rule[1].includes(record.status)) throw Error('当前身份或状态不允许此操作');
  if (action === 'return' && !note.trim()) throw Error('请填写退回原因，方便作者修改。');
  const editing = ['save', 'submit', 'revise', 'approve'].includes(action);
  const next = editing ? {
    ...record.form,
    title: form.title.trim(), description: form.description.trim(), category: form.category,
    cover: form.cover, tags: form.tags?.trim(), instructions: form.instructions?.trim(),
    consent: role === 'author' ? !!form.consent : record.form.consent,
  } : record.form;
  if (['submit', 'approve', 'revise'].includes(action)) {
    if (!next.cover) throw Error('请先上传一张封面。');
    if (!next.title || !next.description || !next.category || !next.tags || !next.instructions) throw Error('请补全名称、介绍、分类、标签和使用说明。');
    if (!next.consent) throw Error('请先确认投稿授权。');
  }
  const at = Date.now();
  const versions = record.versions || [];
  const changed = Object.keys(copyFields).some(key => (record.form[key]||'') !== (next[key]||''));
  const previous = {revision:record.revision, at:record.log[0]?.at, fields:copyOf(record.form)};
  return {
    versions:changed ? [previous,...versions].slice(0,10) : versions,
    revision: record.revision + 1,
    status: rule[2] || record.status, form: next,
    log: [{ role, action: rule[3], note: note.trim(), at }, ...record.log],
  };
}

export function commitLab(revision, ...args) {
  const current = readLab();
  if (current.revision !== revision) throw Error('其他页面已更新投稿，请刷新后重试。');
  const result = transition(current, ...args);
  try { previewStorage.setItem(key, JSON.stringify(result)); }
  catch { throw Error('浏览器存储空间不足，未保存。请清理空间后重试。'); }
  return result;
}

export async function makeCover(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw Error('请选择 8 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.87);
  } finally { bitmap.close(); }
}

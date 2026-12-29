import { useState } from 'react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';

function projectName(item) {
  return String(item.section === 'app' ? item.title : item.topic?.name || item.source || item.title)
    .replace(/\.[a-z0-9]{1,6}$/i, '').replace(/[\s_-]*(?:v\d+(?:\.\d+)*|第\d+版|副本|修订版)$/i, '').trim();
}

function folderName(items, folders) {
  const names = items.map(projectName);
  const project = items[0]?.topic;
  const commonProject = project?.projectId && project.projectName &&
    items.every(item => item.topic?.projectId === project.projectId);
  const base = commonProject ? project.projectName :
    names[0] && names.every(name => name === names[0]) ? names[0] :
    items[0]?.collection && items.every(item => item.collection === items[0].collection) ? items[0].collection :
    items.every(item => item.section === 'app') ? '造物合集' :
    items.every(item => item.section === 'image') ? '图片合集' :
    items.every(item => item.section === 'file') ? '文件合集' : '项目合集';
  const stem = Array.from(base).slice(0, 32).join('');
  let name = stem;
  for (let n = 2; folders.some(f => f.name === name); n++) name = stem + ' ' + n;
  return name;
}

// Keep existing folders intact. Group related outputs from a task or
// matching versions of a creation before collecting the remaining media.
export function suggestedFolders(items, folders) {
  const assigned = new Set(folders.flatMap(folder => folder.ids));
  const unfiled = items.filter(item => !assigned.has(item.id));
  const projects = new Map();
  for (const item of unfiled) {
    const topic = item.topic?.topicId;
    const key = item.topic?.projectId ? 'project:' + item.topic.projectId :
      topic ? 'topic:' + topic : 'title:' + projectName(item);
    if (!projects.has(key)) projects.set(key, []);
    projects.get(key).push(item);
  }
  const groups = [], rest = new Map();
  for (const group of projects.values()) {
    if (group.length > 1) groups.push(group);
    else {
      const item = group[0];
      const key = item.collection || item.section;
      if (!rest.has(key)) rest.set(key, []);
      rest.get(key).push(item);
    }
  }
  const next = [];
  for (const group of [...groups, ...rest.values()]) {
    if (group.length < 2) continue;
    next.push({ name: folderName(group, [...folders, ...next]), ids: group.map(item => item.id) });
  }
  return next;
}

export function useTideFolders(key, initial) {
  const [folders, setFolders] = useState(() => {
    try {
      const saved = key && JSON.parse(readStorageValue(key));
      if (Array.isArray(saved) && saved.every(f => typeof f?.name === 'string' && Array.isArray(f.ids))) return saved;
    } catch { /* Ignore damaged local preferences. */ }
    return initial || [];
  });
  const [storageError, setStorageError] = useState(false);
  const [active, select] = useState(-1);
  const [last, setLast] = useState(null);
  function save(next) {
    if (!writeStorageValue(key, JSON.stringify(next))) { setStorageError(true); return false; }
    setStorageError(false);
    setLast(null);
    setFolders(next);
    return true;
  }
  function move(ids, target, from = folders) {
    const moving = new Set(ids);
    return save(from.map((f,i) => ({
      name: f.name, ids: [...f.ids.filter(id => !moving.has(id)), ...(i === target ? moving : [])],
    })));
  }
  function group(items) {
    if (!items.length) return false;
    const name = folderName(items, folders);
    if (!move(items.map(item => item.id), folders.length, [...folders, { name, ids: [] }])) return false;
    setLast({ folders, active, message: '已归入「' + name + '」' });
    select(folders.length);
    return true;
  }
  function organize(groups) {
    if (groups.length && save([...folders, ...groups])) {
      setLast({ folders, active, message: '已整理为 ' + groups.length + ' 个文件夹' });
    }
  }
  function undo() {
    if (last && save(last.folders)) select(last.active);
  }
  return { folders, active, select, save, move, group, organize, notice: last?.message, undo, storageError };
}

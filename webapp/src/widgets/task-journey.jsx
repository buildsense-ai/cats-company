import React, { useLayoutEffect, useState } from 'react';
import { Bot, ChevronLeft, ChevronRight, LayoutGrid, MessageSquare, Plus, Users, UserRound } from 'lucide-react';
import { recentApps } from '../utils/recent-apps';

const empty = { ids: [], position: -1 };

export function useTaskJourney(uid, topicId, index, feedback) {
  const [stored, setStored] = useState(empty);
  const history = uid && stored.uid === uid ? stored : empty;
  useLayoutEffect(() => {
    if (!uid) { setStored(empty); return; }
    if (!topicId || history.ids[history.position] === topicId) return;
    const ids = [...history.ids.slice(0, history.position + 1), topicId].slice(-30);
    setStored({ uid, ids, position: ids.length - 1 });
  }, [uid, topicId, history]);

  function go(position) {
    const live = index.current;
    const target = live?.uid === uid && live.tasks.find(item => item.id === history.ids[position]);
    if (!target) {
      feedback.notify({ tone: 'info', message: '该任务不在当前列表中，请重新搜索。' });
      setStored({ ...history, ids: history.ids.filter((_, i) => i !== position),
        position: history.position - Number(position < history.position) });
      return;
    }
    setStored({ ...history, position });
    live.selectConversation(target);
  }

  const back = topicId ? history.position - 1 : history.position;
  const next = history.position + 1;
  if (back < 0 && next >= history.ids.length) return null;
  return {
    back: back >= 0 && <button type="button" className="cc-travel-button" onClick={() => go(back)}
      aria-label="返回上一个任务" title="返回上一个任务"><ChevronLeft size={17} aria-hidden="true" /></button>,
    forward: topicId && next < history.ids.length && <button type="button" className="cc-travel-button" onClick={() => go(next)}
      aria-label="前进到下一个任务" title="前进到下一个任务"><ChevronRight size={17} aria-hidden="true" /></button>,
  };
}

export function quickActions({ uid, index, openApp, newTask, openHome, switchAccount }) {
  const data = index?.uid === uid ? index : null;
  const tasks = data?.tasks.slice(0, 3) || [];
  const agents = new Set();
  for (const chat of data?.tasks || []) {
    for (const key of [chat.taskStatus?.source_uid, ...data.agentIds(chat)]) {
      const agent = data.agentById.get(String(key));
      if (agent) agents.add(agent);
      if (agents.size === 3) break;
    }
    if (agents.size === 3) break;
  }
  return [
    ...tasks.map(task => ({ group: '最近任务', icon: MessageSquare, label: task.name,
      run: () => data.selectConversation(task) })),
    ...recentApps(uid).slice(0, 3).map(app => ({ group: '最近使用的应用', icon: LayoutGrid, label: app.title,
      run: () => openApp(app) })),
    ...Array.from(agents, agent => ({ group: '常用助手', icon: Bot, label: agent.display_name || agent.username,
      run: () => data.handleSelectAgent(agent) })),
    { group: '快捷操作', icon: Plus, label: '新建任务', run: newTask },
    { group: '快捷操作', icon: UserRound, label: '打开个人工作台', run: openHome },
    { group: '快捷操作', icon: Users, label: '切换账号', run: switchAccount },
  ];
}

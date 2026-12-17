import React from 'react';

export const CHAT_COMMANDS = [
  { name: '/compact', label: '压缩上下文', description: '保存检查点并整理较早的对话' },
  { name: '/resume', label: '恢复任务', description: '重新检查并恢复已暂停的任务或上下文' },
  { name: '/stop', label: '停止当前处理', description: '中断正在运行的请求' },
  { name: '/clear', label: '清空上下文', description: '清空当前会话的上下文' },
];

export function commandMatchesDraft(value, saved = [], includeBuiltins = true) {
  const match = /^\s*\/([^\s]*)$/u.exec(String(value || ''));
  if (!match) return null;
  const query = match[1].toLowerCase();
  const commands = (includeBuiltins ? [...saved, ...CHAT_COMMANDS] : saved).filter((command) => (
    !query
      || (!command.text && command.name.slice(1).startsWith(query))
      || command.label.toLowerCase().includes(query)
  ));
  return { query, commands };
}

export default function CommandPalette({ commands, activeIndex, onSelect, onHighlight }) {
  const list = React.useRef(null);
  React.useLayoutEffect(() => {
    const el = list.current;
    const row = el?.children[activeIndex];
    if (!row) return;
    if (row.offsetTop < el.scrollTop) el.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = row.offsetTop + row.offsetHeight - el.clientHeight;
    }
  }, [activeIndex]);
  if (!commands?.length) return null;
  const safeIndex = Math.min(Math.max(activeIndex, 0), commands.length - 1);
  return (
    <div ref={list} id="command-palette" className="oc-command-palette v3-composer-command-palette" role="listbox" aria-label="可用命令">
      {commands.map((command, index) => (
        <button
          key={command.name}
          id={`command-option-${command.name.slice(1)}`}
          className={`oc-command-item${index === safeIndex ? ' is-active' : ''}`}
          type="button"
          role="option"
          aria-selected={index === safeIndex}
          onMouseDown={(event) => {
            event.preventDefault();
            onSelect(command);
          }}
          onMouseEnter={() => onHighlight?.(index)}
          onClick={event => { if (event.detail === 0) onSelect(command); }}
        >
          <span className="oc-command-name">{command.text ? '常用指令' : command.name}</span>
          <span className="oc-command-copy">
            <span className="oc-command-label">{command.label}</span>
            <span className="oc-command-description">{command.description}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

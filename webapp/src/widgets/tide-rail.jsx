import React from 'react';
import { Box, PanelLeft, Plus, Sparkles } from 'lucide-react';
import { TideCat } from './tide-cat';

export default function TideRail({ view, create, library, vault }) {
  const actions = [
    ['造物库', Sparkles, () => library('apps'), 'apps'],
    ['新建任务', Plus, create, 'chats'],
    ['个人仓库', Box, vault, 'personal-home'],
  ];
  return (
    <nav className="tide-rail" aria-label="晴间导航">
      {actions.map(([name, Icon, run, key]) => (
        <button key={name} type="button" onClick={() => run()} aria-label={name}
          aria-current={key === (view === 'skillhub' ? 'apps' : view) ? 'page' : undefined} title={name}>
          <Icon size={20} strokeWidth={1.55} />
        </button>
      ))}
    </nav>
  );
}

export function TideBrand({ toggle, collapsed, showName }) {
  return <div className="tide-brand">
    <button type="button" onClick={toggle} aria-controls="catsco-function-sidebar"
      aria-expanded={!collapsed} aria-label="展开或收起任务和项目" title="展开或收起任务和项目">
      <PanelLeft size={17} strokeWidth={1.55} />
    </button>
    {showName && <><TideCat size={28}/> CatsCo</>}
  </div>;
}

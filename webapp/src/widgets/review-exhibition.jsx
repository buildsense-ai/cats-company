import { TideCat } from './tide-cat';
import React, { useMemo, useRef, useState } from 'react';
import '../dev/tide-lab.css';
import { Catalogue, PublishButton } from './creation-review';
import { canSubmitCreation } from './creation-entry';
import CuratedGallery, { gameWorks } from './curated-gallery';
import { Edition } from './editors/edition';
import { TideSky } from './tide-sky';

function GameShow({ works, open }) {
  const issue = useMemo(() => ({
    title: '再来一次', subtitle: '说好只玩一局，怎么又按了重来？', order: gameWorks(works).map(w => w.seq),
  }), [works]);
  return <Edition issue={issue} entries={works} open={open} collection/>;
}

export default function ReviewExhibition({ uid, tide, onIdea, onApps, onSkills, standalone = false,
  skills, searchSlot, guardNavigation = action => action(), onGallery }) {
  const [view, setView] = useState(() =>
    standalone && new URLSearchParams(window.location.search).get('view') === 'all' ? 'all' : 'collection');
  const [query, search] = useState('');
  const page = useRef(null);
  function renderGallery({ works, viewer, ready, issue, select, admin, desk, toggleDesk, panel, refresh, remix, preparing }) {
    if (desk) return panel;
    const account = standalone ? viewer : uid;
    const catalogue = view === 'all' || !!query.trim();
    const games = gameWorks(works);
    const special = view === 'games' && games.length === 3;
    const feature = !catalogue && special;
    const go = next => guardNavigation(() => {
      if (skills) onGallery(next);
      search('');
      setView(next);
      if (page.current) page.current.scrollTop = 0;
      if (next !== 'games') refresh();
    });
    const Frame = skills ? 'div' : 'main';
    return <Frame ref={page} className={skills ? "tl tc-skill-view" : "tl"} data-gallery="true" data-standalone={standalone || undefined} aria-label="造物库">
      <header>
        <nav>
          <strong className="tc-logo">
            {skills ? <button type="button" aria-label="返回展厅" onClick={() => go('collection')}><TideCat size={30}/>造物库</button>
              : <><TideCat size={30}/>造物库</>}
          </strong>
          <button aria-pressed={!skills && !catalogue} onClick={() => go('collection')}>{!skills && feature?'返回常设展':'常设展'}</button>
          <button aria-pressed={!skills && catalogue} onClick={() => go('all')}>全部造物</button>
          {standalone && <a className="tc-skills-link" href="/qingjian/skills">技能库</a>}
          {standalone && ready && <a className="qc-home" href="/">{account ? '回到工作台' : '登录投稿'} ↗</a>}
          {onSkills && <button id="qj-skills-tab" aria-pressed={!!skills}
            onClick={() => { if (!skills) onSkills(); }}>技能库</button>}
          {onApps && <button onClick={() => guardNavigation(onApps)}>我的应用 ↗</button>}
          {admin && <button onClick={() => guardNavigation(toggleDesk)}>审核后台</button>}
        </nav>
        <div className="tc-tools">
          {skills ? <div className="tc-skill-search" ref={searchSlot}/> : <input type="search" aria-label="搜索作品或作者" placeholder="搜索作品或作者"
            value={query} onChange={event => { search(event.target.value); page.current.scrollTop = 0; }}/>}
          {tide && <TideSky scene={tide[0]} onChange={tide[1]}/>}
          {canSubmitCreation(account) && <PublishButton/>}
        </div>
      </header>
      {skills || <div className="tl-content" data-feature={feature ? true : undefined}>
        {panel}
        {feature ? <GameShow works={works} open={select}/> :
          ready && <CuratedGallery uid={account} issue={issue} remix={remix} preparing={preparing} hall={!catalogue} query={query} works={works} open={select}
            enter={() => go('games')} onIdea={onIdea} all={() => go('all')}/>}
      </div>}
    </Frame>;
  }
  return <Catalogue tide={tide} onIdea={onIdea}>{renderGallery}</Catalogue>;
}

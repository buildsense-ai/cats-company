import React, { useState } from 'react';
import '../dev/tide-lab.css';
import { Catalogue, PublishButton } from './creation-review';
import Gallery from '../dev/exhibits/gallery';
import { Edition } from './editors/edition';
import { TideSky } from './tide-sky';

export default function ReviewExhibition({ tide, onIdea, onApps, onSkills }) {
  const [hall, setHall] = useState(true);
  const [archive, setArchive] = useState(false);
  const [query, search] = useState('');
  function renderGallery({works, issue, select, admin, desk, toggleDesk, panel, refresh} = {}) {
    const exhibiting = hall && !query.trim();
    function go(next) {
      if (desk) toggleDesk();
      search('');
      setArchive(false);
      setHall(next);
      refresh?.();
    }
    if (desk) return panel;
    const feature=exhibiting && issue && !archive;
    return <main className="tl" data-gallery="true" aria-label="造物库">
      <header>
        <nav>
          <strong className="tc-logo">造物库</strong>
          <button aria-pressed={exhibiting && !archive} onClick={() => go(true)}>展厅</button>
          <button aria-pressed={!desk && !exhibiting} onClick={() => go(false)}>全部造物</button>
          {issue && <button aria-pressed={exhibiting && archive} onClick={()=>{setHall(true);search("");setArchive(true)}}>往期展览</button>}
          {onSkills && <button onClick={onSkills}>技能库</button>}
          {onApps && <button onClick={onApps}>我的应用 ↗</button>}
          {admin && <button aria-pressed={desk} onClick={toggleDesk}>审核后台</button>}
        </nav>
        <div className="tc-tools">
          {!desk && <input type="search" aria-label="搜索作品或作者" placeholder="搜索作品或作者"
            value={query} onChange={event => search(event.target.value)}/>}
          {tide && <TideSky scene={tide[0]} onChange={tide[1]}/>}
          <PublishButton/>
        </div>
      </header>
      <div className="tl-content" data-feature={feature||undefined}>
        {feature ? <Edition issue={issue} entries={works} open={select}/> : <>
          {panel}
          <Gallery hall={hall} query={query} search={search} all={() => go(false)} onIdea={onIdea}
            approved={works} open={select}/>
        </>}
      </div>
    </main>;
  }
  return <Catalogue tide={tide}>{renderGallery}</Catalogue>;
}

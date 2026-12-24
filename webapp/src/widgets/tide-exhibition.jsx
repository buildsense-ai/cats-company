import { reviewPilot } from './review-pilot';
import React, { lazy, useState } from 'react';
import '../dev/tide-lab.css';
import Gallery from '../dev/exhibits/gallery';
import { TideSky } from './tide-sky';

const ReviewExhibition = lazy(() => import('./review-exhibition'));

export default function TideExhibition({ uid, ...props }) {
  if (reviewPilot(uid)) return <ReviewExhibition {...props}/>;
  return <SampleExhibition {...props}/>;
}

function SampleExhibition({ tide, onIdea, onApps, onSkills }) {
  const [hall, setHall] = useState(true);
  const [query, search] = useState('');
  return <main className="tl" data-gallery="true" aria-label="造物库预览">
    <header>
      <nav>
        <strong className="tc-logo">造物库</strong>
        <button aria-pressed={hall} onClick={() => { search(''); setHall(true); }}>展厅</button>
        <button aria-pressed={!hall} onClick={() => { search(''); setHall(false); }}>全部造物</button>
        <button onClick={onSkills}>技能库</button>
        <button onClick={onApps}>我的应用 ↗</button>
      </nav>
      <div className="tc-tools">
        <small title="示例互动仅在当前页面会话中保留">示例展览</small>
        <input type="search" aria-label="搜索作品或作者" placeholder="搜索作品或作者"
          value={query} onChange={event => search(event.target.value)}/>
        <TideSky scene={tide[0]} onChange={tide[1]}/>
      </div>
    </header>
    <div className="tl-content">
      <Gallery hall={hall} query={query} search={search} all={() => setHall(false)} onIdea={onIdea}/>
    </div>
  </main>;
}

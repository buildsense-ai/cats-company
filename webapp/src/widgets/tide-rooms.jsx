import { reviewPilot, PilotSubmit } from './review-pilot';
import React, { Suspense, useState } from 'react';
import { ArrowUpRight, BookOpen, Box, FolderOpen, PenTool, Stamp } from 'lucide-react';
import TideHome from './tide-home';
import './tide-rooms.css';

export default function TideRooms({profile,user,apps,skills,vault,onEdit,onLibrary,onHome,onIdea}) {
  const [section,setSection] = useState('作品管理');
  const content = {作品管理:apps, 我的技能:skills, 个人仓库:vault};
  const pane = (label) => <div key={label} className="trm-pane">
    <Suspense fallback={<p role="status">正在读取{label}…</p>}>{content[label]}</Suspense>
  </div>;
  if (profile) return <TideHome user={user} onEdit={onEdit} onLibrary={onLibrary}
    privateWorks={<>
      <div className="trm-private"><span>管理视图 · 不会随主页公开</span>
        <button onClick={()=>onHome('tide-studio')}>创作空间 <ArrowUpRight size={15}/></button>
      </div>{pane('作品管理')}
    </>}>
    {pane}
  </TideHome>;

  return <main className="trm-studio" aria-label="创作空间">
    <div className="trm-head">
      <div><small>CREATOR STUDIO</small><h1>创作空间</h1></div>
      <button onClick={()=>onHome('tide-profile')}><BookOpen size={16}/>我的主页</button>
      <button className="trm-write" onClick={onIdea}><PenTool size={16}/>开始创作</button>
    </div>
    <div className="trm-tabs" role="group" aria-label="创作内容">
      {[['作品管理',FolderOpen],['我的技能',Stamp],['个人仓库',Box]].map(([name,Icon])=>
        <button key={name} aria-pressed={section===name} onClick={()=>setSection(name)}>
          <Icon size={16}/>{name}</button>)}
    </div>
    {section==='作品管理' && (reviewPilot(user?.uid) ? <PilotSubmit uid={user.uid}/> : <p className="trm-hint">社区投稿尚未开放。这里可以管理现有应用，应用的访问权限保持不变。</p>)}
    {pane(section)}
  </main>;
}

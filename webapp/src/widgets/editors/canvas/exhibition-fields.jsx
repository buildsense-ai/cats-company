import React from 'react';
import {currentExhibit,layouts,materials,motions} from './exhibition';

function Choices({name,values,value,onChange}){
  return <div className="exhibit-choice"><h3>{name}</h3><div className="segment">{Object.entries(values).map(([key,label])=>
    <button key={key} aria-pressed={key===value} onClick={()=>onChange(key)}>{label}</button>)}</div></div>;
}

export function ExhibitFields({s,edit}){
  const e=currentExhibit(s);
  const change=(k,v)=>edit({exhibit:{...s.exhibit,[k]:v}},'venue-'+k);
  return <>
    <Choices name="展厅版式" values={layouts} value={e.layout} onChange={v=>change('layout',v)}/>
    <Choices name="材质" values={materials} value={e.material} onChange={v=>change('material',v)}/>
    <Choices name="动效" values={motions} value={e.motion} onChange={v=>change('motion',v)}/>
    <label className="line accent-picker">点缀色<input type="color" value={e.accent} onChange={ev=>change('accent',ev.target.value)}/></label>
    <hr/>
    <label className="field">策展前言<textarea id="field-story" value={e.story} rows={4} maxLength={240} placeholder="为什么把这几件作品放在一起？" onChange={ev=>change('story',ev.target.value)}/></label>
    <label className="field">结语<textarea id="field-closing" value={e.closing} rows={2} maxLength={100} placeholder="留一句话给观众" onChange={ev=>change('closing',ev.target.value)}/></label>
    <p className="hint">在「作品」里给某件作品加上章名，它就会成为这一章的开头。</p>
  </>;
}

export function ChapterFields({s,id,edit}){
  const e=currentExhibit(s);
  const set=(k,v)=>edit({exhibit:{...s.exhibit,[k]:{...e[k],[id]:v}}},k+id);
  return <>
    <label className="field">在这件作品前开启新章<input type="text" value={e.chapters[id]||''} maxLength={24} placeholder="输入章名，留空则延续上一章" onChange={ev=>set('chapters',ev.target.value)}/></label>
    <button className="toggle" role="switch" aria-checked={!!e.features[id]} onClick={()=>set('features',!e.features[id])}>重点展示<i/></button>
  </>;
}

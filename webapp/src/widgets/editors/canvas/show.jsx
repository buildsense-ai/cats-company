import React,{useRef} from 'react';
import {CanvasScope,Thumb,number} from './collection';
import {Poster,toShow} from './poster';

export function CollectionPoster({issue,entries,enter}){
  const control=useRef(null);
  return <CanvasScope entries={entries} live>
    <div className="preview"><Poster show={toShow(issue)} preview control={control} enter={enter}/></div>
  </CanvasScope>;
}

export default function Show({issue,entries,rows,open,preview}){
  const list=useRef(null);
  const control=useRef(null);
  const s=toShow(issue);
  return <CanvasScope entries={entries} live>
    <div className="preview"><main><div className="paper">
      <Poster show={s} preview control={control} enter={()=>list.current?.scrollIntoView({behavior:'smooth',block:'start'})}/>
      <div className="line work-top" ref={list}><h2>参展作品 <small>{number(rows.length)}</small></h2></div>
      <div className="cards">{rows.map(item=><article key={item.seq}>
        <button className="card-open" disabled={preview} onClick={()=>open?.(item)}>
          <Thumb id={item.seq}/><b>{item.title}</b><span className="author">{item.author}</span>
          <span className="note">{s.notes[item.seq]||item.brief}</span>
        </button>
      </article>)}</div>
    </div></main></div>
  </CanvasScope>;
}

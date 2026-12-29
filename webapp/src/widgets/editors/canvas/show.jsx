import React,{useRef} from 'react';
import {CanvasScope} from './collection';
import {Venue,Exhibition} from './exhibition-view';
import {Poster,toShow} from './poster';

export function CollectionPoster({issue,entries,enter}){
  const control=useRef(null);
  return <CanvasScope entries={entries} live>
    <div className="preview"><Venue show={toShow(issue)}><Poster show={toShow(issue)} preview control={control} enter={enter}/></Venue></div>
  </CanvasScope>;
}

export default function Show({issue,entries,rows,open,preview}){
  const list=useRef(null);
  const control=useRef(null);
  const s=toShow(issue);
  return <CanvasScope entries={entries} live>
    <div className="preview"><main><Venue show={s}>
      <Poster show={s} preview control={control} enter={()=>list.current?.scrollIntoView({behavior:'smooth',block:'start'})}/>
      <Exhibition show={s} rows={rows} list={list} open={item=>open?.(item)} disabled={preview}/>
    </Venue></main></div>
  </CanvasScope>;
}

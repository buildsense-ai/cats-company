import React,{useEffect,useState} from 'react';
import { Heart } from 'lucide-react';
import {reviewRequest as request} from '../utils/creation-review';

export default function CreationLikes({item,account,changed}) {
  const [stats,set]=useState({...item,names:[]});
  const [busy,wait]=useState(true);
  const [error,fail]=useState('');
  useEffect(()=>{
    let active=true;
    request('admirers',{seq:item.seq}).then(result=>{if(active)set(result)})
      .catch(e=>{if(active)fail(e.message)}).finally(()=>{if(active)wait(false)});
    return ()=>{active=false};
  },[item.seq]);

  async function react(more=false) {
    if(busy)return;
    wait(true);fail('');
    try {
      const result=more?await request('admirers',{seq:item.seq,cursor:stats.next})
        :await request('like',{seq:item.seq,enabled:!stats.liked});
      set(more?{...result,names:[...stats.names,...result.names]}:result);
      changed(item.seq,result);
    } catch(e){fail(e.message)}
    finally{wait(false)}
  }

  return <section className="qp-fans">
    <div className="qp-line">
      <strong>喜欢的人 <span>{stats.likes||0}</span></strong>
      {account?<button type="button" disabled={busy} aria-pressed={!!stats.liked} onClick={()=>react()}>
        <Heart size={16} fill={stats.liked?'currentColor':'none'}/>{stats.liked?'已喜欢':'喜欢'}
      </button>:<a className="qp-link" href="/">登录后喜欢</a>}
    </div>
    {stats.names.length>0&&<div className="qp-names">{stats.names.map((name,i)=>
      <span key={i}><i aria-hidden="true">{Array.from(name)[0]}</i>{name}</span>)}
      {stats.next&&<button disabled={busy} onClick={()=>react(true)}>查看更多</button>}</div>}
    {error&&<p role="alert">{error}</p>}
    {account&&<small>{stats.liked?'取消喜欢后，你的昵称会从这里移除。':'喜欢后，你的昵称会显示在这里。'}</small>}
  </section>;
}

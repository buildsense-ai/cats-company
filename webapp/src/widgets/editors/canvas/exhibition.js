// The same vocabulary drives the editor, public viewer and conversation.
export const layouts={grid:'平铺',gallery:'长廊',archive:'档案',zine:'杂志'};
export const materials={plain:'纯色',grain:'纸纹',ruled:'方格',glow:'柔光'};
export const motions={still:'静止',rise:'渐入',drift:'轻浮'};
export const defaultExhibit={layout:'grid',material:'plain',motion:'still',accent:'#bc4b30',story:'',closing:'',chapters:{},features:{}};

export function currentExhibit(s){
  return {...defaultExhibit,...s.exhibit};
}

// Chapters travel with their first work, even when it is reordered.
// Only keep selected entries at the model and publication boundaries.
export function selectedExhibit(exhibit,order){
  const value={...exhibit};
  for(const k of ['chapters','features']){
    if(value[k])value[k]=Object.fromEntries(order.filter(id=>value[k][id]).map(id=>[id,value[k][id]]));
  }
  return value;
}

export function sections(rows,exhibit){
  const groups=[];
  rows.forEach((item,index)=>{
    const raw=exhibit.chapters[item.seq]?.trim();
    // Chapter indices are drawn by the reader, including after drag and drop.
    const heading=raw?.replace(/^\d{1,2}\s*[｜|.、:：—-]\s*(?=\S)/u,'')||raw;
    if(heading||!groups.length)groups.push({heading,items:[]});
    groups.at(-1).items.push({item,index});
  });
  return groups;
}

export const focusNames={title:'标题',intro:'导语',tagline:'短签',button:'按钮',photo:'封面配图',bg:'背景',story:'策展前言',closing:'结语',all:'海报文字'};
export const directionText=d=>[d.title,layouts[d.layout],d.concept,d.paper,d.ink,d.accent].join(' · ');

// A scoped request cannot move other works or accidentally replace the cover.
export function restrictPatch(patch,scope){
  if(!scope)return patch;
  const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(obj||{},k)).map(k=>[k,obj[k]]));
  if(scope.work){
    const key=String(scope.work),result={};
    if(patch.notes?.[key]!==undefined)result.notes={[key]:patch.notes[key]};
    for(const k of ['chapters','features']){
      const values=patch.exhibit?.[k];
      if(values?.[key]!==undefined)result.exhibit={...result.exhibit,[k]:{[key]:values[key]}};
    }
    return result;
  }
  const layer=scope.layer;
  if(layer==='bg')return pick(patch,['paper','bg']);
  if(layer==='story'||layer==='closing'){
    return patch.exhibit?.[layer]!==undefined?{exhibit:pick(patch.exhibit,[layer])}:{};
  }
  const keys=layer==='all'?['title','intro','tagline','button']:[layer];
  const allowed={title:['title','size','font'],intro:['intro'],tagline:['tagline','prefix'],button:['button'],
    photo:['photo','fit','frame','zoom','x','y','photoScale','angle']};
  const res=pick(patch,keys.flatMap(k=>allowed[k]||[]));
  for(const k of ['colors','scales']){
    const subset=pick(patch[k],keys.includes('button')?[...keys,'buttonText']:keys);
    if(Object.keys(subset).length)res[k]=subset;
  }
  for(const device of ['phone','desktop']){
    const points=pick(patch.positions?.[device],keys);
    if(Object.keys(points).length)res.positions={...res.positions,[device]:points};
  }
  return res;
}

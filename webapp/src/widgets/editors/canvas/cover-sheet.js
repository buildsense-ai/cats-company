// Only published thumbnails supplied by the review desk or bundled artwork.
// No requests to the projects themselves, and no original uploads or code.
async function thumbnail(src){
  if(!/^data:image\/(?:jpeg|webp|png);base64,/i.test(src)){
    const url=new URL(src,location.href);
    if(url.origin!==location.origin||!/^\/assets\/[^/]+\.(?:png|jpe?g|webp)$/i.test(url.pathname))return null;
  }
  const img=new Image();
  img.src=src;
  try{await img.decode();return img}catch{return null}
}

export async function coverSheet(candidates,text,signal){
  const items=candidates.filter(r=>r.cover&&r.state==='approved')
    .sort((a,b)=>Number(text.includes(b.title))-Number(text.includes(a.title))).slice(0,12);
  const images=await Promise.all(items.map(row=>thumbnail(row.cover)));
  signal.throwIfAborted();
  const ready=items.map((row,i)=>({row,img:images[i]})).filter(({img})=>img);
  if(!ready.length)throw Error('暂时读不到作品封面。可关闭「看封面」，按作品介绍选。');
  const canvas=document.createElement('canvas');
  const cols=Math.min(3,ready.length);
  canvas.width=cols*320;
  canvas.height=Math.ceil(ready.length/cols)*228;
  const ctx=canvas.getContext('2d',{alpha:false});
  ctx.fillStyle='#fffdf6';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.font='bold 18px sans-serif';
  ctx.fillStyle='#213a32';
  ready.forEach(({row,img},i)=>{
    const x=(i%cols)*320,y=Math.floor(i/cols)*228;
    const scale=Math.min(304/img.naturalWidth,178/img.naturalHeight);
    const w=img.naturalWidth*scale,h=img.naturalHeight*scale;
    ctx.drawImage(img,x+160-w/2,y+96-h/2,w,h);
    ctx.fillText('#'+row.seq+'  '+row.title.slice(0,15),x+8,y+211,304);
  });
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
    if(!blob)return reject(Error('没有生成作品封面预览，请稍后重试。'));
    resolve(new File([blob],'参展作品封面.jpg',{type:'image/jpeg'}));
  },'image/jpeg',.76));
}

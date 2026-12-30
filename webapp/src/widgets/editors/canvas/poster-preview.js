// Draw only the poster's public layers. Never capture the editor, chat, off-crop
// pixels or original file metadata. The second tile shows the unmasked crop.
function drawCover(ctx,img,width,height,{zoom=100,x=50,y=50}){
  if(!img?.complete||!img.naturalWidth)throw Error('image not ready');
  const cut=img.classList.contains('cut');
  const ratio=(cut?Math.min:Math.max)(width/img.naturalWidth,height/img.naturalHeight);
  const w=img.naturalWidth*ratio,h=img.naturalHeight*ratio;
  ctx.save();
  ctx.beginPath();ctx.rect(0,0,width,height);ctx.clip();
  if(cut){
    ctx.translate((50-x)*.0048*width,(50-y)*.0048*height);
    ctx.translate(width/2,height/2);ctx.scale(zoom/100,zoom/100);ctx.translate(-width/2,-height/2);
    ctx.drawImage(img,(width-w)*x/100,(height-h)*y/100,w,h);
  }else{
    ctx.drawImage(img,(width-w*zoom/100)*x/100,(height-h*zoom/100)*y/100,w*zoom/100,h*zoom/100);
  }
  ctx.restore();
}

function artwork(ctx,poster,rect,show){
  const frame=poster.querySelector('.illustration');
  if(!frame)return;
  const box=frame.getBoundingClientRect(),art=frame.querySelector('.art');
  ctx.save();
  ctx.translate(box.left-rect.left+box.width/2,box.top-rect.top+box.height/2);
  ctx.rotate((show.angle??7)*Math.PI/180);
  if(show.frame!==false){
    ctx.fillStyle='#fffdf6';
    ctx.fillRect(-frame.offsetWidth/2,-frame.offsetHeight/2,frame.offsetWidth,frame.offsetHeight);
  }
  ctx.translate(-art.offsetWidth/2,-art.offsetHeight/2);
  drawCover(ctx,art.querySelector('img'),art.offsetWidth,art.offsetHeight,show);
  ctx.restore();
}

// Use the browser's actual text positions, including line wrapping and dragged layers.
function lettering(ctx,poster,rect){
  const range=document.createRange();
  for(const el of poster.querySelectorAll('.info button[data-layer]:not(.placeholder)')){
    const css=getComputedStyle(el),box=el.getBoundingClientRect();
    if(el.classList.contains('visit')){
      ctx.fillStyle=css.backgroundColor;ctx.beginPath();
      ctx.roundRect(box.left-rect.left,box.top-rect.top,box.width,box.height,box.height/2);ctx.fill();
    }
    ctx.font=css.fontWeight+' '+css.fontSize+' '+css.fontFamily;
    ctx.fillStyle=css.color;ctx.textBaseline='middle';
    const nodes=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    for(let node=nodes.nextNode();node;node=nodes.nextNode()){
      let index=0;
      for(const char of node.data){
        range.setStart(node,index);index+=char.length;range.setEnd(node,index);
        const pos=range.getBoundingClientRect();
        if(pos.width>0)ctx.fillText(char,pos.left-rect.left,pos.top-rect.top+pos.height/2);
      }
    }
  }
}

function backdrop(ctx,poster,w,h,show){
  const b=show.bg;
  ctx.fillStyle=show.paper;
  if(b.kind==='gradient'){
    const rad=b.angle*Math.PI/180,x=Math.sin(rad),y=-Math.cos(rad),r=(Math.abs(w*x)+Math.abs(h*y))/2;
    const g=ctx.createLinearGradient(w/2-x*r,h/2-y*r,w/2+x*r,h/2+y*r);
    g.addColorStop(0,show.paper);g.addColorStop(1,b.end);ctx.fillStyle=g;
  }
  ctx.fillRect(0,0,w,h);
  if(b.kind!=='image')return;
  drawCover(ctx,poster.querySelector('.backdrop img'),w,h,b);
  // Copy this crop before adding the veil, foreground and type.
  const {canvas}=ctx;
  ctx.save();ctx.resetTransform();
  const dx=w<h?Math.ceil(canvas.width/2):0,dy=w<h?0:Math.ceil(canvas.height/2);
  ctx.drawImage(canvas,dx,dy);
  ctx.restore();
  const tint=b.tint||(poster.classList.contains('light')?'#181720':show.paper);
  ctx.save();ctx.globalAlpha=b.veil/100;ctx.fillStyle=tint;
  if(b.shade){
    const g=ctx.createLinearGradient(0,0,w,0);
    g.addColorStop(0,tint);g.addColorStop(.38,tint+'d9');g.addColorStop(.92,tint+'00');ctx.fillStyle=g;
  }
  ctx.fillRect(0,0,w,h);ctx.restore();
}

export function posterJPEG(poster,show){
  try{
    const rect=poster.getBoundingClientRect(),{width:w,height:h}=rect;
    if(!w||!h)throw Error('no visible poster');
    const pair=show.bg.kind==='image';
    const width=pair&&w<h?w*2:w,height=pair&&w>=h?h*2:h;
    const canvas=document.createElement('canvas');
    const scale=Math.min(2,960/Math.max(width,height));
    canvas.width=Math.ceil(width*scale);canvas.height=Math.ceil(height*scale);
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.scale(scale,scale);
    backdrop(ctx,poster,w,h,show);
    ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip();
    artwork(ctx,poster,rect,show);
    lettering(ctx,poster,rect);
    // High-frequency photography can exceed the request budget even as a
    // medium-quality JPEG. Downsample instead of failing an otherwise good edit.
    let output=canvas;
    for(const [quality,shrink] of [[.8,false],[.6,false],[.62,true],[.52,true]]){
      if(shrink){
        const smaller=document.createElement('canvas');
        smaller.width=Math.max(1,Math.floor(output.width*.68));
        smaller.height=Math.max(1,Math.floor(output.height*.68));
        smaller.getContext('2d').drawImage(output,0,0,smaller.width,smaller.height);
        output=smaller;
      }
      const jpeg=output.toDataURL('image/jpeg',quality);
      if(jpeg.startsWith('data:image/jpeg;base64,')&&jpeg.length<=144*1024)return jpeg.split(',')[1];
    }
  }catch{
    // Undecoded or cross-origin art cannot be safely read. No second fetch.
  }
  throw Error('暂时读不到海报图片。等图片加载好再发，或关闭「附海报」只发送文字。');
}

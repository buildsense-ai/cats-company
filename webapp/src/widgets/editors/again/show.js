const $=id=>document.getElementById(id);
const works=['谐音梗大挑战','再刮一张','小八大冒险 2.0'];
const hints=['可选不限时的放松模式','鼠标或手指拖动刮开 · 游戏内使用虚拟币','方向键移动，空格跳跃，R 重来'];
const samples=[['@p1-01.webp','什么鸡不用翅膀也能上天？','飞机'],['@p1-03.webp','什么鸡最会唱歌？','录音机'],['@p1-04.webp','什么鸡最会拍照？','摄影机']];
let q=0;
function puzzle(delta){
 q=(q+delta+samples.length)%samples.length;
 $('qimg').src=samples[q][0];
 $('qn').textContent=(q+1)+' / 3';
 $('question').textContent=samples[q][1];
 $('answer').innerHTML='<button id="reveal">揭晓答案</button>';
 $('reveal').onclick=()=>{$('answer').textContent=samples[q][2]};
}
document.querySelector('.prev').onclick=()=>puzzle(-1);
document.querySelector('.next').onclick=()=>puzzle(1);
puzzle(0);

const foil=$('foil'),coating=foil.querySelector('canvas');
const ctx=coating.getContext('2d',{willReadFrequently:true});
coating.width=700;coating.height=258;
function coat(){
 foil.classList.remove('done');
 $('peel').textContent='直接揭开 ↗';
 ctx.globalCompositeOperation='source-over';
 let g=ctx.createLinearGradient(0,0,700,258);
 ['#aca7b9','#e5e4ef','#c7c4d1','#d9d9e8','#adaaba'].forEach((color,i)=>g.addColorStop(i/4,color));
 ctx.fillStyle=g;ctx.fillRect(0,0,700,258);
 ctx.strokeStyle='#4a475317';ctx.lineWidth=4;
 for(let i=-260;i<700;i+=26){ctx.beginPath();ctx.moveTo(i,0);ctx.lineTo(i+258,258);ctx.stroke()}
 ctx.fillStyle='#474058';ctx.textAlign='center';ctx.font='bold 39px "Microsoft YaHei",sans-serif';
 ctx.fillText('刮 开 看 看',350,144);
}
function uncover(){foil.classList.add('done');$('peel').textContent='再刮一次 ↺'}
$('peel').onclick=()=>foil.classList.contains('done')?coat():uncover();
coat();
let drag=null,from=null;
function rub(e){
 if(e.pointerId!==drag)return;
 const x=e.offsetX*700/coating.clientWidth,y=e.offsetY*258/coating.clientHeight;
 ctx.globalCompositeOperation='destination-out';ctx.strokeStyle='#000';ctx.lineWidth=76;ctx.lineCap='round';
 ctx.beginPath();ctx.moveTo(...(from||[x-.1,y]));ctx.lineTo(x,y);ctx.stroke();
 from=[x,y]
}
coating.onpointerdown=e=>{coating.setPointerCapture(e.pointerId);drag=e.pointerId;from=null;rub(e)};
coating.onpointermove=rub;
coating.onlostpointercapture=()=>{
 drag=null;
 const data=ctx.getImageData(0,0,700,258).data;let n=0;
 for(let i=3;i<data.length;i+=40)if(!data[i])n++;
 if(n>6750)uncover();
};

const opened=new Set(),stage=$('stage'),mount=$('mount');

let game=-1,frame=null,nonce=0;
function play(i){
 game=i;
 $('workname').textContent=works[i];
 $('hinttext').textContent='正在确认展出版本…';
 mount.textContent='';stage.showModal();
 window.parent.postMessage({type:'play-work',index:i,nonce:++nonce},'*');
}
window.addEventListener('message',e=>{
 const msg=e.data;
 if(frame&&frame.contentWindow===e.source&&msg?.kind==='return'){stage.close();return}
 if(e.source!==parent||msg?.type!=='work-url'||msg.nonce!==nonce||msg.index!==game||!stage.open||frame)return;
 if(!msg.url){$('hinttext').textContent=msg.error||'作品暂时不可用';return}
 const current=document.createElement('iframe');
 frame=current;frame.title=works[game];frame.setAttribute('sandbox','allow-scripts');frame.referrerPolicy='no-referrer';
 frame.onload=()=>{if(stage.open&&frame===current){
   frame.focus();opened.add(game);updatePass();
   $('hinttext').textContent=game===2&&(navigator.maxTouchPoints||innerWidth<760)?'建议横屏，用屏幕下方的方向键和跳跃键操作':hints[game];
 }};
 frame.src=msg.url;
 mount.replaceChildren(frame);
});
document.querySelectorAll('a[href^="#"]').forEach(a=>a.addEventListener('click',e=>{
 e.preventDefault();
 document.querySelector(a.getAttribute('href'))?.scrollIntoView();
}));
document.querySelectorAll('[data-game]').forEach(b=>b.onclick=()=>play(+b.dataset.game));
$('closegame').onclick=()=>stage.close();
$('openwork').onclick=()=>{
 if(game>=0)window.parent.postMessage({type:'work-details',index:game},'*');
};
stage.addEventListener('close',()=>{
 if(document.fullscreenElement===$('stagebody'))document.exitFullscreen().catch(()=>{});
 frame=null;mount.replaceChildren();game=-1;
});
$('expand').hidden=!document.fullscreenEnabled;
$('expand').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await $('stagebody').requestFullscreen()}catch{$('expand').hidden=true}};
document.addEventListener('fullscreenchange',()=>{$('expand').textContent=document.fullscreenElement?'退出全屏':'全屏'});

const date=new Date(),pad=n=>String(n).padStart(2,'0');
const today=date.getFullYear()+'.'+pad(date.getMonth()+1)+'.'+pad(date.getDate());
const quoteButtons=[...document.querySelectorAll('.quotes button')];
let quote=0;
quoteButtons.forEach((b,i)=>b.onclick=()=>{quote=i;updatePass()});
function updatePass(){
 $('nvisits').textContent=opened.size+'/3';
 document.querySelectorAll('.guide a').forEach((a,i)=>a.classList.toggle('visited',opened.has(i)));
 quoteButtons.forEach((b,i)=>b.setAttribute('aria-pressed',i===quote));
 const cv=$('stub'), c=cv.getContext('2d'), ink='#2c291f',red='#c73d21',paper='#fff6d9';
 const text=(s,x,y,font,color=ink,align='left')=>{c.textAlign=align;c.fillStyle=color;c.font=font;c.fillText(s,x,y)};
 const line=(x,y,a,b,color,w=3)=>{c.strokeStyle=color;c.lineWidth=w;c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.stroke()};
 const circle=(x,y,r,color,w=4,fill=false)=>{c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.lineWidth=w;if(fill){c.fillStyle=color;c.fill()}else{c.strokeStyle=color;c.stroke()}};
 c.clearRect(0,0,1440,880);c.fillStyle=paper;c.fillRect(0,0,1440,880);
 c.fillStyle='#f5c44f';c.fillRect(0,0,1440,162);
 c.setLineDash([16,12]);line(0,162,1440,162,ink);c.setLineDash([]);
 c.globalCompositeOperation='destination-out';
 for(let x=0;x<=1440;x+=1440)circle(x,162,33,ink,1,true);
 for(let y=0;y<=880;y+=40)for(let x=0;x<=1440;x+=1440)circle(x,y,8,ink,1,true);
 c.globalCompositeOperation='source-over';
 text('晴间造物库',78,104,'700 58px SimSun,serif');
 text('PLAY IT AGAIN',1350,100,'bold 40px Consolas,monospace',ink,'right');
 text(quoteButtons[quote].textContent,80,332,'bold 105px SimSun,serif');
 text('参 观 票 根',1342,318,'bold 32px "Microsoft YaHei",sans-serif',ink,'right');
 line(82,390,1350,390,'#ab9c73',2);
 const stamps=['猜','刮','跳'];
 for(let i=0;i<3;i++){
  const x=278+441*i,color=opened.has(i)?[red,'#614a85','#1c6759'][i]:'#c8bfa7';
  c.save();c.translate(x,548);c.rotate([-.17,.12,-.08][i]);
  circle(0,0,114,color,7);circle(0,0,99,color,3);
  text(stamps[i],0,37,'bold 118px KaiTi,serif',color,'center');
  if(opened.has(i)){for(const dx of [-79,79])circle(dx,1,8,color,1,true)}
  c.restore();
  text(works[i],x,730,'bold 34px "Microsoft YaHei",sans-serif',opened.has(i)?color:'#867b62','center');
 }
 line(83,771,1350,771,'#ab9c73',2);
 text(today,82,838,'bold 36px Consolas,monospace');
 text('再来一次',720,841,'bold 42px SimSun,serif',ink,'center');
 text('0'+opened.size+'  /  03',1346,838,'bold 36px Consolas,monospace',ink,'right');
 cv.setAttribute('aria-label','参观票根，已收集 '+opened.size+' 枚印章。'+quoteButtons[quote].textContent);
}
$('save').onclick=()=>{
 $('stub').toBlob(blob=>{
  if(!blob)return;
  const a=document.createElement('a');a.download='晴间 · 再来一次 · '+today+'.png';
  a.href=URL.createObjectURL(blob);a.click();$('savehint').textContent='若没有自动下载，可长按票根保存图片。';
  setTimeout(()=>URL.revokeObjectURL(a.href),4000);
 });
};
updatePass();

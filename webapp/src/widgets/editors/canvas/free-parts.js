export const components=[
  {id:'gallery',name:'滑动画廊',lib:'Embla Carousel',hint:'把参展作品排成可拖动翻看的画廊，每张都能点开。'},
  {id:'ink',name:'手绘描边',lib:'Rough.js',hint:'把重点图形改成略有笔触的手绘边框，颜色跟随场景。'},
  {id:'tilt',name:'悬停景深',lib:'Vanilla Tilt',hint:'作品跟随鼠标轻轻倾斜，保留原本的点击操作。'},
  {id:'enter',name:'依次入场',lib:'Anime.js',hint:'让主画面中的展品像拉开帷幕一样依次浮现。'},
  {id:'confetti',name:'彩纸庆祝',lib:'Canvas Confetti',hint:'在领取凭证或完成最后一步时，从按钮上方撒开彩纸。'}
];
export const componentSpec=[
  '预览内置真实外部组件。用 data-fx 属性声明，多个效果空格分隔，无需导入或写初始化 JS。只能使用下述组件名。用户提到对应效果时优先使用。',
  'gallery（Embla Carousel）：<div data-fx="gallery"><button data-work="1">…</button><button data-work="2">…</button></div>。直接子元素就是幻灯片，至少两项。系统添加拖拽和翻页控件，勿自己加轨道、按钮或定位，外层宽度设100%且min-width:0。',
  'ink（Rough.js）：在普通 HTML 块或按钮加 data-fx="ink" 绘手绘边框，颜色为文字色。tilt（Vanilla Tilt）：在普通块或按钮上随鼠标立体倾斜。enter（Anime.js）：元素依次淡入上浮。confetti（Canvas Confetti）：加在可点击的按钮上，点按触发彩纸。不要把效果加到 SVG 或 img 标签本身。',
  '本地片段以 <div data-part="part1"></div> 放到布局中，可在父元素指定操作，系统会嵌入原始图形。只使用给出的编号。React 组件也用相同的 div 放置，独立一行，宽度 100%，高度由组件管理，勿嵌套在 button 中。不要重写组件。'
].join('\n');

// Parse in an inert document. Render only via the reader's allow-list, in a
// shadow root. No original snippet source is sent to the model.
export function readPart(raw,id){
  if(!raw.trim()||new TextEncoder().encode(raw).length>18000)throw Error('请粘贴 18 KB 以内的组件片段。');
  const template=document.createElement('template');
  template.innerHTML=raw;
  const root=template.content;
  const sheet=[...root.querySelectorAll('style')].map(el=>{el.remove();return el.textContent}).join('\n');
  if(root.querySelector('script,iframe,object,embed,link,form,input,video,canvas,foreignObject,template')||
     /@import|url\s*\((?!#)|image-set\s*\(|expression\s*\(/i.test(sheet+' '+template.innerHTML)||
     [...root.querySelectorAll('*')].some(el=>[...el.attributes].some(a=>/^(on|src|href|xlink|data-(part|fx|cover|asset|work|ticket|act|drag))/i.test(a.name)))){
    throw Error('片段只支持 HTML、内联 SVG 和 <style>。请去掉脚本、事件和外部资源。');
  }
  if(!root.childElementCount||root.querySelectorAll('*').length>350)throw Error('需要 1 至 350 个 HTML 或 SVG 元素。');
  return {id,html:template.innerHTML,css:sheet};
}

export function usedParts(html,parts=[]){
  const template=document.createElement('template');
  template.innerHTML=html;
  const ids=new Set(Array.from(template.content.querySelectorAll('[data-part]'),el=>el.dataset.part));
  return parts.filter(part=>ids.has(part.id)).map(({id,html,css,kind,js,props,height,exportName,label})=>
    kind==='react'?{id,kind,css,js,props,height,exportName,label}:{id,html,css});

}

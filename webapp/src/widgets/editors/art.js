import hen from './again/p1-04.webp?inline';
import shop from './again/shop.png?inline';
import jump from './again/jump.png?inline';

import question from './collection/qmark-band.jpg';
import calories from './collection/calorie.jpg';
import philosophy from './collection/phil-home.jpg';
import harness from './collection/harness-figure0.jpg';
import story from './collection/persona.jpg';

const exhibits = new Map([
  ['qmark-sticker', question], ['calorie-battle', calories], ['phil-skills', philosophy],
  ['harness-technical-blog', harness], ['persona-test', story],
]);
export const designs = [
  {slug:'pun-game',cover:hen,caption:'猜',tone:'#f4e7c9'},
  {slug:'scratch-shop',cover:shop,caption:'刮',tone:'#e4dff0'},
  {slug:'normal-detour',cover:jump,caption:'跳',tone:'#dbece6'},
];
export function art(item) {
  if (item.cover) return { cover:item.cover, tone:'var(--cc-panel)' };
  const slug=item.slug || (item.url && new URL(item.url).hostname.split('.')[0]);
  if (exhibits.has(slug)) return { cover:exhibits.get(slug), tone:'var(--cc-panel)' };
  return designs.find(d=>d.slug===slug);
}
export const states={pending:'待审核',approved:'已上架',returned:'已退回',removed:'已下架',replaced:'已替换'};
export const stamp=t=>Date.parse(t.replace(' ','T')+'Z');
export const dateOf=t=>new Date(stamp(t)).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
export function shortTime(t){
  const elapsed=Math.floor((Date.now()-stamp(t))/60000);
  if(elapsed<1)return '刚刚';
  if(elapsed<60)return elapsed+' 分钟前';
  if(elapsed<1440)return Math.floor(elapsed/60)+' 小时前';
  return new Date(stamp(t)).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});
}

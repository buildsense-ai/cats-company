import page from './page.html?raw';
import css from './show.css?raw';
import script from './show.js?raw';
import cat from '../mascot.svg?raw';
import a from './p1-01.webp?inline';
import b from './p1-03.webp?inline';
import c from './p1-04.webp?inline';
import jump from './jump.png?inline';
import shop from './shop.png?inline';

function escapeHTML(s){
  return s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}
export function print(subtitle,rows,preview=false){
  let i=0;
  let doc=page.replace('<!--mark-->',cat).replace('/*STYLE*/',()=>css)
    .replace('/*BEHAVIOR*/',()=>script)
    .replace(/<div class="subtitle">.*?<\/div>/,()=>'<div class="subtitle">'+escapeHTML(subtitle)+'</div>')
    .replace(/<div class="label">/g,()=>'<div class="label"><small class="byline">'+escapeHTML(rows[i++].author)+'</small>');
  for(const [name,url] of Object.entries({'p1-01.webp':a,'p1-03.webp':b,'p1-04.webp':c,'shop.png':shop,'jump.png':jump})){
    doc=doc.replaceAll('@'+name,url);
  }
  return preview ? doc.replace('id="openwork"', 'hidden id="openwork"') : doc;
}

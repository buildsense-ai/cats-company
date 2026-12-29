// Pin the browser builds and include only libraries used by the current scene.
// Author HTML, model output and network URLs never become reader scripts.
import embla from '../../../../node_modules/embla-carousel/embla-carousel.umd.js?raw';
import emblaLicense from './embla-LICENSE.txt?raw';
import tilt from '../../../../node_modules/vanilla-tilt/dist/vanilla-tilt.min.js?raw';
import tiltLicense from '../../../../node_modules/vanilla-tilt/LICENSE?raw';
import confetti from '../../../../node_modules/canvas-confetti/dist/confetti.browser.js?raw';
import confettiLicense from '../../../../node_modules/canvas-confetti/LICENSE?raw';
import ink from '../../../../node_modules/roughjs/bundled/rough.js?raw';
import inkLicense from '../../../../node_modules/roughjs/LICENSE?raw';
import enter from '../../../../node_modules/animejs/lib/anime.min.js?raw';
import enterLicense from '../../../../node_modules/animejs/LICENSE.md?raw';

const registry={gallery:[embla,emblaLicense],tilt:[tilt,tiltLicense],confetti:[confetti,confettiLicense],ink:[ink,inkLicense],enter:[enter,enterLicense]};
export function libraryScripts(html,nonce){
  const template=document.createElement('template');
  template.innerHTML=html||'';
  return Object.entries(registry).map(([id,[code,license]])=>{
    if(!template.content.querySelector('[data-fx~="'+id+'"]'))return '';
    const raw=('/* '+license.replaceAll('*/','* /')+' */\n'+code).replace(/<\/script/gi,'<\\/script');
    return '<script data-lib="'+id+'" nonce="'+nonce+'">'+raw+'<\/script>';
  }).join('');
}

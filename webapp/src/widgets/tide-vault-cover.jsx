import React, { useEffect, useState } from 'react';
import { reviewRequest } from '../utils/creation-review';

// The vault keeps legacy short upload ids for folders. The review service
// uses the publisher-qualified id and raw V2 ids instead.
function coverKey(item) {
  if (item.section !== 'app' || item.shared) return '';
  return item.favoriteId || item.id.replace(/^release:/, '');
}

export function useVaultCovers(uid, items) {
  const [cache, setCache] = useState(null);
  const keys = JSON.stringify(items.map(coverKey).filter(Boolean));
  useEffect(() => {
    const ids = JSON.parse(keys).filter(id => cache?.uid !== uid || !cache.images.has(id));
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 8000);
    async function load() {
      for (let i = 0; i < ids.length && !signal.aborted; i += 36) {
        const batch = ids.slice(i, i + 36);
        const result = await reviewRequest('vault-covers', { ids: batch }, { signal });
        if (signal.aborted || String(result.uid) !== String(uid)) return;
        setCache(previous => {
          const images = new Map(previous?.uid === uid ? previous.images : []);
          for (const id of batch) {
            const src = result.covers?.[id];
            const category = result.categories?.[id];
            images.set(id, {
              cover: typeof src === 'string' && src.startsWith('data:image/jpeg;base64,') ? src : '',
              category: typeof category === 'string' && category !== '其他' ? category : '',
            });
          }
          return { uid, images };
        });
      }
    }
    load().catch(() => { /* Covers are optional and never block the list. */ }).finally(() => clearTimeout(timer));
    return () => { controller.abort(); clearTimeout(timer); };
  }, [uid, keys]);
  return item => cache?.uid === uid ? cache.images.get(coverKey(item)) : '';
}

const palettes = [
  ['#efd6b3','#fffae0','#d7906f','#a95240','#733c38'],
  ['#d1e6eb','#fff8db','#78adc1','#367589','#204c61'],
  ['#f3eac4','#fffbeb','#98b6a0','#538375','#2b554f'],
  ['#d7d4ec','#fff9e4','#a295c4','#645d92','#423e69'],
  ['#42557c','#ffe3ab','#334164','#1e3052','#122342'],
];

// An illustrated spine for legacy projects without any uploaded artwork.
function Coastline({ id }) {
  let seed = 0;
  for (const letter of id) seed = (seed * 31 + letter.charCodeAt(0)) >>> 0;
  const [sky, light, far, mid, near] = palettes[seed % palettes.length];
  const scene = seed % 3;
  return <svg width="100%" height="100%" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
    <rect width="320" height="180" fill={sky}/>
    <g transform={seed % 2 ? 'translate(320 0) scale(-1 1)' : undefined}>
      <circle cx={85 + (seed % 53)} cy="57" r="27" fill={light}/>
      <path d="M0 81L33 69L57 87L73 84L124 104L220 95L261 68L320 54V180H0Z" fill={far}/>
      <path d="M0 109L80 116L144 111L210 115L320 106V180H0Z" fill={mid}/>
      <path d="M36 125h30m40 15h45m-93 9h40m86-24h18m-91 32h20" stroke={light} strokeWidth="2" opacity=".65"/>
      <path d="M0 161L39 153L87 166L164 164L216 137L267 120L320 116V180H0Z" fill={near}/>
      {scene === 0 ? <g>
        <path d="M239 132L245 53H260L267 128Z" fill={light}/>
        <path d="M243 77H262L264 91H242Z" fill={mid}/>
        <path d="M240 47L252 35L265 47V64H240Z" fill={near}/>
        <path d="M245 50H260V59H245Z" fill={light}/>
      </g> : scene === 1 ? <g>
        <path d="M83 121L126 67V121ZM133 121V80L154 121Z" fill={light}/>
        <path d="M76 125H164L150 135H93Z" fill={near}/>
      </g> : <g>
        <path d="M198 144V100H251V131ZM257 130V81H296V121Z" fill={light}/>
        <path d="M190 101L221 79L255 101ZM250 85L277 62L304 85ZM213 119H223V140H213ZM269 91H278V102H269Z" fill={near}/>
      </g>}
      <path d="M170 38q6-3 10 3q4-7 10-6m-36 16q4-2 7 2q4-4 8-3" stroke={near} fill="none" strokeWidth="2"/>
    </g>
  </svg>;
}

export default function TideVaultCover({ item, cover }) {
  const [failed, setFailed] = useState([]);
  const src = [cover, item.thumbnail].find(value => value && !failed.includes(value));
  return <span className="cc-personal-item-thumbnail tide-vault-cover" aria-hidden="true">
    {src ? <img src={src} loading="lazy" alt="" referrerPolicy="no-referrer"
      onError={() => setFailed(previous => [...previous, src])}/> : <Coastline id={item.id}/>}
  </span>;
}

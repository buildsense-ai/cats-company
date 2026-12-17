import React, { useState, useEffect } from 'react';
import './tide-journal.css';

export const covers = ['原色','琥珀','青蓝','银盐'];
export const journalKey = user => 'tide.journal.' + (user?.uid || user?.id || user?.username);
const defaults = {cover:0, title:'晴间手记', note:'把日常里舍不得忘记的小事，做成可以打开的作品。',
  role:'', intro:'', tags:'', site:'', nickname:''};
export function readJournal(key) {
  try { return {...defaults, ...JSON.parse(localStorage.getItem(key))}; }
  catch { return defaults; }
}
export function useJournal(key) {
  const [page, update] = useState(() => readJournal(key));
  useEffect(() => {
    const sync = event => { if (!event?.key || event.key === key) update(readJournal(key)); };
    sync();
    window.addEventListener('qingjian:journal',sync);
    window.addEventListener('storage',sync);
    return () => {
      window.removeEventListener('qingjian:journal',sync);
      window.removeEventListener('storage',sync);
    };
  },[key]);
  return page;
}
export function siteURL(value) {
  try {
    const url = new URL(value);
    if (['http:','https:'].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Ignore incomplete addresses while typing. */ }
}
export function saveJournal(key,page) {
  localStorage.setItem(key,JSON.stringify(page));
  window.dispatchEvent(new Event('qingjian:journal'));
}
export function Signature({page}) {
  const url = siteURL(page.site);
  const tags = [...new Set(page.tags.split(/[,，、]+/).map(s=>s.trim()).filter(Boolean))];
  return <div className="q-signature">
    {page.role && <strong>{page.role}</strong>}
    {page.intro && <p>{page.intro}</p>}
    {tags.map(t=><span key={t}>{t}</span>)}
    {url && <a href={url.href} rel="noopener noreferrer" target="_blank">{url.hostname} ↗</a>}
  </div>;
}

const slots = [
  ['rail','侧栏头像',true], ['portrait','主页头像',true], ['assistant','助手图标',true],
  ['cover','主页封面'], ['identity','身份卡'], ['pass','会员卡'], ['invite','邀请函邮票',true],
];

async function readPicture(file, square) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12*1024*1024)
    throw new Error('请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,(square ? 420 : 1440)/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for (const quality of [.86,.7,.5]) {
      const src = canvas.toDataURL('image/webp',quality);
      if (src.length < (square ? 140000 : 440000)) return src;
    }
    throw new Error('图片细节过多，请选择尺寸更小的图片。');
  } finally { bitmap.close(); }
}

export function pictureStyle(page, slot) {
  const src = page?.images?.[slot];
  if (!src?.startsWith('data:image/')) return undefined;
  return {'--q-image':'url("' + src + '")','--q-pos':(page.positions?.[slot] ?? 50)+'%'};
}

function PhotoFields({page,change,onBusy}) {
  const [busy,mark] = useState('');
  const [error,warn] = useState('');
  async function pick(file,key,square) {
    if (!file) return;
    mark(key); onBusy(true); warn('');
    try {
      const src = await readPicture(file,square);
      change(prev=>({...prev,images:{...prev.images,[key]:src},positions:{...prev.positions,[key]:50}}));
    } catch(e) { warn(e.name === 'InvalidStateError' ? '图片无法读取，请换一张。' : e.message); }
    finally { mark(''); onBusy(false); }
  }
  return <section className="q-photo-fields">
    <strong>个性配图</strong><p>仅在此浏览器显示，不会更改账号和助手的原头像。</p>
    <div>{slots.map(([key,label,square])=>{
      const src = page.images?.[key];
      return <div key={key} data-square={square || undefined} className="q-photo-slot">
        <label style={pictureStyle(page,key)}>
          <input type="file" aria-label={'上传'+label} disabled={!!busy}
            accept="image/png,image/jpeg,image/webp" onChange={e=>{
              pick(e.target.files?.[0],key,square);
              e.target.value='';
            }}/>
          <i aria-hidden="true">{!src && '+'}</i><span>{busy===key ? '处理中…' : label}</span>
        </label>
        {src && <><button type="button" onClick={()=>change({...page,images:{...page.images,[key]:''}})}
          aria-label={'恢复默认'+label} disabled={!!busy}>恢复默认</button>
          {!square && <input type="range" aria-label={label+'上下位置'} value={page.positions?.[key] ?? 50}
            onChange={e=>change({...page,positions:{...page.positions,[key]:Number(e.target.value)}})}/>}</>}
      </div>;
    })}</div>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function JournalFields({page,change,name,onBusy}) {
  function field(key,label,limit,placeholder,multi=false) {
    const Control = multi ? 'textarea' : 'input';
    return <label className={multi ? 'q-wide' : ''}>{label}
      <Control value={page[key]} maxLength={limit} placeholder={placeholder} onChange={e=>change({...page,[key]:e.target.value})}/>
    </label>;
  }
  return <section className="q-journal">
    <header><strong>我的创作者名片</strong><small>仅保存在本浏览器，头像和昵称随账号同步</small></header>
    <div className="tj-cover" data-tone={page.cover} style={pictureStyle(page,"cover")}>
      <small>{name}　 /　 {page.role || 'PERSONAL JOURNAL'}</small>
      <b>{page.title || '晴间手记'}</b><div>{page.note}</div>
    </div>
    <div className="q-tones">{covers.map((label,i)=><button key={label} type="button" aria-pressed={page.cover===i}
      onClick={()=>change({...page,cover:i})}>{label}</button>)}</div>
    <PhotoFields page={page} change={change} onBusy={onBusy}/>
    <div className="q-fields">
      {field('nickname','工作台称呼',16,'问候时怎么称呼你')}
      {field('role','创作者身份',28,'例如 独立开发者')}
      {field('intro','个人简介',160,'介绍自己，或是最近在做的事',true)}
      {field('tags','兴趣标签',60,'摄影、旅行、设计')}
      {field('site','个人网站',240,'https://…')}
      {field('title','主页刊名',12,'晴间手记')}
      {field('note','卷首语',60,'写给访客的一句话')}
    </div>
    <Signature page={page}/>
  </section>;
}

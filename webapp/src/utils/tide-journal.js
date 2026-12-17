import { useState, useEffect } from 'react';
export const journalKey = user => 'tide.journal.' + (user?.uid || user?.id || user?.username);
const defaults = {cover:0, title:'晴间手记', note:'把日常里舍不得忘记的小事，做成可以打开的作品。',
  role:'', intro:'', tags:'', site:'', nickname:''};
export function readJournal(key) {
  if (!key) return defaults;
  try { return {...defaults, ...JSON.parse(localStorage.getItem(key))}; }
  catch { return defaults; }
}
export function useJournal(key) {
  const [page, update] = useState(() => readJournal(key));
  useEffect(() => {
    if (!key) return;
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

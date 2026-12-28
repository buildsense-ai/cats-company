import React, { useLayoutEffect, useState, useRef, useEffect } from 'react';
import {
  ChevronDown, CloudFog, CloudRain, CloudSun, Cloudy, CloudRainWind,
  MoonStar, X, MapPin, Snowflake, Sun, Sunset, Waves,
} from 'lucide-react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import RelayAdminButton from './relay-admin-button';

const scenes = {
  sun: ['晴天', Sun],
  clouds: ['多云', CloudSun],
  overcast: ['阴天', Cloudy],
  fog: ['薄雾', CloudFog],
  rain: ['小雨', CloudRain],
  shower: ['大雨', CloudRainWind],
  snow: ['落雪', Snowflake],
  dusk: ['黄昏', Sunset],
  night: ['夜空', MoonStar],
  quiet: ['留白', Waves],
};

export { useTideScene } from '../utils/tide-scene';

const ids = Object.keys(scenes);
const savedNumber = (key, min, max, fallback) => {
  const value = Number(readStorageValue(key));
  return value >= min && value <= max ? value : fallback;
};

export function TideSky({ scene, onChange, onOpenRelayAdmin }) {
  const host = useRef(null);
  const controls = useRef(null);
  const previous = useRef(scene);
  const [open, show] = useState(false);
  const [letter, read] = useState(false);
  const [status, report] = useState('');
  const [paused, pause] = useState(() => readStorageValue('catsco_tide_paused') === 'true');
  const [interact, impact] = useState(() => readStorageValue('catsco_tide_impact') !== 'false');
  const [amount, tone] = useState(() => savedNumber('catsco_tide_amount', 5, 70, 30));
  const [speed, tempo] = useState(() => savedNumber('catsco_tide_speed', .5, 3, 1));
  const renderer = useRef(null);
  const options = useRef({});
  useLayoutEffect(() => {
    options.current = { amount: amount / 100, speed };
    renderer.current?.adjust(options.current);
  }, [amount, speed]);
  const [label, Icon] = scenes[scene];
  const request = useRef(0);
  const galleryScroll = useRef(null);
  useLayoutEffect(() => {
    const shell = host.current.closest('.v3-app');
    shell?.setAttribute('data-tide-sky', '');
    return () => shell?.removeAttribute('data-tide-sky');
  }, []);
  useLayoutEffect(() => {
    const gallery = controls.current.closest('.tl[data-gallery]');
    if (gallery && open) galleryScroll.current = gallery.scrollTop;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = e => { if (!controls.current.contains(e.target)) show(false); };
    const escape = e => { if (e.key === 'Escape') show(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      request.current++;
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  useLayoutEffect(() => {
    const target = host.current;
    const root = target.closest('.cc-empty-task');
    if (!root || scene === 'quiet') { previous.current = scene; return; }
    const last = previous.current;
    previous.current = scene;
    const egg = ['rain','shower'].includes(last) ? ({sun:'bow', overcast:'mush'})[scene]
      : last === 'dusk' && scene === 'night' ? 'meteor' : '';
    let cancelled = false;
    const observer = new MutationObserver(start);
    function start() {
      const box = root.querySelector('.v3-composer-box');
      if (!box) { observer.observe(root, { childList:true, subtree:true }); return; }
      observer.disconnect();
      Promise.all([import('./tide-atmosphere'), scene === 'night' ? import('./tide-atlas') : null])
        .then(([engine, atlasData]) => {
          if (!cancelled) renderer.current = engine.mountSky(root, target, box, ids.indexOf(scene), {
            paused, ...options.current, interact, egg, atlasData, onLetter: () => read(true),
          });
        }).catch(error => console.warn('天气渲染加载失败', error));
    }
    start();
    return () => { cancelled = true; observer.disconnect(); renderer.current?.dispose(); renderer.current = null; };
  }, [scene, paused, interact]);

  function choose(id) {
    onChange(id);
    show(false);
    controls.current.firstElementChild.focus({ preventScroll: true });
    const gallery = controls.current.closest('.tl[data-gallery]');
    if (gallery && galleryScroll.current != null) gallery.scrollTop = galleryScroll.current;
  }
  function locate() {
    if (!navigator.geolocation) return report('当前设备不支持定位');
    report('正在查询当地天气…');
    const token = ++request.current;
    const failed = () => { if (request.current === token) report('无法获取天气，请检查定位权限或手动选择。'); };
    navigator.geolocation.getCurrentPosition(async ({coords}) => {
      if (request.current !== token) return;
      try {
        const url = new URL('https://api.open-meteo.com/v1/forecast');
        url.search = new URLSearchParams({latitude:coords.latitude.toFixed(1), longitude:coords.longitude.toFixed(1), current:'weather_code,is_day'});
        const {current} = await (await fetch(url, {signal:AbortSignal.timeout(10000)})).json();
        if (request.current !== token) return;
        const w = current.weather_code;
        if (!Number.isFinite(w)) return failed();
        choose((w >= 71 && w <= 77) || w === 85 || w === 86 ? 'snow' : w >= 63 ? 'shower'
          : w >= 51 ? 'rain' : w >= 45 ? 'fog' : !current.is_day ? 'night' : w === 3 ? 'overcast' : w ? 'clouds' : 'sun');
      } catch { failed(); }
    }, failed, {timeout:10000});
  }

  return <>
    <div className="tide-sky" ref={host} data-paused={paused}/>
    <div className="tide-controls" ref={controls}>
      <button type="button" aria-label="天气场景" aria-expanded={open} onClick={() => { report(''); show(!open); }}>
        <Icon size={16}/>{label}<ChevronDown size={13}/>
      </button>
      {onOpenRelayAdmin && <RelayAdminButton className="q-usage" onClick={() => {
        show(false);
        onOpenRelayAdmin();
      }} />}
      {open && <section className="tide-picker" aria-label="工作室天气">
        <header>工作室天气<button aria-label="关闭天气设置" onClick={() => show(false)}><X size={16}/></button></header>
        <div>{ids.map(id => {
          const [name, Glyph] = scenes[id];
          return <button key={id} data-scene={id} aria-pressed={id === scene} onClick={() => choose(id)}>
            <Glyph size={18}/>{name}</button>;
        })}</div>
        <label>背景浓度 <output>{amount}%</output><input type="range" min="5" max="70" value={amount}
          onChange={e => { tone(+e.target.value); writeStorageValue('catsco_tide_amount', e.target.value); }}/></label>
        <label>雨雪速度 <output>{speed}×</output><input type="range" min=".5" max="3" step=".25" value={speed}
          onChange={e => { tempo(+e.target.value); writeStorageValue('catsco_tide_speed', e.target.value); }}/></label>
        <label>输入框天气互动<input type="checkbox" checked={interact} onChange={() => {
          impact(!interact); writeStorageValue('catsco_tide_impact', !interact);
        }}/></label>
        <label>暂停天气动画<input aria-label="暂停天气动画" type="checkbox" checked={paused} onChange={() => {
          pause(!paused); writeStorageValue('catsco_tide_paused', !paused);
        }}/></label>
        <small role="status">{status || '授权后仅将保留一位小数的经纬度发送给 Open-Meteo，查询当地天气。'}</small>
        <footer><button onClick={locate}><MapPin size={14}/>使用当前位置</button><button onClick={() => show(false)}>完成</button></footer>
      </section>}
    </div>
    {letter && <dialog className="tide-letter" ref={el => { if (el && !el.open) el.showModal(); }} onClose={() => read(false)}>
      <small>海上来信</small><p>你看见的那盏灯，也在等你写下今天的故事。</p>
      <form method="dialog"><button>收起信笺</button></form>
    </dialog>}
  </>;
}

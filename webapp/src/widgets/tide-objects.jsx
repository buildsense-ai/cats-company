import { TideFold } from './tide-fold';
import { useJournal, journalKey, pictureStyle } from './tide-journal';
import { Download, Smartphone } from 'lucide-react';
import QRCode from './qr-code';
import { TideCat } from './tide-cat';
import { useDeviceAliases } from '../utils/device-aliases';
import { PaperTabs, SunsetPrint } from './tide-print';
import React, { useEffect, useId, useState } from 'react';
import { RotateCw, ArrowUpRight, ChevronRight, Plus, ShieldCheck, FolderOpen, Stamp, Play, ArrowLeft } from 'lucide-react';
import { api } from '../api';
import { deviceStatusLabel, deviceRuntimeRole } from './catsco-desktop-shared';
import Avatar from './avatar';
import { AccountTaskCounts, TideQuickAccounts } from './tide-quick-accounts';

export function Coast({ className }) {
  return <svg className={className} aria-hidden="true" viewBox="0 0 560 260" fill="none" preserveAspectRatio="xMaxYMid slice">
    <g stroke="currentColor" strokeWidth=".7">
      {Array.from({length:34},(_,i) => <circle key={i} cx="446" cy="106" r={54+i*3.6} opacity={.68-i*.019}/>)}
      <circle cx="446" cy="106" r="49" fill="currentColor" stroke="none" opacity=".84"/>
      {Array.from({length:63},(_,i) => <path key={i} d={`M-20 ${226+i*2} Q138 ${184+i*1.5} 248 ${207+i*1.8} T590 ${127+i*3}`}/>)}
      {Array.from({length:33},(_,i) => <path key={i} d={`M-10 ${168+i*3} C190 ${276+i*1.1} 298 ${111+i*3.5} 570 ${178+i*3}`} opacity=".72"/>)}
      <path d="M313 82q9 -3 15 4q3 -9 13 -9m-2 -12q6 -1 10 3q3 -6 9 -6m-4 32q6 -2 10 2q2 -6 8 -6" strokeWidth="1.5"/>
    </g>
  </svg>;
}

export function TidePass({visuals,title, value, caption, details, children}) {
  const [back, turn] = useState(false);
  function tilt(event) {
    if(event.pointerType!=='mouse'||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const wrap=event.currentTarget;
    const bounds=wrap.getBoundingClientRect();
    const x=(event.clientX-bounds.left)/bounds.width-.5;
    const y=(event.clientY-bounds.top)/bounds.height-.5;
    wrap.style.setProperty('--pitch',-y*8+'deg');
    wrap.style.setProperty('--yaw',x*10+'deg');
    wrap.style.setProperty('--sheen',50+x*100+'%');
  }
  function reset(e) {
    for(const key of ['--pitch','--yaw','--sheen']) e.currentTarget.style.removeProperty(key);
  }
  return <div className="tide-flip" onPointerMove={tilt} onPointerLeave={reset} onPointerCancel={reset}>
    <button type="button" className="tide-turn" aria-pressed={back} aria-label={back ? '翻回会员卡正面' : '翻转会员卡查看额度明细'}
      onClick={() => turn(!back)}><RotateCw size={15}/>{back ? '正面' : '翻面'}</button>
    <div className="tp-tilt"><div className="tide-faces" data-back={back} onClick={() => turn(v => !v)}>
    <div className="tide-pass" data-custom={!!visuals?.images?.pass || undefined} style={pictureStyle(visuals,"pass")} aria-hidden={back}>
    <Coast className="tide-etch"/>
    <div><small>C A T S C O　 /　 晴 间</small><h2>{title}</h2>
      <strong>{value}</strong><span>{caption}</span></div>
    {children}
    </div>
    <div className="tide-pass tide-reverse" aria-hidden={!back}>
      <svg className="tide-seal" viewBox="0 0 100 100" fill="none" stroke="currentColor" aria-hidden="true">
        <circle cx="50" cy="50" r="47" strokeDasharray="1 2"/><circle cx="50" cy="50" r="42"/>
        <circle cx="50" cy="44" r="15"/><path d="M20 52Q35 46 50 52T80 52M22 58Q36 52 50 58T78 58M25 64Q36 58 50 64T75 64M32 70Q40 66 50 70T68 70"/>
        <path d="M50 24V14M38 27L33 19M62 27L67 19M30 35L22 30M70 35L78 30"/>
      </svg>
      <div><small>C A T S C O　 /　 权益明细</small>
        <h2>{title}</h2>
        {(details || [value,caption]).filter(Boolean).map((entry,i) => <span key={i}>{entry}</span>)}
      </div>
    </div>
    </div></div>
  </div>;
}

export function TideInvite({visuals}) {
  return <div className="tide-invite">
    <div aria-hidden="true">{visuals?.images?.invite ? <img className="q-stamp" alt="" src={visuals.images.invite}/> : <Coast/>}</div>
    <small>C A T S C O　 /　 邀请函</small>
    <h2>一起做点有趣的东西。</h2>
    <span>来自晴间工作室</span>
  </div>;
}

export function TideMeter({ percent, label }) {
  return <div className="tide-water" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.round(percent)}><i style={{width:Math.max(0,Math.min(100,percent))+'%'}}/></div>;
}

function DeviceObject({cloud, online}) {
  const uid = useId().replaceAll(':','');
  const fill = 'url(#' + uid + ')';
  return <span aria-hidden="true" className="tide-machine" data-online={online}>
    <svg width="80" height="60" viewBox="0 0 108 84" fill="none">
      <defs>
        <linearGradient id={uid} x1="0" y1="0" x2=".55" y2="1">
          <stop stopColor={cloud ? '#fff' : online ? '#79afcb' : '#3f4953'}/>
          <stop offset=".68" stopColor={cloud ? '#cbe5f6' : online ? '#f8ded0' : '#26313c'}/>
          <stop offset="1" stopColor={cloud ? '#91b5cf' : online ? '#f9d8a2' : '#182331'}/>
        </linearGradient>
      </defs>
      {cloud ? <>
        <ellipse cx="55" cy="67" rx="35" ry="7" fill="#7497af" opacity=".24"/>
        <path d="M27 59C1 59 2 24 26 23C33 -1 73 -3 79 26C105 24 107 59 83 59Z" fill={fill} stroke="#9ebed6"/>
        <path d="M29 24C38 2 65 6 74 21" stroke="white" strokeWidth="3" strokeLinecap="round"/>
        <path d="M39 43L53 35L67 43V58L53 66L39 58Z" fill="#77a8c5" stroke="#f1fcff"/>
        <path d="M39 43L53 51L67 43L53 35Z" fill="#e8fcff"/><path d="M53 51L67 43V58L53 66Z" fill="#427a9f"/>
        <circle cx="60" cy="54" r="2" fill="#ffe9a3"/>
      </> : <>
        <rect x="14" y="8" width="80" height="52" rx="5" fill="#475666" stroke="#8394a3"/>
        <rect x="17" y="11" width="74" height="46" rx="3" fill={fill}/>
        {online && <><circle cx="72" cy="29" r="7" fill="#fff3cb"/>
          <path d="M17 47Q30 39 57 46T91 44V57H17" fill="#638999"/>
          <path d="M17 54Q34 56 65 49L91 46V57H17" fill="#36556a"/></>}
        <path d="M14 60H94L105 73Q104 77 99 77H9Q4 77 3 73Z" fill="#9faeb8"/>
        <path d="M14 60H94L105 73H3Z" fill="#d1dce0"/>
        <path d="M20 61H88L92 67H16Z" fill="#657888"/><rect x="43" y="68" width="22" height="4" rx="1" fill="#a6b7c3"/>
      </>}
    </svg>
  </span>;
}

const androidFile = 'CatsCo-Qingjian-45.apk';
const androidSize = 41840479;

function AndroidPackage() {
  // The QR and the link always refer to the same local public asset. Never
  // include the current page's query string, session or invitation details.
  const url = new URL('/downloads/' + androidFile, window.location.origin).href;
  const onAndroid = /Android/i.test(navigator.userAgent);
  const [status, setStatus] = useState('checking');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      setStatus('unavailable');
    }, 10000);
    async function check() {
      try {
        const res = await fetch(url, {
          method: 'HEAD', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
        });
        const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        const size = res.headers.get('content-length');
        const isPackage = res.ok && ['application/vnd.android.package-archive', 'application/octet-stream'].includes(type)
          && (size == null || Number(size) === androidSize);
        if (!controller.signal.aborted) setStatus(isPackage ? 'ready' : 'unavailable');
      } catch {
        if (!controller.signal.aborted) setStatus('unavailable');
      } finally {
        clearTimeout(timer);
      }
    }
    check();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [attempt, url]);

  return <div className="q-android">
    <div className="q-android-copy">
      <b><TideCat size={32}/>晴间手机版</b>
      <small>Android 8.0 及以上 · 内测 45 · 39.9 MB</small>
      {status === 'ready' ? <>
        <span>{onAndroid ? '下载后打开安装包，按提示确认安装。' : '用安卓手机扫码下载，打开安装包即可安装。'}</span>
        <a href={url} download={androidFile} referrerPolicy="no-referrer"><Download size={15} aria-hidden="true"/>下载安卓安装包</a>
      </> : status === 'checking' ? <span role="status">正在检查下载地址…</span> : <>
        <span role="status">安装包暂时无法下载。</span>
        <button type="button" onClick={() => { setStatus('checking'); retry(n => n + 1); }}>重新检查</button>
      </>}
    </div>
    {status === 'ready' && !onAndroid && <QRCode value={url} size={147}/>}
  </div>;
}

export function AndroidPass({ compact = false }) {
  const [open, setOpen] = useState(false);
  if (compact) return <div className="q-android-toggle">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Smartphone size={16} aria-hidden="true"/>下载手机版<ChevronRight size={15} aria-hidden="true"/>
    </button>
    {open && <AndroidPackage/>}
  </div>;
  return <AndroidPackage/>;
}

export function TideDevices({user, sample, edit, connect, upgrade, accountPicker}) {
  const visuals = useJournal(journalKey(user));
  const {names} = useDeviceAliases(user.uid,!sample);
  const [devices, set] = useState(null);
  const [error, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [detail, select] = useState(null);
  useEffect(() => {
    if (sample) return;
    let active = true;
    api.getDevices().then(res => { if (active) set(res.devices || []); })
      .catch(() => { if (active) fail(true); });
    return () => { active = false; };
  }, [attempt, sample]);
  const list = sample || devices;
  return <div className="tide-hardware">
    <div className="tide-id" data-custom={!!visuals.images?.identity || undefined} style={pictureStyle(visuals,"identity")}>
      <Avatar name={user.display_name || user.username} src={user.avatar_url} size={60} identityFallback/>
      <div><strong>{user.display_name || user.username}</strong><small>UID　{user.uid}</small>
        {accountPicker && <AccountTaskCounts key={user.uid} account={user} owner={user.uid} activity={accountPicker.activity}/>}
      </div>
      <button onClick={edit}>编辑资料 <ArrowUpRight size={14}/></button>
    </div>
    {accountPicker && <TideQuickAccounts key={user.uid} {...accountPicker}/>}
    <header><strong>我的设备</strong>{sample && <small>本地示例</small>}
      {!sample && <button onClick={connect}><Plus size={15}/> 连接与管理</button>}</header>
    {!sample && <AndroidPass/>}
    {error ? <button onClick={() => { fail(false); retry(attempt+1); }}>未能读取设备，重新加载</button>
      : !list ? <p>正在读取设备…</p> : !list.length ? <p>还没有连接设备。</p> : list.map(d => {
        const cloud = deviceRuntimeRole(d) === 'server';
        const expanded = detail === d.deviceId;
        return <section key={d.deviceId}>
          <button className="tide-machine-row" aria-expanded={expanded} onClick={() => select(expanded ? null : d.deviceId)}>
            <DeviceObject cloud={cloud} online={!!(d.routable || d.routeConnected)}/>
            <span>{names[d.deviceId] || (cloud && names.$cloud) || d.displayName || d.deviceId}<small>{cloud ? '云端运行环境' : deviceRuntimeRole(d) === 'desktop' ? '本地电脑' : '其他设备'}</small></span>
            <small>{deviceStatusLabel(d)}</small><ChevronRight size={16}/>
          </button>
          <TideFold open={expanded}><div className="tide-detail">
            <span>{d.description || d.deviceId}</span>
            {!sample && <button onClick={cloud ? upgrade : connect}>{cloud ? '管理云端实例' : '管理本机与解绑'} <ArrowUpRight size={14}/></button>}
          </div></TideFold>
        </section>;
      })}
    <p><ShieldCheck size={15}/> {sample ? '预览环境不连接或解绑真实设备。' : '设备共享仅在已授权的群组中生效。'}</p>
  </div>;
}

export function TideStudio({ home, record, status, edit, preview, sections = {}, page, onPage }) {
  const [localPage, changePage] = useState('作品管理');
  const view = page ?? localPage;
  const choose = onPage || changePage;
  const [includeDrafts, toggle] = useState(false);
  const records = record?.log.filter(item => includeDrafts || item.action !== '保存草稿') || [];
  const next = {draft:'继续编辑',pending:'查看进度',returned:'按意见修改',published:'查看上架信息',offline:'重新投稿'}[record?.status];
  return <main className="tide-studio">
    <header><div><small>CREATOR STUDIO</small><h1>创作空间</h1></div>
      <button onClick={() => home.onLibrary('apps')}><ArrowLeft size={15}/>返回造物库</button></header>
    <PaperTabs items={['作品管理','投稿记录',...Object.keys(sections)]} current={view} choose={choose} label="创作空间"/>
    <div key={view} className="tp-page">
    {record ? <>

      {sections[view] || (view === '作品管理' ? <article>
        <button type="button" className="tp-cover" onClick={preview} aria-label="打开作品预览">
          {record.form.cover ? <img alt="" src={record.form.cover}/> : <SunsetPrint/>}
          <span><Play size={16} fill="currentColor"/>试用</span>
        </button>
        <div className="tp-copy"><small>我的造物　 /　 {record.form.category}</small><h2>{record.form.title || '未命名作品'}</h2>
          <p>{record.form.description}</p>
          {record.status==='returned' && <p>退回原因　{record.log.find(e=>e.action==='退回修改')?.note}</p>}
          <p><small>v{record.form.version}　·　{record.status==='published'?'公开展示':'仅自己可见'}{record.log.length?'　·　最近更新 '+new Date(record.log[0].at).toLocaleDateString():''}</small></p>
          <button onClick={edit}>{next} <ArrowUpRight size={15}/></button>
          <button className="tide-try" onClick={preview}>试用作品</button>
        </div><em data-state={record.status}>{status}</em>
      </article> : <div className="tide-history">
        <h2>{record.form.title || '未命名作品'}　<small>{status}</small></h2>
        <label><input type="checkbox" checked={includeDrafts} onChange={e=>toggle(e.target.checked)}/> 包含草稿保存记录</label>
        {records.length ? records.map((item,i) => <div className="tide-ledger" key={i}>
          <time>{new Date(item.at).toLocaleString()}</time><b>{item.action}</b>
          {item.note && <p>{item.note}</p>}</div>) : <p>还没有投稿记录。保存草稿不会发起审核。</p>}
        <button onClick={edit}>{next} <ArrowUpRight size={15}/></button>
      </div>)}
    </> : <p>造物投稿服务尚未接通，暂时无法读取作品和审核记录。</p>}
    </div>
    <footer>
      <button onClick={home.onVault}><i><FolderOpen size={22}/></i>个人仓库 <ArrowUpRight size={15}/></button>
      <button onClick={()=>home.onLibrary('skillhub')}><i><Stamp size={21}/></i>我的技能 <ArrowUpRight size={15}/></button>
      {record && <small>本地模拟 · 投稿记录仅保存在此浏览器</small>}
    </footer>
  </main>;
}

import { previewStorage } from './tide-storage';
import Gallery, {key as galleryKey,read as readGallery} from './exhibits/gallery';
import { StudioVersions, StudioStats } from './tide-reports';
import { TideSky } from '../widgets/tide-sky';
import { TideStudio } from '../widgets/tide-objects';
import TideHome from '../widgets/tide-home';
import LabSkills from './tide-skills';
import { TideCat } from '../widgets/tide-cat';
import React, { useState } from 'react';
import { ArrowLeft, ArrowUpRight, ImagePlus, Sparkles } from 'lucide-react';
import { Artwork, RunningWork } from './tide-art';
import { commitLab, makeCover, readLab, roles } from './tide-service';
import './tide-lab.css';
import './tide-desk.css';

const labels = { draft: '草稿', pending: '待审核', published: '已上架', returned: '已退回', offline: '已下架' };

function Card({ item, open }) {
  return <button type="button" className="tl-card" onClick={() => open(item)}>
    <div className="tl-print">{item.cover ? <img src={item.cover} alt=""/> : <Artwork id={item.id}/>}</div>
    <strong>{item.title || '未命名'} <ArrowUpRight size={18}/></strong>
    <small>{item.author}　/　{item.category}</small>
    <p>{item.description}</p>
  </button>;
}

export default function TideLab({ view, homeProps, onHome }) {
  const [record, setRecord] = useState(readLab);
  const [role, setRole] = useState('author');
  const [tab, setTab] = useState(view === 'tide-studio' ? '创作空间' : view === 'tide-profile' ? '主页' : view === 'skillhub' ? '技能库' : homeProps.tideEntry === 'submission' ? '我的投稿' : '展厅');
  const [studioPage, setStudioPage] = useState('作品管理');
  const [section, setSection] = useState('作品');
  const [query, search] = useState('');
  const [work, open] = useState(null);
  const [visitor, preview] = useState(false);
  const [form, setForm] = useState(record.form);
  const [note, setNote] = useState('');
  const [msg, notify] = useState('');
  const [busy, setBusy] = useState(false);
  const staff = role === 'reviewer' || role === 'admin';
  const author = role === 'author';
  const live = record.status === 'published';
  const pending = record.status === 'pending';
  const canEdit = author ? !pending && !live : staff && (pending || live);
  const tabs = ['展厅', '全部作品', '技能库', ...(staff ? ['策展室'] : [])];
  const browsing = !work && ['展厅','全部作品'].includes(tab);
  const dirty = JSON.stringify(form) !== JSON.stringify(record.form) || !!note;
  function switchRole(value) {
    if (dirty && !window.confirm('切换身份会放弃未保存的修改，继续吗？')) return;
    setRole(value);
    setForm(record.form);
    setNote('');
    open(null);
    notify('');
    setTab(value === 'visitor' ? '全部作品' : value === 'author' ? '我的投稿' : '策展室');
  }
  function save(action) {
    try {
      const next = commitLab(record.revision, role, action, form, note);
      setRecord(next);
      setForm(next.form);
      setNote('');
      notify('已在本机' + next.log[0].action);
    } catch (error) { notify(error.message); }
  }
  function field(name) {
    return { value: form[name] || '', onChange: e => setForm({ ...form, [name]: e.target.value }) };
  }
  async function upload(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const cover = await makeCover(file);
      setForm(current => ({ ...current, cover }));
      notify('已更新预览，请保存或提交。');
    } catch { notify('封面读取失败，请选择 8 MB 内有效的 JPG、PNG 或 WebP。'); }
    finally { setBusy(false); }
  }
  function countUse() {
    const data = readGallery();
    const now = new Date();
    const day = [now.getFullYear(),now.getMonth()+1,now.getDate()].join('-');
    const days = data.mineDays || {};
    previewStorage.setItem(galleryKey,JSON.stringify({...data,mine:(data.mine||0)+1,
      mineDays:{...days,[day]:(days[day]||0)+1}}));
  }
  const editing = tab === '我的投稿' || tab === '策展室';
  if (view === 'tide-studio' && tab === '创作空间' && !work) return <TideStudio home={homeProps} record={record} page={studioPage} onPage={setStudioPage}
    status={labels[record.status]} edit={() => setTab('我的投稿')} preview={()=>open(record.form)}
    sections={{
      '作品数据':<StudioStats data={readGallery()} live={live} preview={()=>open(record.form)}/>,
      '文案版本':<StudioVersions record={record} restore={fields=>{
        setForm({...record.form,...fields,consent:false});setTab('我的投稿');
        notify('已载入旧文案，请检查封面并重新确认授权。尚未保存。');
      }}/>
    }}/>;
  if (tab === '主页' && !work) return <TideHome {...homeProps} visitorView={visitor} onPreview={preview} record={record} onOpen={open}
    onSubmit={()=>homeProps.onTideEntry('submission')} section={section} choose={setSection}>
    {section === '我的技能' && <div className="tl tj-inline"><LabSkills embedded mineFirst onIdea={homeProps.onIdea}/></div>}
    {section === '个人仓库' && <div className="tj-vault">{homeProps.vault}</div>}
    {section === '我的收藏' && <div className="tl tj-inline"><Gallery embedded initialCategory="已收藏" hall={false}
      query="" search={()=>{}} all={()=>homeProps.onLibrary('apps')} published={live ? record.form : null} open={open} onIdea={homeProps.onIdea}/></div>}
  </TideHome>;
  const checks = [['基本信息',form.title?.trim() && form.description?.trim() && form.category],
    ['标签与说明',form.tags?.trim() && form.instructions?.trim()],['作品封面',form.cover],['公开授权',form.consent]];
  const completed = checks.filter(([,ok])=>ok).length;
  const feedback = record.log.find(entry=>entry.action==='退回修改')?.note;
  const history = <>
            {record.log.length > 0 && <h2>操作记录</h2>}
            {record.log.map((entry, i) => <div className="td-event" key={i}><time>{new Date(entry.at).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>
              <span>{roles[entry.role]} · {entry.action}{entry.note && <p>{entry.note}</p>}</span></div>)}
  </>;
  function goHome() {
    if (dirty && !window.confirm('放弃未保存的修改？')) return;
    if (view !== 'tide-profile') return onHome();
    setForm(record.form); setNote(''); notify(''); setRole('author'); open(null); setTab('主页');
  }
  return <main className="tl" data-gallery="true" aria-label="本地造物库">
    <header>
      <nav><strong className="tc-logo"><TideCat size={30}/>造物库</strong>{view === 'tide-studio' && <button onClick={() => { if (!dirty || window.confirm('放弃未保存的修改？')) { setRole('author'); setForm(record.form); setNote(''); open(null); setTab('创作空间'); } }}>创作空间</button>}{tabs.map(name => <button key={name} aria-pressed={name === tab && !work}
        onClick={() => {
          if (dirty && name !== tab && !window.confirm('放弃未保存的修改？')) return;
          if (name !== tab) { setForm(record.form); setNote(''); }
          search(''); setTab(name); open(null); notify('');
        }}>{name === '全部作品' ? '全部造物' : name}</button>)}<button onClick={goHome}>我的主页</button></nav>
      {browsing && <div className="tc-tools">
        <input type="search" aria-label="搜索作品或作者" placeholder="搜索作品或作者" value={query} onChange={e => search(e.target.value)}/>
        <TideSky scene={homeProps.tide[0]} onChange={homeProps.tide[1]}/>
        {author && <button className="tl-pill" onClick={() => setTab('我的投稿')}>{pending ? '审核中 · 查看进度' : live ? '已上架 · 查看记录' : record.status === 'returned' ? '退回待修改' : record.revision ? '继续投稿' : '＋ 发布造物'}</button>}
      </div>}

    </header>
    <div className="tl-content" key={work?.id || (browsing ? 'gallery' : tab)}>
      {work ? <>
        <button className="tl-pill" onClick={() => open(null)}><ArrowLeft size={16}/>返回{tab === '主页' ? '我的主页' : view === 'personal-home' ? '个人仓库' : tab === '我的投稿' ? '投稿详情' : tab === '全部作品' ? '全部造物' : tab}</button>
        <div className="tl-grid">
          <RunningWork work={work} onUse={live && work.id===record.form.id && tab!=='我的投稿' && tab!=='创作空间' && tab!=='策展室' ? countUse : undefined}/>
          <div><small>{work.author}　/　{work.category}</small><h1>{work.title}</h1>
            <p>{work.description}</p><p>{work.instructions}</p><small>{work.tags}</small></div>
        </div>
      </> : tab === '技能库' ? <LabSkills onIdea={homeProps.onIdea} mineFirst={view === 'skillhub'}/> : !editing ? <Gallery hall={tab === '展厅'} query={query} search={search} all={() => setTab('全部作品')}
        published={live ? record.form : null} open={open} onIdea={homeProps.onIdea}/> : staff && !pending && !live ? <><h1>暂时没有待审作品</h1><p>切换到创作者，提交「暮色来信」后再来查看。</p></> :
      <section className="td">
        <div className="ts-intro"><div><small>{author?'SUBMISSIONS':'CURATION'}　 /　 个人仓库　 ·　 v{form.version}</small>
          <h1>{author ? pending || live ? '投稿进度' : '发布造物' : '策展室'}</h1>
          <p>{live?'作品已在本地展厅上架，可在全部造物中找到。':pending?(staff?'请核对封面和展示信息，试用作品后再决定是否上架。':'正在等待审核，撤回后可以继续编辑。'):'补齐展示信息，确认授权后再送审。保存草稿不会公开作品。'}</p></div>
          <span className="td-status" data-live={live}>{labels[record.status]}{dirty?' · 未保存':''}</span>
        </div>
        {author && record.status === 'returned' && <p className="td-return">退回原因　{feedback}</p>}
        {author && (pending || live) ? <div className="td-receipt">
          <Card item={record.form} open={open}/>
          <div><h2>{pending?'已收到你的投稿':'已在全部造物展示'}</h2>
            <small>版本 {form.version}　 /　 已授权托管及公开展示</small>
            <details><summary>查看投稿信息</summary><p>{form.tags}</p><p>{form.instructions}</p></details>
            <div className="tl-actions">{pending ?
              <button onClick={()=>save('withdraw')}>撤回投稿</button> :
              <button className="primary" onClick={()=>setTab('全部作品')}>查看全部造物 <ArrowUpRight size={15}/></button>}
              <button onClick={()=>open(record.form)}>打开作品</button></div>
            <small>仅在本机模拟，未向服务器提交。</small><p role="status">{msg}</p>{history}</div>
        </div> : <>
        <div className="td-progress" aria-label={'已完成'+completed+'项，共4项'}>{checks.map(([name,ok],i)=>
          <button key={name} disabled={!canEdit} data-ok={!!ok} onClick={()=>{
            const missingDetail = i===0 ? form.title?.trim() && !form.description?.trim() :
              i===1 && form.tags?.trim() && !form.instructions?.trim();
            const el=document.getElementById('td-'+i+(missingDetail?'-detail':''));
            el?.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});el?.focus({preventScroll:true});
          }}>{ok?'✓':'0'+(i+1)}　{name}</button>)}</div>
        <div className="tl-grid">
          <div>
            <fieldset disabled={!canEdit || busy}>
              <label>展示名称<input id="td-0" placeholder="给作品取个名字" maxLength={40} {...field('title')}/></label>
              <label>一句话介绍<textarea id="td-0-detail" maxLength={110} {...field('description')}/></label>
              <div className="td-pair"><label>分类<select {...field('category')}>{['生活','设计','工具','教育'].map(c => <option key={c}>{c}</option>)}</select></label>
              <label>标签<input id="td-1" maxLength={64} placeholder="用逗号分隔" {...field('tags')}/></label></div>
              <label>使用说明<textarea id="td-1-detail" placeholder="第一次打开时，可以从哪里开始？" maxLength={300} {...field('instructions')}/></label>
              {author && <button className="tl-pill" onClick={() => setForm({
                ...form, tags: form.tags || '信笺，晚霞，插画', instructions: form.instructions || '拖动日落位置，写一句话，生成你的海上信笺。',
              })}><Sparkles size={15}/>示例补全空白字段</button>}
              <label className="tl-file"><ImagePlus size={19}/>{form.cover ? '更换封面' : '上传封面（必填）'}
                <input id="td-2" type="file" aria-label="作品封面" accept="image/jpeg,image/png,image/webp" onChange={upload}/></label>
              {author && <label className="tl-check"><input id="td-3" type="checkbox" checked={!!form.consent}
                onChange={e => setForm({...form, consent:e.target.checked})}/>确认有权提交此版本，允许托管并公开展示</label>}
            </fieldset>
            {staff && pending && <label>审核意见<textarea maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder="退回时请写明原因"/></label>}
            <div className="tl-actions" aria-busy={busy}>
              {author && canEdit && <><button disabled={busy} onClick={() => save('save')}>保存草稿</button><button className="primary" disabled={busy} onClick={() => save('submit')}>提交审核</button></>}
              {staff && <button disabled={busy} onClick={() => save('revise')}>保存展示信息</button>}
              {staff && pending && <><button disabled={busy} onClick={() => save('return')}>退回修改</button><button disabled={busy} className="primary" onClick={() => save('approve')}>模拟通过并上架</button></>}
              {role === 'admin' && live && <button disabled={busy} onClick={() => save('remove')}>下架</button>}
            </div>
            <p role="status">{msg}</p>
            <small>本地演示 · 封面和记录仅保存在此浏览器，不上传代码或真实发布。</small>
          </div>
          <aside>
            <h2>上架预览</h2>
            <Card item={form} open={open}/>
            <small>{form.cover?'点击试用 · 封面按 12:7 居中裁切':'示意图仅供试用，投稿前请上传封面'}</small>
            {history}
          </aside>
        </div></>}
      </section>}
    </div>
  </main>;
}

import React, {useState} from 'react';
import { ArrowDownToLine, RotateCcw } from 'lucide-react';
import { copyFields } from './tide-service';
import { datesBefore, models, sampleLedger, summarize } from './tide-report-data';
import './tide-reports.css';

function Bars({days, values, unit, selected, select}) {
  const max = Math.max(1,...values);
  return <div className="tr-bars">
    {days.map((day,i)=><button key={day.key} aria-label={day.label+'，'+values[i]+unit}
      aria-pressed={selected===i} onClick={()=>select(i)}>
      <b>{values[i]}</b>
      <i style={{height:Math.max(3,values[i]/max*88)+'px','--order':i}}/>
      <small>{i===days.length-1?'今天':day.label}</small>
    </button>)}
  </div>;
}

function exportCSV(rows) {
  const url = URL.createObjectURL(new Blob(['\uFEFF日期,时间,模型,任务,调用次数,点数\r\n',
    rows.map(r=>[r.key,r.time,r.model,r.task,r.calls,r.points].join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.download='示例用量-'+rows[0].key+'.csv';
  link.href=url;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),3000);
}

export function UsageReport() {
  const [today] = useState(()=>new Date());
  const [model, filter] = useState('全部模型');
  const [day, select] = useState(6);
  const [metric, choose] = useState('points');
  const days = datesBefore(today,7);
  const rows = sampleLedger(today).filter(r=>model==='全部模型'||r.model===model);
  const daily = days.map(d=>rows.filter(r=>r.key===d.key));
  const totals = summarize(rows);
  return <div className="tr-report">
    <div className="tr-head">
      <div><small>近七日 · 共 {totals.calls} 次调用</small><h2>{totals.points} 点</h2></div>
      <select aria-label="按模型筛选" value={model} onChange={e=>filter(e.target.value)}>
        {['全部模型',...models].map(m=><option key={m}>{m}</option>)}</select>
      <button onClick={()=>exportCSV(rows)}><ArrowDownToLine size={15}/>导出七日明细</button>
    </div>
    <div className="tr-choice">{['points','calls'].map((key,i)=><button key={key}
      aria-pressed={key===metric} onClick={()=>choose(key)}>{i?'调用次数':'消耗点数'}</button>)}</div>
    <Bars days={days} values={daily.map(items=>summarize(items)[metric])} selected={day}
      select={select} unit={metric==='points'?'点':'次'}/>
    <div aria-live="polite" className="tp-details" key={day+model}><small>{days[day].label}　·　{summarize(daily[day]).calls} 次调用　/　{summarize(daily[day]).points} 点</small>
      {daily[day].map(row=><div className="tr-row" key={row.time}><time>{row.time}</time>
        <span>{row.task}<small>{row.model}</small></span><span>{row.calls} 次</span><b>{row.points} 点</b></div>)}</div>
    <small>自备模型不扣平台点数，服务商费用不计入此表。</small>
  </div>;
}

export function StudioStats({data,live,preview}) {
  const [day, select] = useState(6);
  const days = datesBefore(new Date(),7);
  const values = days.map(d=>data.mineDays?.[d.key] || 0);
  return <div className="tr-stats">
    <small>本机记录　 /　 仅统计公开作品成功生成的信笺，不记录文字内容。</small>
    <div className="tr-summary">
      <div><small>累计调用</small><h2>{data.mine||0} 次</h2></div>
      <div><small>近七日调用</small><h2>{values.reduce((a,b)=>a+b,0)} 次</h2></div>
      <div><small>本机收藏</small><h2>{data.saved?.includes('mine')?'已收藏':'未收藏'}</h2></div>
    </div>
    <Bars days={days} values={values} selected={day} select={select} unit="次"/>
    <p aria-live="polite">{days[day].label}　生成信笺 {values[day]} 次</p>
    <small>{live?'从造物库、主页或仓库打开已上架作品，下载信笺后会计入调用。':'作品上架后开始统计，历史数据会保留。'} 创作空间内试用不计数。</small>
    <div><button onClick={preview}>试用作品 ↗</button></div>
  </div>;
}

export function StudioVersions({record,restore}) {
  const [index, select] = useState(0);
  const versions = record.versions || [];
  const item=versions[index];
  if (!item) return <div className="tr-empty"><h2>还没有旧文案</h2>
    <p>保存修改后，这里会保留最近十次修改前的文字。封面、代码和授权不随文案恢复。</p></div>;
  const fields=Object.keys(copyFields).filter(key=>(record.form[key]||'')!==item.fields[key]);
  const locked=['pending','published'].includes(record.status);
  return <div className="tr-versions">
    <aside>{versions.map((v,i)=><button key={v.revision} aria-pressed={i===index} onClick={()=>select(i)}>
      {v.fields.title || '未命名作品'}<small>{v.at?new Date(v.at).toLocaleString():'初始文案'}</small>
    </button>)}</aside>
    <div><small>仅对比文字 · 保留最近十份，封面与代码不变</small>
      <div className="tr-diff"><b>旧文案</b><b>当前文案</b>
        {fields.map(key=><React.Fragment key={key}><small>{copyFields[key]}</small>
          <p>{item.fields[key]||'空白'}</p><p>{record.form[key]||'空白'}</p>
        </React.Fragment>)}</div>
      {!fields.length && <p>这份文案与当前内容相同。</p>}
      {locked ? <p>审核中或已上架的作品只能对比文案。</p> :
        <button disabled={!fields.length} onClick={()=>restore(item.fields)}><RotateCcw size={14}/> 载入编辑器</button>}
    </div></div>;
}

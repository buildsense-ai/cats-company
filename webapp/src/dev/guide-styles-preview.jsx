import React, { useCallback, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Laptop, RotateCcw } from 'lucide-react';
import { AppsGrid } from '../widgets/desktop-icons';
import '../views/workspace-styles';
import { MagnifierTour } from './first-visit-settings';
import './guide-styles-preview.css';

const finishes = [
  ['jade', '青玉釉', '推荐整套使用。绿色釉面和放大镜同色，底部暗边让气泡显得圆润。'],
  ['leaf', '树荫', '当前新手引导使用这款。右上角的淡淡叶影给文字和按钮留出了空间。'],
  ['mint', '薄荷软糖', '适合小巴打招呼。厚边和柔光最活泼，在权限提示里会显得太甜。'],
  ['glass', '深蓝磨砂', '适合应用预览。深色底层让文字在复杂背景上也容易读，模糊效果需留意低性能设备。'],
  ['ink', '墨色绿边', '适合设备和授权。薄荷色细边能标出操作位置，镜片和按钮仍是视觉重点。'],
  ['porcelain', '白瓷', '适合浅色工作台。深绿字和白底容易扫读，在深色聊天里更抢眼。'],
  ['paper', '奶油便签', '适合任务示例。纸纹和暖底像一条随手写的建议，品牌绿色较少。'],
  ['sticker', '钴蓝贴纸', '适合第一次介绍新能力。硬投影很醒目，连续四步使用会偏重。'],
  ['plum', '葡萄绒面', '适合助手人物设定。细绒纹有温度，和绿色工作台的联系较弱。'],
  ['clay', '赤陶压纹', '适合创作类示例。暖陶色和边缘压纹有手作感，放在设备授权里容易像提醒。'],
];

const previewAgentName = '小巴';

function Preview() {
  const [finish, setFinish] = useState('leaf');
  const [light, setLight] = useState(false);
  const [step, setStep] = useState('welcome');
  const [run, setRun] = useState(0);
  const [draft, setDraft] = useState('');
  const [settings, setSettings] = useState(null);
  const [library, setLibrary] = useState(null);
  const [device, setDevice] = useState(null);
  const dismiss = useCallback(() => setStep(null), []);
  useLayoutEffect(() => {
    document.documentElement.dataset.guideFinish = finish;
    return () => { delete document.documentElement.dataset.guideFinish; };
  }, [finish]);
  function replay() { setStep('welcome'); setDraft(''); setRun(n => n + 1); }

  return <main className="cc-guide-studio" data-light={light || undefined}>
    <header><h1>气泡方案</h1><div className="cc-studio-actions"><button type="button" aria-pressed={light} onClick={() => setLight(!light)}>浅色背景</button>
      <button type="button" onClick={replay}><RotateCcw size={15} />重播引导</button></div></header>
    <div className="cc-finish-options" role="group" aria-label="选择气泡外观">
      {finishes.map(([id, name], index) => <button type="button" key={id} aria-pressed={finish === id}
        onClick={() => setFinish(id)}><i data-guide-finish={id} aria-hidden="true" /><span>{index + 1} · {name}</span></button>)}
    </div>
    <label className="cc-finish-mobile">选择方案<select value={finish} onChange={e => setFinish(e.target.value)}>
      {finishes.map(([id, name], index) => <option key={id} value={id}>{index + 1} · {name}</option>)}
    </select></label>
    <p className="cc-finish-note" aria-live="polite">{finishes.find(([id]) => id === finish)[2]}</p>
    <section className="cc-empty-task cc-guide-stage" aria-label="引导动效预览">
      <nav className="cc-guide-stage-tools cc-guide-stage-sidebar" aria-label="工作台功能栏">
        <button type="button" ref={setLibrary} onClick={() => window.location.assign('/guide-preview/skills')}>
          <AppsGrid size={17} aria-hidden="true" />应用与能力
        </button>
      </nav>
      <div className="cc-guide-stage-tools cc-guide-stage-device">
        <button type="button" ref={setDevice} aria-label="电脑" onClick={() => window.location.assign('/guide-preview/devices')}>
          <Laptop size={17} aria-hidden="true" />
        </button>
      </div>
      <div className="cc-empty-task-heading"><span className="cc-new-task-agent-option is-selected"><strong className="cc-new-task-agent-option-name">{previewAgentName}</strong></span></div>
      <div className="cc-guide-stage-tools">
        <button type="button" ref={setSettings} onClick={() => window.location.assign('/daily-notes-preview.html?section=persona')}>调整{previewAgentName}的回复方式</button>
      </div>
      <div className="cc-empty-composer-wrap"><textarea aria-label="任务草稿" className="v3-composer-input" placeholder="说说你想做什么"
        rows={1} value={draft} onChange={e => { dismiss(); setDraft(e.target.value); }} /></div>
    </section>
    {step && settings && library && device && <MagnifierTour key={run} step={step} agentName={previewAgentName} trigger={settings} libraryTrigger={library} deviceTrigger={device}
      onStep={setStep} onDismiss={dismiss} onUseExample={setDraft} />}
  </main>;
}

export function mountGuideStyles() {
  document.title = '气泡方案 · CatsCo';
  createRoot(document.getElementById('root')).render(<Preview />);
}

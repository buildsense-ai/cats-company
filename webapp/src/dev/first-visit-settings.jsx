import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Cat, Folders, Presentation } from 'lucide-react';
import AgentSystemPromptCard from '../widgets/agent-system-prompt-card';
import { centeredLoupe, GuideLoupe, placeGuideBubble } from '../widgets/guide-loupe';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import { taskAgentName } from '../utils/empty-task-greeting';
import { firstVisitTourStorageKey } from '../utils/workspace-onboarding';
import './first-visit.css';

const firstTasks = [
  { prompt: '帮我做一份 5 页的工作汇报 PPT。', Icon: Presentation },
  { prompt: '帮我整理电脑桌面，先看看文件怎么分类。', Icon: Folders },
];

const tourSteps = {
  welcome: { next: 'settings' },
  settings: { title: '你可以在这里设置我的回复方式。', next: 'library' },
  library: { title: '从这里给我添加能力。', next: 'device' },
  device: { title: '连接本机后，我也能帮你整理桌面。', next: 'personal-home' },
  'personal-home': { title: '你可以在工作台找到会话里的图片、文件和你创建的应用。', next: 'input' },
  input: { title: '想让我帮你做什么？' },
};

export function MagnifierTour({ agentName, trigger, settingsPending, libraryTrigger, deviceTrigger, homeTrigger, step, onStep, onDismiss, onUseExample }) {
  const card = useRef(null);
  const lastStep = useRef(step);
  const transition = useRef(null);
  const [geometry, setGeometry] = useState(null);
  const next = step === 'device' && !homeTrigger ? 'input' : tourSteps[step].next;
  const welcomeTitle = agentName ? `欢迎来到 CatsCo，我是${agentName}！` : '欢迎来到 CatsCo！';
  const title = step === 'welcome' ? welcomeTitle : tourSteps[step].title;
  const action = {
    settings: { label: '去设置', target: trigger },
    library: { label: '逛能力库', target: libraryTrigger },
    device: { label: '查看设备', target: deviceTrigger },
    'personal-home': { label: '打开工作台', target: homeTrigger },
  }[step];

  useLayoutEffect(() => {
    const workspace = trigger.closest('.cc-empty-task');
    const input = workspace?.querySelector('.v3-composer-input');
    const composer = input?.closest('.cc-empty-composer-wrap');
    const heading = workspace?.querySelector('.cc-empty-task-heading');
    if (!composer || !heading) { onDismiss(); return; }
    const metrics = document.createElement('canvas').getContext('2d');

    const measure = (travel = false) => {
      const panel = card.current;
      const targets = {
        welcome: workspace.querySelector('.cc-new-task-agent-option.is-selected .cc-new-task-agent-option-name') || heading,
        settings: trigger, library: libraryTrigger?.querySelector('svg') || libraryTrigger,
        device: deviceTrigger?.querySelector('svg') || deviceTrigger,
        'personal-home': homeTrigger?.querySelector('svg') || homeTrigger,
        input,
      };
      const target = targets[step];
      if (!target) return;
      const targetRect = target.getBoundingClientRect();

      let cx = targetRect.left + targetRect.width / 2;
      let cy = targetRect.top + targetRect.height / 2;
      let textWidth = 0;
      if (step === 'input' && metrics && input.placeholder) {
        const style = getComputedStyle(input);
        metrics.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const textStart = input.clientLeft + parseFloat(style.paddingLeft);
        textWidth = Math.min(metrics.measureText(input.placeholder).width, input.clientWidth - textStart - parseFloat(style.paddingRight));
        cx = targetRect.left + textStart + textWidth / 2;
        cy = targetRect.top + input.clientTop + parseFloat(style.paddingTop) + (parseFloat(style.lineHeight) || parseFloat(style.fontSize)) / 2;
      } else if (step !== 'input' && !(target instanceof SVGElement)) {
        const range = document.createRange();
        range.selectNodeContents(target);
        const label = range.getBoundingClientRect();
        if (label.width) {
          textWidth = label.width;
          cx = label.left + label.width / 2;
          cy = label.top + label.height / 2;
        }
      }
      if (innerWidth <= 768) {
        // The drawer slides in while the tour travels. Aim at its resting position.
        const drawer = target.closest('#catsco-function-sidebar');
        const main = target.closest('.v3-main');
        if (drawer) cx -= drawer.getBoundingClientRect().left;
        else if (main) {
          const transform = getComputedStyle(main).transform;
          if (transform !== 'none') cx -= new DOMMatrixReadOnly(transform).m41;
        }
      }
      const lens = centeredLoupe(cx, cy, textWidth);
      const keepVisible = [];
      const sidebarButton = step === 'library' ? libraryTrigger : step === 'personal-home' ? homeTrigger : null;
      if (sidebarButton) {
        const row = sidebarButton.getBoundingClientRect();
        const offset = cx - (targetRect.left + targetRect.width / 2);
        keepVisible.push({ top: row.top, bottom: row.bottom, left: row.left + offset, right: row.right + offset });
      }
      const bubble = placeGuideBubble(lens, panel.offsetWidth, panel.offsetHeight, innerWidth, innerHeight, keepVisible);
      setGeometry(previous => previous?.step === step && previous.x === lens.x && previous.y === lens.y &&
        previous.width === lens.width && previous.size === lens.size && previous.bubble.left === bubble.left &&
        previous.bubble.top === bubble.top && previous.bubble.side === bubble.side && previous.bubble.arrow === bubble.arrow
        ? previous : { ...lens, bubble, step, travel });
    };
    const changed = lastStep.current !== step;
    measure(changed);
    lastStep.current = step;
    if (changed && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const reveal = card.current.animate([
        { opacity: 0, translate: '0 5px', offset: 0 },
        { opacity: 0, translate: '0 5px', offset: 0.52 },
        { opacity: 0.88, translate: '0 1px', offset: 0.85 },
        { opacity: 1, translate: '0 0' },
      ], { duration: 540, easing: 'linear' });
      transition.current = reveal;
      reveal.onfinish = () => { if (transition.current === reveal) transition.current = null; };
    }
    const track = () => measure();
    const observer = new ResizeObserver(track);
    [workspace, composer, heading, input, trigger, libraryTrigger, deviceTrigger, homeTrigger, card.current].filter(Boolean).forEach(el => observer.observe(el));
    window.addEventListener('scroll', track, true);
    window.addEventListener('resize', track);
    return () => {
      transition.current?.cancel();
      transition.current = null;
      observer.disconnect();
      window.removeEventListener('scroll', track, true);
      window.removeEventListener('resize', track);
    };
  }, [agentName, trigger, libraryTrigger, deviceTrigger, homeTrigger, step, onDismiss]);

  function advanceGuide() {
    if (transition.current) return;
    if (!next) { beginTask(); return; }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { onStep(next); return; }
    const leave = card.current.animate([
      { opacity: 1, translate: '0 0' },
      { opacity: 0.8, translate: '0 1px', offset: 0.38 },
      { opacity: 0, translate: '0 4px' },
    ], { duration: 150, fill: 'forwards', easing: 'ease-in' });
    transition.current = leave;
    leave.onfinish = () => { if (transition.current === leave) onStep(next); };
  }

  const close = () => {
    onDismiss();
    trigger.focus({preventScroll: true});
  };
  const open = element => {
    element.focus({preventScroll: true});
    element.click();
  };
  const beginTask = prompt => {
    const input = trigger.closest('.cc-empty-task').querySelector('.v3-composer-input');
    if (prompt && !input.value) onUseExample(prompt);
    onDismiss();
    input.focus();
  };
  return createPortal(<>
    <GuideLoupe geometry={geometry} step={step} moving={geometry?.travel === true} />
    <div ref={card} className="cc-tour-caption" role="region" aria-label="新用户引导"
      data-stop={step} data-side={geometry?.bubble.side}
      style={{visibility: geometry ? 'visible' : 'hidden', left: geometry?.bubble.left, top: geometry?.bubble.top,
        '--cc-guide-arrow': (geometry?.bubble.arrow || 0) + 'px'}}>
      <div className="cc-tour-copy" aria-live="polite" aria-atomic="true">
        {step === 'welcome' && <Cat className="cc-tour-greeting-cat" size={21} aria-hidden="true" />}
        <strong>{title}</strong>
      </div>
      {step === 'input' && <div className="cc-tour-examples">
          {firstTasks.map(({ prompt, Icon }) => <button key={prompt} type="button" onClick={() => beginTask(prompt)}>
            <Icon size={15} aria-hidden="true" /><span>{prompt}</span>
          </button>)}
        </div>}
      <div className="cc-tour-links">
        <button type="button" onClick={close}>跳过引导</button>
        {action?.target && <button type="button" disabled={step === 'settings' && settingsPending} onClick={() => open(action.target)}>{action.label}</button>}
        <button type="button" className="cc-guide-primary" onClick={advanceGuide}>
          {step === 'welcome' ? '看看吧' : next ? '下一步' : '自己写任务'}<ArrowRight size={13} aria-hidden="true" /></button>
      </div>
    </div>
  </>, document.body);
}

function ReplySettingsEntry({ userId, agentName, allowHint, firstTaskStarted, disabled, editorOpen, error, onClick, onUseExample, libraryGuideTarget, personalHomeGuideTarget, deviceGuideTarget, setGuideEntry }) {
  const triggerRef = useRef(null);
  const entryRef = useRef(null);
  const storageKey = firstVisitTourStorageKey(userId);
  const [progress, setProgress] = useState(() => readStorageValue(storageKey));
  const [present, setPresent] = useState(false);
  const advance = useCallback(next => {
    writeStorageValue(storageKey, next);
    setProgress(next);
  }, [storageKey]);
  const dismiss = useCallback(() => advance('seen'), [advance]);
  const manual = progress?.startsWith('manual:');
  const paused = progress?.startsWith('paused:');
  const savedStep = (manual || paused ? progress.split(':')[1] : progress) || 'welcome';
  const step = !onClick && savedStep === 'settings' ? 'library' : savedStep;
  const eligible = allowHint && !editorOpen && !paused && Object.hasOwn(tourSteps, step)
    && (manual || (firstTaskStarted !== true && Boolean(progress)));
  const pause = useCallback(() => advance('paused:' + step), [advance, step]);
  const changeStep = next => {
    const availableStep = !onClick && next === 'settings' ? 'library' : next;
    advance(manual ? 'manual:' + availableStep : availableStep);
  };

  useLayoutEffect(() => {
    if (!eligible || !present || !['library', 'device', 'personal-home'].includes(step)) return;
    setGuideEntry(step);
    return () => setGuideEntry(null);
  }, [eligible, present, step, setGuideEntry]);

  useEffect(() => {
    const replay = () => setProgress(readStorageValue(storageKey));
    window.addEventListener('cc:first-visit-tour-requested', replay);
    return () => window.removeEventListener('cc:first-visit-tour-requested', replay);
  }, [storageKey]);

  useEffect(() => {
    if (!eligible) return;
    const workspace = entryRef.current.closest('.cc-empty-task');
    const composer = workspace?.querySelector('.cc-empty-composer-wrap');
    if (!composer) return;
    if (!manual && (composer.querySelector('textarea')?.value.trim() || composer.querySelector('.v3-composer-attachment-chip'))) {
      pause();
      return;
    }
    const interact = e => {
      if (step === 'library' && libraryGuideTarget?.contains(e.target)) return;
      if (step === 'personal-home' && personalHomeGuideTarget?.contains(e.target)) return;
      if (step === 'device' && deviceGuideTarget?.contains(e.target)) return;
      if (!e.target.closest?.('.cc-tour-caption,.cc-first-visit-settings,dialog,[aria-modal="true"],[role="menu"],[role="menuitem"]')) pause();
    };
    const keydown = e => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (document.activeElement?.closest('.cc-tour-caption')) (triggerRef.current || entryRef.current)?.focus({preventScroll: true});
        pause();
      }
    };
    document.addEventListener('pointerdown', interact, true);
    document.addEventListener('click', interact, true);
    document.addEventListener('keydown', keydown);
    composer.addEventListener('input', pause);
    return () => {
      document.removeEventListener('pointerdown', interact, true);
      document.removeEventListener('click', interact, true);
      document.removeEventListener('keydown', keydown);
      composer.removeEventListener('input', pause);
    };
  }, [eligible, manual, pause, step, libraryGuideTarget, personalHomeGuideTarget, deviceGuideTarget]);

  useEffect(() => {
    if (!eligible || present) return;
    const show = () => {
      if (!document.hidden && !document.querySelector('dialog[open], [aria-modal="true"]')) setPresent(true);
    };
    const timer = window.setTimeout(show, 480);
    document.addEventListener('visibilitychange', show);
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', show); };
  }, [eligible, present]);

  return <div ref={entryRef} tabIndex={onClick ? undefined : -1} className="cc-first-visit-settings">
    {onClick && <button ref={triggerRef} type="button" disabled={disabled} className="cc-first-visit-trigger"
      aria-haspopup="dialog" onClick={onClick}>
      {error ? '重试读取助手设定' : `调整${agentName}的回复方式`}
    </button>}
    {paused && allowHint && !editorOpen && !firstTaskStarted &&
      <button type="button" className="cc-first-visit-trigger" onClick={() => advance('manual:' + step)}>继续引导</button>}
    {eligible && present && libraryGuideTarget && personalHomeGuideTarget && deviceGuideTarget && <MagnifierTour agentName={agentName} trigger={triggerRef.current || entryRef.current} settingsPending={disabled} libraryTrigger={libraryGuideTarget} deviceTrigger={deviceGuideTarget} homeTrigger={personalHomeGuideTarget}
      step={step} onStep={changeStep} onDismiss={dismiss} onUseExample={onUseExample} />}
  </div>;
}

export default function FirstVisitSettings({ userId, agent, allowHint, onUseExample, libraryGuideTarget, personalHomeGuideTarget, deviceGuideTarget, setGuideEntry }) {
  const renderEntry = props => (
    <ReplySettingsEntry {...props} userId={userId} agentName={agent ? taskAgentName(agent) : ''} allowHint={allowHint} firstTaskStarted={props?.onClick && agent?.first_task_started}
      onUseExample={onUseExample} libraryGuideTarget={libraryGuideTarget} personalHomeGuideTarget={personalHomeGuideTarget} deviceGuideTarget={deviceGuideTarget} setGuideEntry={setGuideEntry} />
  );
  return agent?.relation === 'owner' || agent?.is_owner
    ? <AgentSystemPromptCard agent={agent} renderEntry={renderEntry} />
    : renderEntry();
}

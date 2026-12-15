import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import ChatComposer, { CHAT_COMPOSER_HINT, voiceWavePhaseSpeed } from './chat-composer';

describe('ChatComposer', () => {
	it('eases the waveform into its steady movement speed', () => {
		expect(voiceWavePhaseSpeed(100)).toBeLessThan(voiceWavePhaseSpeed(1100));
		expect(voiceWavePhaseSpeed(1100)).toBeLessThan(voiceWavePhaseSpeed(2200));
		expect(voiceWavePhaseSpeed(2200)).toBeCloseTo(1.8);
		expect(voiceWavePhaseSpeed(4400)).toBeCloseTo(1.8);
	});

	it('keeps unsupported voice input visible as a disabled control', async () => {
		await act(async () => {
			root.render(
				<ChatComposer
					value=""
					onChange={() => {}}
					onSend={() => {}}
					onVoiceFinal={() => {}}
					voiceInputAvailable={false}
				/>,
			);
		});

		const button = container.querySelector('button[aria-label="当前浏览器不支持语音输入"]');
		expect(button).not.toBeNull();
		expect(button.disabled).toBe(true);
	});

  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete window.matchMedia;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function renderComposer(extraProps = {}) {
    await act(async () => {
      root.render(
        <ChatComposer
          value=""
          placeholder="输入指令，我帮您完成"
          onChange={vi.fn()}
          onAttachmentToggle={vi.fn()}
          onSend={vi.fn()}
          {...extraProps}
        />,
      );
    });
  }

  function createTouchEvent(type, changedTouches) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'changedTouches', {
      configurable: true,
      value: changedTouches,
    });
    return event;
  }

	it('renders the shared control row and keeps the hint outside the pill', async () => {
		await renderComposer();

    const composer = container.querySelector('.v3-composer');
    const box = composer.querySelector('.v3-composer-box');
    const row = box.querySelector('.v3-composer-row');
    const hint = composer.querySelector('.v3-composer-hint');

    expect(row.querySelector('.v3-attachment-picker > button.v3-composer-plus')).not.toBeNull();
    const input = row.querySelector('textarea.v3-composer-input');
    expect(input).not.toBeNull();
    expect(input.getAttribute('data-cc-focus-group')).toBe('true');
    expect(row.querySelector('.v3-agent-picker')).toBeNull();
    expect(row.querySelector('button.v3-send')).not.toBeNull();
    expect(hint.textContent).toBe(CHAT_COMPOSER_HINT);
    expect(hint.parentElement).toBe(composer);
		expect(box.contains(hint)).toBe(false);
	});

  it('distinguishes pointer focus from the next keyboard visit without losing draft callbacks', async () => {
    const textareaProps = { onPointerDown: vi.fn(), onBlur: vi.fn() };
    await renderComposer({ textareaProps });
    const input = container.querySelector('.v3-composer-input');
    await act(async () => {
      input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      input.focus();
    });
    expect(input.dataset.ccPointerFocus).toBe('true');
    expect(textareaProps.onPointerDown).toHaveBeenCalledTimes(1);
    await act(async () => {
      input.blur();
      input.focus();
    });
    expect(input.dataset.ccPointerFocus).toBeUndefined();
    expect(textareaProps.onBlur).toHaveBeenCalledTimes(1);
  });

  it('resizes when the input width changes without changing the draft', async () => {
    let notifyResize;
    let observedWidth = 180;
    let measurements = 0;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { notifyResize = callback; }
      observe() {}
      disconnect() {}
    });

    await renderComposer({ value: '还有其他几个区的你也要接入的' });
    const textarea = container.querySelector('.v3-composer-input');
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => {
        measurements += 1;
        return observedWidth < 250 ? 62 : 40;
      },
    });

    await act(async () => notifyResize([{ contentRect: { width: observedWidth } }]));
    expect(textarea.style.height).toBe('62px');

    observedWidth = 500;
    await act(async () => notifyResize([{ contentRect: { width: observedWidth } }]));
    expect(textarea.style.height).toBe('40px');
    expect(textarea.value).toBe('还有其他几个区的你也要接入的');

    const measurementsAfterResize = measurements;
    await act(async () => notifyResize([{ contentRect: { width: observedWidth } }]));
    expect(textarea.style.height).toBe('40px');
    expect(measurements).toBe(measurementsAfterResize);
  });

  it('measures the input once per keystroke and grows appended text without collapsing it', async () => {
    function Controlled() {
      const [value, setValue] = React.useState('');
      return <ChatComposer value={value} onChange={(event) => setValue(event.target.value)} onSend={vi.fn()} />;
    }
    await act(async () => root.render(<Controlled />));
    const textarea = container.querySelector('.v3-composer-input');
    let reads = 0;
    let contentHeight = 30;
    let height = textarea.style.height;
    const heights = [];
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, get: () => { reads += 1; return contentHeight; } });
    Object.defineProperty(textarea, 'clientHeight', { configurable: true, get: () => parseFloat(height) || 0 });
    Object.defineProperty(textarea.style, 'height', { configurable: true, get: () => height, set: (value) => { heights.push(value); height = value; } });
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const type = (value) => act(async () => {
      setValue.call(textarea, value);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await type('你');
    expect(reads).toBe(1);
    expect(heights).toEqual([]);

    contentHeight = 80;
    await type('你好');
    expect(reads).toBe(2);
    expect(heights).toEqual(['80px']);

    // Removing text may shrink the input, so it is measured from scratch.
    contentHeight = 30;
    await type('你');
    expect(reads).toBe(3);
    expect(heights.slice(1)).toEqual(['auto', '40px']);
  });

  it('resizes on window resize when ResizeObserver is unavailable', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    await renderComposer({ value: '还有其他几个区的你也要接入的' });

    const textarea = container.querySelector('.v3-composer-input');
    let width = 180;
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => width < 250 ? 62 : 40,
    });

    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(textarea.style.height).toBe('62px');

    width = 500;
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(textarea.style.height).toBe('40px');
  });

	it('places model information in the composer and marks content state for mobile controls', async () => {
		await renderComposer({
			modelInfo: {
				model: 'MiniMax-M2.7',
				quota: '剩余 95%',
				tone: 'warning',
				title: '当前使用的模型：MiniMax-M2.7',
			},
		});

		const info = container.querySelector('.v3-composer-model-info');
		const row = container.querySelector('.v3-composer-row');
		expect(info?.textContent).toContain('MiniMax-M2.7');
		expect(info?.textContent).toContain('剩余 95%');
		expect(info?.getAttribute('aria-label')).toContain('剩余 95%');
		expect(row?.classList.contains('is-empty')).toBe(true);

		await renderComposer({ value: '测试消息', modelInfo: { model: 'MiniMax-M2.7' } });
		expect(container.querySelector('.v3-composer-row')?.classList.contains('has-content')).toBe(true);
	});

  it('renders the optional Agent selector only when a caller provides it', async () => {
    const onAgentToggle = vi.fn();
    await renderComposer({
      agentName: '代码审查助手',
      agentOpen: true,
      onAgentToggle,
      agentMenu: <div className="test-agent-menu">Agent 菜单</div>,
    });

    const agentButton = container.querySelector('.v3-agent-picker-button');
    expect(agentButton?.textContent).toContain('代码审查助手');
    expect(container.querySelector('.test-agent-menu')).not.toBeNull();

    await act(async () => {
      agentButton.click();
    });
    expect(onAgentToggle).toHaveBeenCalledTimes(1);
  });

  it('forwards mention accessibility attributes to the textarea', async () => {
    await renderComposer({
      textareaProps: {
        'aria-controls': 'mention-picker',
        'aria-expanded': true,
        'aria-activedescendant': 'mention-option-42',
      },
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    expect(textarea.getAttribute('aria-controls')).toBe('mention-picker');
    expect(textarea.getAttribute('aria-expanded')).toBe('true');
    expect(textarea.getAttribute('aria-activedescendant')).toBe('mention-option-42');
    expect(textarea.getAttribute('aria-label')).toBe('输入指令，我帮您完成');
    expect(textarea.getAttribute('name')).toBe('message');
    expect(textarea.getAttribute('autocomplete')).toBe('off');
  });

  it('keeps reply context and live notices inside the shared composer surface', async () => {
    await renderComposer({
      context: <div className="test-context">回复：上一条消息</div>,
      notices: <div className="v3-live-input-status">CatsCo 正在处理</div>,
    });

    const box = container.querySelector('.v3-composer-box');
    const context = box.querySelector('.v3-composer-context');
    const notices = box.querySelector('.v3-composer-notices');
    const row = box.querySelector('.v3-composer-row');
    expect(box.classList.contains('has-context')).toBe(true);
    expect(box.classList.contains('has-notices')).toBe(true);
    expect(context?.textContent).toContain('上一条消息');
    expect(notices?.textContent).toContain('正在处理');
    expect(context.nextElementSibling).toBe(notices);
    expect(notices.nextElementSibling).toBe(row);
  });

  it('marks the composer busy while an Agent reply is in progress', async () => {
    await renderComposer({ agentReplyActive: true });

    const box = container.querySelector('.v3-composer-box');
    expect(box.classList.contains('is-agent-reply-active')).toBe(true);
    expect(box.getAttribute('aria-busy')).toBe('true');

    await renderComposer({ agentReplyActive: false });
    expect(box.classList.contains('is-agent-reply-active')).toBe(false);
    expect(box.getAttribute('aria-busy')).toBe('false');
  });

  it('uses the same action slot for stop while working and send after input', async () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    await renderComposer({ value: '', stop: true, onSend, onStop });

    const stopButton = container.querySelector('button[aria-label="停止当前工作"]');
    expect(stopButton).not.toBeNull();

    await act(async () => {
      stopButton.click();
    });
    expect(onStop).toHaveBeenCalledTimes(1);

    await renderComposer({ value: '追加消息', stop: false, onSend, onStop });
    const sendButton = container.querySelector('button[aria-label="发送"]');
    expect(sendButton).not.toBeNull();
    await act(async () => {
      sendButton.click();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it.each([
    { value: '保留下一条草稿' },
    { value: '', attachments: [{ id: 'draft-image', type: 'image', url: '/draft.png', name: 'draft.png' }] },
  ])('keeps a separate stop action alongside an unsent draft or attachment: %j', async (draft) => {
    const onStop = vi.fn();
    const onSend = vi.fn();
    const onChange = vi.fn();
    await renderComposer({ ...draft, separateStop: true, onStop, onSend, onChange });
    const stop = container.querySelector('.v3-stop-button');
    expect(stop).not.toBeNull();
    expect(container.querySelector('[aria-label="发送"]')).not.toBeNull();
    expect(container.querySelectorAll('[aria-label="停止当前工作"]')).toHaveLength(1);
    await act(async () => stop.click());
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('textarea').value).toBe(draft.value);
    if (draft.attachments) expect(container.textContent).toContain('draft.png');
  });

  it('does not duplicate the stop action in an empty composer', async () => {
    await renderComposer({ stop: true, separateStop: true, stopDisabled: true });
    expect(container.querySelectorAll('[aria-label="停止当前工作"]')).toHaveLength(1);
    expect(container.querySelector('[aria-label="停止当前工作"]').disabled).toBe(true);
    expect(container.querySelector('.v3-stop-button')).toBeNull();
  });

  it.each([true, false])('shows a pending stop without clearing the draft (primary stop: %s)', async (primary) => {
    const onStop = vi.fn();
    const props = { stop: primary, separateStop: !primary, value: '保留草稿', onStop };
    await renderComposer({ ...props, stopPending: true });
    const button = container.querySelector('button[aria-label="正在停止"]');
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.cc-stop-spinner')).not.toBeNull();
    expect(container.querySelector('.v3-composer-hint[role="status"]').textContent).toContain('正在停止');
    await act(async () => button.click());
    expect(onStop).not.toHaveBeenCalled();
    expect(container.querySelector('textarea').value).toBe('保留草稿');
    await renderComposer({ ...props, stopPending: false });
    const retry = container.querySelector('button[aria-label="停止当前工作"]');
    expect(retry.disabled).toBe(false);
    expect(retry.querySelector('.cc-stop-spinner')).toBeNull();
    await act(async () => retry.click());
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('keeps streaming partial text local and commits only the final transcript', async () => {
	const onVoiceFinal = vi.fn();
	let callbacks;
	const voiceSession = {
		prepare: vi.fn().mockResolvedValue(undefined),
		start: vi.fn().mockResolvedValue(undefined),
		stop: vi.fn(),
		cancel: vi.fn(),
	};
	await renderComposer({
		onVoiceFinal,
		voiceInputAvailable: true,
		createVoiceSession: (options) => {
			callbacks = options;
			return voiceSession;
		},
	});

	const startButton = container.querySelector('button[aria-label="开始语音输入"]');
	expect(startButton).not.toBeNull();
	await act(async () => {
		startButton.click();
		await Promise.resolve();
	});

	const textarea = container.querySelector('textarea.v3-composer-input');
	Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 320 });
	await act(async () => {
		callbacks.onState('recording');
		callbacks.onPartial('正在识别的文字');
	});
	expect(textarea.value).toBe('正在识别的文字');
	expect(textarea.scrollTop).toBe(320);
	expect(container.querySelector('.v3-voice-status')).toBeNull();
	expect(onVoiceFinal).not.toHaveBeenCalled();

	await act(async () => {
		container.querySelector('button[aria-label="停止语音输入"]').click();
	});
	expect(voiceSession.stop).toHaveBeenCalledTimes(1);

	await act(async () => {
		callbacks.onFinal('最终文字');
	});
	expect(onVoiceFinal).toHaveBeenCalledWith('最终文字', expect.objectContaining({
		baseValue: '',
		start: 0,
		end: 0,
	}));
  });

  it('uses a calm limit notice and confirms the draft was preserved', async () => {
    let callbacks;
    const onVoiceFinal = vi.fn();
    const voiceSession = {
      prepare: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal,
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return voiceSession;
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('recording');
      callbacks.onDurationWarning({ remainingMs: 10_000, hasRecentInput: true });
    });

    const hint = container.querySelector('.v3-composer-hint');
    expect(hint.textContent).toContain('结束后会保存到输入框');
    expect(hint.classList.contains('is-error')).toBe(false);

    await act(async () => {
      callbacks.onDurationLimit({ hadRecentInput: true, stoppedAtNaturalBoundary: false });
      callbacks.onFinal('已保存的长语音', { reason: 'duration_limit' });
    });

    expect(onVoiceFinal).toHaveBeenCalledWith(
      '已保存的长语音',
      expect.objectContaining({ baseValue: '' }),
    );
    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toContain('已保存到输入框，可继续录音');
  });

  it('keeps the voice session active while committing an auto-continued segment', async () => {
    let callbacks;
    const onVoiceFinal = vi.fn();
    await renderComposer({
      onVoiceFinal,
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return {
          prepare: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn(),
          cancel: vi.fn(),
        };
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('recording');
      callbacks.onSegmentFinal('第一段');
    });

    expect(onVoiceFinal).toHaveBeenCalledWith('第一段', expect.objectContaining({
      baseValue: '', start: 0, end: 0,
    }));
    expect(container.querySelector('button[aria-label="停止语音输入"]')).not.toBeNull();
    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toContain('已保存本段，正在继续录音');

    await act(async () => {
      callbacks.onFinal('第二段');
    });
    expect(onVoiceFinal).toHaveBeenLastCalledWith('第二段', expect.objectContaining({
      baseValue: '第一段', start: 3, end: 3,
    }));
  });

  it('keeps the visual countdown current without announcing every second', async () => {
    let callbacks;
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return {
          prepare: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn(),
          cancel: vi.fn(),
        };
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('recording');
      callbacks.onDurationWarning({
        remainingMs: 10_000,
        remainingSeconds: 10,
        hasRecentInput: true,
      });
    });

    const hint = container.querySelector('.v3-composer-hint');
    const liveRegion = container.querySelector('[role="status"]');
    const activeAnnouncement = '语音输入将在约 10 秒后结束，继续说即可，内容会保存到输入框';
    expect(hint.textContent).toContain('还剩约 10 秒');
    expect(hint.getAttribute('aria-hidden')).toBe('true');
    expect(liveRegion.textContent).toBe(activeAnnouncement);

    await act(async () => {
      callbacks.onDurationWarning({
        remainingMs: 9_000,
        remainingSeconds: 9,
        hasRecentInput: true,
      });
    });

    expect(hint.textContent).toContain('还剩约 9 秒');
    expect(liveRegion.textContent).toBe(activeAnnouncement);

    await act(async () => {
      callbacks.onDurationWarning({
        remainingMs: 8_000,
        remainingSeconds: 8,
        hasRecentInput: false,
      });
    });

    expect(hint.textContent).toContain('这段快结束了');
    expect(liveRegion.textContent)
      .toBe('语音输入即将结束，已识别内容会保存到输入框');
  });

  it('shows the idle grace countdown and clears it when speech resumes', async () => {
    let callbacks;
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return {
          prepare: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn(),
          cancel: vi.fn(),
        };
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('recording');
      callbacks.onIdleWarning({ remainingSeconds: 3 });
    });

    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toContain('3 秒后结束');

    await act(async () => {
      callbacks.onIdleWarning({ remainingSeconds: 2 });
    });
    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toContain('2 秒后结束');

    await act(async () => {
      callbacks.onIdleResumed();
    });
    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toBe(CHAT_COMPOSER_HINT);
  });

  it('shows a calm notice for a successfully finalized idle boundary', async () => {
    let callbacks;
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return {
          prepare: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn(),
          cancel: vi.fn(),
        };
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('recording');
      callbacks.onFinal('静音前的内容', { reason: 'idle_timeout' });
    });

    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toContain('已保存到输入框，可继续录音');
    expect(container.querySelector('.v3-composer-hint')?.classList.contains('is-error')).toBe(false);
  });

  it('keeps idle-boundary finalization failures in the error state', async () => {
    let callbacks;
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return {
          prepare: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn(),
          cancel: vi.fn(),
        };
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('finalizing');
      callbacks.onError(
        new Error('语音识别结束超时，请重试'),
        '静音前的内容',
        { reason: 'idle_timeout' },
      );
    });

    const hint = container.querySelector('.v3-composer-hint');
    expect(hint?.textContent).toContain('语音识别结束超时，请重试');
    expect(hint?.classList.contains('is-error')).toBe(true);
  });

  it('allows another voice session immediately after a terminal recognition error', async () => {
    const sessions = [];
    const callbacks = [];
    const createVoiceSession = vi.fn((options) => {
      callbacks.push(options);
      const session = {
        prepare: vi.fn().mockResolvedValue(undefined),
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn(),
        cancel: vi.fn(),
      };
      sessions.push(session);
      return session;
    });
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession,
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks[0].onState('finalizing');
      callbacks[0].onError(new Error('语音识别结束超时，请重试'));
    });

    expect(container.querySelector('.v3-composer-hint')?.textContent).toContain('语音识别结束超时，请重试');
    expect(container.querySelector('button[aria-label="开始语音输入"]')).not.toBeNull();

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
    });

    expect(createVoiceSession).toHaveBeenCalledTimes(2);
    expect(sessions[1].start).toHaveBeenCalledTimes(1);
  });

  it('keeps the latest recognized text in the draft when recognition times out', async () => {
    let callbacks;
    const onVoiceFinal = vi.fn();
    const voiceSession = {
      prepare: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cancel: vi.fn(),
    };
    await renderComposer({
      value: '已有草稿：',
      onVoiceFinal,
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return voiceSession;
      },
    });

    await act(async () => {
      container.querySelector('button[aria-label="开始语音输入"]').click();
      await Promise.resolve();
      callbacks.onState('recording');
      callbacks.onPartial('补充的长语音');
      callbacks.onError(new Error('语音识别结束超时，请重试'), '补充的长语音');
    });

    expect(onVoiceFinal).toHaveBeenCalledWith(
      '补充的长语音',
      expect.objectContaining({ baseValue: '已有草稿：' }),
    );
    expect(container.querySelector('.v3-composer-hint')?.textContent)
      .toContain('语音识别结束超时，请重试');
  });

  it('begins microphone pre-roll on touch down before the long-hold threshold', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      prepare: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 31,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });
    expect(voiceSession.prepare).toHaveBeenCalledTimes(1);
    expect(voiceSession.start).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(279);
      await Promise.resolve();
    });
    expect(voiceSession.start).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(voiceSession.start).toHaveBeenCalledTimes(1);

    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 31,
        pointerType: 'touch',
        clientY: 420,
      }));
    });
    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('releases a lifecycle-cancelled pre-roll so a later tap starts a new session', async () => {
    vi.useFakeTimers();
    const callbacks = [];
    const sessions = [];
    const createVoiceSession = vi.fn((options) => {
      callbacks.push(options);
      const session = {
        prepare: vi.fn().mockResolvedValue(undefined),
        start: vi.fn().mockResolvedValue(undefined),
        stop: vi.fn(),
        cancel: vi.fn(),
      };
      sessions.push(session);
      return session;
    });
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 35,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
      callbacks[0].onState('cancelled');
    });
    expect(sessions[0].prepare).toHaveBeenCalledTimes(1);
    expect(sessions[0].start).not.toHaveBeenCalled();

    await act(async () => {
      voiceButton.click();
      await Promise.resolve();
    });

    expect(createVoiceSession).toHaveBeenCalledTimes(2);
    expect(sessions[1].prepare).toHaveBeenCalledTimes(1);
    expect(sessions[1].start).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('reuses touch pre-roll when a short tap starts normal voice input', async () => {
    vi.useFakeTimers();
    const sessions = [];
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => {
        const session = {
          prepare: vi.fn().mockResolvedValue(undefined),
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn(),
          cancel: vi.fn(),
        };
        sessions.push(session);
        return session;
      },
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 32,
        pointerType: 'touch',
        clientY: 420,
      }));
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 32,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(sessions).toHaveLength(1);
    expect(sessions[0].prepare).toHaveBeenCalledTimes(1);
    expect(sessions[0].cancel).not.toHaveBeenCalled();
    expect(sessions[0].start).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('cancels an unactivated touch pre-roll when the gesture is interrupted', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      prepare: vi.fn().mockResolvedValue(undefined),
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 33,
        pointerType: 'touch',
        clientY: 420,
      }));
      voiceButton.dispatchEvent(new PointerEvent('pointercancel', {
        bubbles: true,
        pointerId: 33,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(voiceSession.cancel).toHaveBeenCalledTimes(1);
    expect(voiceSession.start).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('shows the mobile hold overlay and stops recognition when touch is released', async () => {
    vi.useFakeTimers();
    let callbacks;
    let composerRenders = 0;
    const rootProps = {};
    Object.defineProperty(rootProps, 'data-render-probe', {
      enumerable: true,
      get() {
        composerRenders += 1;
        return composerRenders;
      },
    });
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return voiceSession;
      },
      rootProps,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      React.act(() => {
        voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 7,
          pointerType: 'touch',
          clientY: 420,
        }));
      });
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(voiceSession.start).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.v3-voice-hold-overlay')).not.toBeNull();
    expect(container.querySelector('textarea.v3-composer-input')).not.toBeNull();

    const transcript = container.querySelector('.v3-voice-hold-transcript');
    Object.defineProperty(transcript, 'scrollHeight', { configurable: true, value: 180 });
    const initialWavePath = container.querySelector('.v3-voice-hold-wave-fill').getAttribute('d');
    await act(async () => {
      callbacks.onState('recording');
      callbacks.onPartial('这是很长的实时转录文字，新的内容应该始终保持可见');
    });
    const rendersBeforeWave = composerRenders;
    await act(async () => {
      callbacks.onAudioLevel(0.78);
      vi.advanceTimersByTime(34);
    });
    expect(transcript.textContent).toContain('新的内容应该始终保持可见');
    expect(transcript.scrollTop).toBe(180);
    expect(composerRenders).toBe(rendersBeforeWave);
    expect(container.querySelector('.v3-voice-hold-wave-fill').getAttribute('d'))
      .not.toBe(initialWavePath);
    const liveRegions = container.querySelectorAll('[role="status"]');
    expect(liveRegions).toHaveLength(1);
    expect(liveRegions[0].textContent).toBe('正在听…');

    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 7,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    expect(voiceSession.cancel).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-voice-hold-overlay')).toBeNull();
    vi.useRealTimers();
  });

  it('finishes a mobile hold when the release lands on document after capture is lost', async () => {
    vi.useFakeTimers();
    const onVoiceFinal = vi.fn();
    let callbacks;
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal,
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return voiceSession;
      },
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 21,
        pointerType: 'touch',
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    await act(async () => {
      document.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 21,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    expect(voiceSession.cancel).not.toHaveBeenCalled();

    await act(async () => {
      callbacks.onFinal('移动端最终文字');
    });
    expect(onVoiceFinal).toHaveBeenCalledWith('移动端最终文字', expect.objectContaining({
      baseValue: '',
      start: 0,
      end: 0,
    }));
    vi.useRealTimers();
  });

  it('keeps a mobile hold active after capture is lost until its pointer is released', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 24,
        pointerType: 'touch',
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('lostpointercapture', {
        bubbles: true,
        pointerId: 24,
        pointerType: 'touch',
      }));
      await Promise.resolve();
    });

    expect(voiceSession.stop).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-voice-hold-overlay')).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 24,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does not turn capture loss before the hold threshold into a voice click', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 27,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
      voiceButton.dispatchEvent(new PointerEvent('lostpointercapture', {
        bubbles: true,
        pointerId: 27,
        pointerType: 'touch',
      }));
      await Promise.resolve();
    });

    expect(voiceSession.start).not.toHaveBeenCalled();
    expect(voiceSession.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('ignores an unrelated touch ending while a mobile hold remains active', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    const voiceTouch = {
      identifier: 51,
      clientX: 24,
      clientY: 420,
      target: voiceButton,
    };
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 25,
        pointerType: 'touch',
        clientX: 24,
        clientY: 420,
      }));
      voiceButton.dispatchEvent(createTouchEvent('touchstart', [voiceTouch]));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    await act(async () => {
      document.dispatchEvent(createTouchEvent('touchend', [{
        identifier: 52,
        clientX: 200,
        clientY: 420,
        target: document.body,
      }]));
      await Promise.resolve();
    });

    expect(voiceSession.stop).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-voice-hold-overlay')).not.toBeNull();

    await act(async () => {
      document.dispatchEvent(createTouchEvent('touchend', [voiceTouch]));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does not bind an unmatched touchstart to the active mobile hold', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    const unmatchedTouch = {
      identifier: 53,
      clientX: 200,
      clientY: 420,
      target: voiceButton,
    };
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 28,
        pointerType: 'touch',
        clientX: 24,
        clientY: 420,
      }));
      voiceButton.dispatchEvent(createTouchEvent('touchstart', [unmatchedTouch]));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      document.dispatchEvent(createTouchEvent('touchend', [unmatchedTouch]));
      await Promise.resolve();
    });

    expect(voiceSession.stop).not.toHaveBeenCalled();

    await act(async () => {
      document.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 28,
        pointerType: 'touch',
        clientX: 24,
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('matches the touch fallback when touchstart precedes pointerdown', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    const voiceTouch = {
      identifier: 61,
      clientX: 24,
      clientY: 420,
      target: voiceButton,
    };
    await act(async () => {
      voiceButton.dispatchEvent(createTouchEvent('touchstart', [voiceTouch]));
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 26,
        pointerType: 'touch',
        clientX: 24,
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      document.dispatchEvent(createTouchEvent('touchend', [voiceTouch]));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does not reuse a touch from stopping normal voice input for the next hold', async () => {
    vi.useFakeTimers();
    const callbacks = [];
    const sessions = [];
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks.push(options);
        const session = {
          start: vi.fn().mockResolvedValue(undefined),
          stop: vi.fn().mockResolvedValue(undefined),
          cancel: vi.fn(),
        };
        sessions.push(session);
        return session;
      },
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.click();
      await Promise.resolve();
      callbacks[0].onState('recording');
    });

    const priorTouch = {
      identifier: 71,
      clientX: 24,
      clientY: 420,
      target: voiceButton,
    };
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 29,
        pointerType: 'touch',
        clientX: 24,
        clientY: 420,
      }));
      voiceButton.dispatchEvent(createTouchEvent('touchstart', [priorTouch]));
      voiceButton.click();
      await Promise.resolve();
      callbacks[0].onFinal('第一轮完成');
    });

    const nextTouch = {
      identifier: 72,
      clientX: 24,
      clientY: 420,
      target: voiceButton,
    };
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 30,
        pointerType: 'touch',
        clientX: 24,
        clientY: 420,
      }));
      voiceButton.dispatchEvent(createTouchEvent('touchstart', [nextTouch]));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      document.dispatchEvent(createTouchEvent('touchend', [nextTouch]));
      await Promise.resolve();
    });

    expect(sessions).toHaveLength(2);
    expect(sessions[1].stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('still stops when releasing pointer capture reports that capture is already gone', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    voiceButton.setPointerCapture = vi.fn();
    voiceButton.releasePointerCapture = vi.fn(() => {
      throw new DOMException('No active pointer capture', 'NotFoundError');
    });
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 22,
        pointerType: 'touch',
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 22,
        pointerType: 'touch',
        clientY: 420,
      }));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('finishes a mobile hold from touchend when no pointerup is delivered', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    const voiceTouch = {
      identifier: 23,
      clientX: 0,
      clientY: 420,
      target: voiceButton,
    };
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 23,
        pointerType: 'touch',
        clientY: 420,
      }));
      voiceButton.dispatchEvent(createTouchEvent('touchstart', [voiceTouch]));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      document.dispatchEvent(createTouchEvent('touchend', [voiceTouch]));
      await Promise.resolve();
    });

    expect(voiceSession.stop).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps the hold waveform static when reduced motion is requested', async () => {
    vi.useFakeTimers();
    window.matchMedia.mockReturnValue({ matches: true });
    const requestAnimationFrame = vi.spyOn(window, 'requestAnimationFrame');
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 17,
        pointerType: 'touch',
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-voice-hold-wave')).not.toBeNull();
    expect(requestAnimationFrame).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('closes a mobile hold overlay when voice startup fails without restarting on release', async () => {
    vi.useFakeTimers();
    let callbacks;
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: (options) => {
        callbacks = options;
        return voiceSession;
      },
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 12,
        pointerType: 'touch',
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-voice-hold-overlay')).not.toBeNull();

    await act(async () => {
      callbacks.onError(new Error('需要麦克风权限才能使用语音输入'));
    });
    expect(container.querySelector('.v3-voice-hold-overlay')).toBeNull();
    expect(container.querySelector('.v3-composer-hint').textContent).toContain('麦克风权限');

    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 12,
        pointerType: 'touch',
        clientY: 420,
      }));
      voiceButton.click();
      await Promise.resolve();
    });
    expect(voiceSession.start).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('cancels a mobile hold recording after sliding upward', async () => {
    vi.useFakeTimers();
    const voiceSession = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      cancel: vi.fn(),
    };
    await renderComposer({
      onVoiceFinal: vi.fn(),
      voiceInputAvailable: true,
      createVoiceSession: () => voiceSession,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 9,
        pointerType: 'touch',
        clientY: 420,
      }));
      vi.advanceTimersByTime(300);
      await Promise.resolve();
      voiceButton.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 9,
        pointerType: 'touch',
        clientY: 330,
      }));
    });

    expect(container.querySelector('.v3-voice-hold-overlay.is-cancelling')?.textContent).toContain('松开取消输入');

    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 9,
        pointerType: 'touch',
        clientY: 330,
      }));
    });

    expect(voiceSession.cancel).toHaveBeenCalledTimes(1);
    expect(voiceSession.stop).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('renders removable image and file attachments inside the expanding composer box', async () => {
    const onRemoveAttachment = vi.fn();
    await renderComposer({
      attachments: [
        {
          type: 'image',
          name: 'cat.jpg',
          content: { payload: { file_key: 'cat', thumbnail: '/uploads/thumb.jpg', url: '/uploads/cat.jpg' } },
        },
        {
          type: 'file',
          name: 'brief.pdf',
          content: { payload: { file_key: 'brief' } },
        },
      ],
      onRemoveAttachment,
    });

    const box = container.querySelector('.v3-composer-box.has-attachments');
    expect(box?.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(2);
    const thumbnail = box.querySelector('.v3-composer-attachment-chip.is-image img');
    expect(thumbnail.getAttribute('src')).toBe('/uploads/thumb.jpg');
    expect(thumbnail.hasAttribute('width')).toBe(false);
    expect(box?.textContent).toContain('brief.pdf');

    await act(async () => {
      const previewButton = box.querySelector('button[aria-label="预览图片：cat.jpg"]');
      previewButton.focus();
      previewButton.click();
    });
    expect(document.body.querySelector(':scope > [role="dialog"][aria-label="图片预览：cat.jpg"] img')?.getAttribute('src'))
      .toBe('/uploads/cat.jpg');

    const closePreviewButton = document.querySelector('button[aria-label="关闭图片预览"]');
    expect(document.activeElement).toBe(closePreviewButton);

    const tabEvent = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      closePreviewButton.dispatchEvent(tabEvent);
    });
    expect(tabEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closePreviewButton);

    const shiftTabEvent = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      closePreviewButton.dispatchEvent(shiftTabEvent);
    });
    expect(shiftTabEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closePreviewButton);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(document.querySelector('[role="dialog"][aria-label="图片预览：cat.jpg"]')).toBeNull();
    expect(document.activeElement).toBe(
      box.querySelector('button[aria-label="预览图片：cat.jpg"]'),
    );

    await act(async () => {
      box.querySelector('button[aria-label="移除附件：cat.jpg"]').click();
    });
    expect(onRemoveAttachment).toHaveBeenCalledWith(0);
    expect(document.querySelector('.v3-composer-image-preview-backdrop')).toBeNull();
  });

  it('closes the full-size preview when changing drafts and keeps thumbnail-only attachments usable', async () => {
    const attachment = {
      type: 'image', name: 'table.png',
      content: { payload: { thumbnail: '/uploads/table.png' } },
    };
    await renderComposer({ attachments: [attachment] });
    await act(async () => { container.querySelector('.v3-composer-attachment-preview').click(); });
    expect(document.querySelector('.v3-composer-image-preview img')?.getAttribute('src')).toBe('/uploads/table.png');
    await renderComposer({ attachments: [] });
    expect(document.querySelector('.v3-composer-image-preview-backdrop')).toBeNull();
    await renderComposer({ attachments: [attachment] });
    expect(document.querySelector('.v3-composer-image-preview-backdrop')).toBeNull();
  });

  it.each([
    ['attachment', { attachmentOpen: true, attachmentMenu: <div className="test-menu">附件菜单</div> }],
    ['Agent', { agentOpen: true, agentMenu: <div className="test-menu">Agent 菜单</div> }],
  ])('closes the open %s menu only when pointerdown occurs outside', async (_label, menuProps) => {
    const onCloseMenus = vi.fn();
    await renderComposer({ ...menuProps, onCloseMenus });

    const menu = container.querySelector('.test-menu');
    await act(async () => {
      menu.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(onCloseMenus).not.toHaveBeenCalled();

    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(onCloseMenus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['attachment', { attachmentOpen: true, attachmentMenu: <div>附件菜单</div> }],
    ['Agent', { agentOpen: true, agentMenu: <div>Agent 菜单</div> }],
  ])('closes the open %s menu when Escape is pressed', async (_label, menuProps) => {
    const onCloseMenus = vi.fn();
    await renderComposer({ ...menuProps, onCloseMenus });

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onCloseMenus).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'attachment menu when the textarea is pressed',
      { attachmentOpen: true, attachmentMenu: <div>附件菜单</div> },
      'textarea.v3-composer-input',
    ],
    [
      'Agent menu when the send area is pressed',
      { agentOpen: true, agentMenu: <div>Agent 菜单</div> },
      'button.v3-send',
    ],
  ])('closes the open %s', async (_label, menuProps, targetSelector) => {
    const onCloseMenus = vi.fn();
    await renderComposer({ ...menuProps, onCloseMenus });

    await act(async () => {
      container.querySelector(targetSelector).dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });

    expect(onCloseMenus).toHaveBeenCalledTimes(1);
  });
});

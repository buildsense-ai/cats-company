import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import {
  FeedbackProvider,
  InlineFeedback,
  useFeedback,
} from './feedback-system';
import useDialogBehavior from '../utils/use-dialog-behavior';

function ParentDialog({ onClose }) {
  const dialogRef = React.useRef(null);
  useDialogBehavior(dialogRef, { onClose });
  return <section ref={dialogRef} role="dialog" tabIndex={-1}><FeedbackHarness /></section>;
}

function FeedbackHarness() {
  const feedback = useFeedback();
  return (
    <div>
      <button
        type="button"
        onClick={() => feedback.notify({
          tone: 'success',
          title: '保存成功',
          message: '设置已经更新',
          duration: 0,
        })}
      >
        通知
      </button>
      <button
        type="button"
        onClick={async () => {
          const accepted = await feedback.confirm({
            title: '删除项目？',
            message: '任务会保留。',
            confirmLabel: '删除',
            tone: 'danger',
          });
          if (accepted) feedback.notify({ tone: 'success', message: '已删除', duration: 0 });
        }}
      >
        确认
      </button>
      <InlineFeedback tone="error" title="保存失败">请稍后重试</InlineFeedback>
    </div>
  );
}

describe('feedback system', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.querySelectorAll('.cc-toast-viewport, .cc-confirm-overlay').forEach((node) => node.remove());
  });

  async function mount() {
    await act(async () => {
      root.render(
        <FeedbackProvider>
          <FeedbackHarness />
        </FeedbackProvider>,
      );
    });
  }

  it('renders accessible inline feedback and auto-dismissing toasts without extra controls', async () => {
    await mount();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('保存失败');
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '通知'));
    });

    const toast = document.body.querySelector('.cc-toast-success');
    expect(toast?.textContent).toContain('设置已经更新');
    expect(toast?.getAttribute('role')).toBe('status');
    expect(toast?.querySelector('.cc-toast-icon')).toBeNull();
    expect(toast?.querySelector('.cc-toast-close')).toBeNull();
  });

  it('replaces repeated panel warnings and restarts their timeout without removing unrelated notifications', async () => {
    vi.useFakeTimers();
    try {
      let feedback;
      function Notices() {
        feedback = useFeedback();
        return null;
      }
      await act(async () => root.render(<FeedbackProvider><Notices /></FeedbackProvider>));
      const warn = () => feedback.notify({ message: '切换账号加载失败', tone: 'warning', duration: 1000, dedupeKey: 'switcher' });
      await act(async () => {
        feedback.notify({ message: '已保存', tone: 'success', duration: 0 });
        warn();
      });
      await act(async () => { vi.advanceTimersByTime(600); warn(); });
      expect(document.querySelectorAll('.cc-toast-warning')).toHaveLength(1);
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(document.querySelectorAll('.cc-toast-warning')).toHaveLength(1);
      await act(async () => { vi.advanceTimersByTime(500); });
      expect(document.querySelector('.cc-toast-warning')).toBeNull();
      expect(document.querySelector('.cc-toast-success')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses a cancel-first destructive confirmation and reports acceptance', async () => {
    await mount();

    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '确认'));
    });

    const dialog = document.body.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain('删除项目？');
    expect(document.activeElement).toBe(dialog.querySelector('.cc-confirm-cancel'));
    expect(dialog.querySelector('.cc-confirm-symbol')).toBeNull();
    expect(dialog.querySelector('[aria-label="关闭确认"]')).not.toBeNull();

    await act(async () => {
      Simulate.click(dialog.querySelector('.cc-confirm-submit'));
      await Promise.resolve();
    });

    expect(document.body.querySelector('[role="alertdialog"]')).toBeFalsy();
    expect(document.body.querySelector('.cc-toast-success')?.textContent).toContain('已删除');
  });

  it('cancels confirmation with Escape', async () => {
    await mount();
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '确认'));
    });

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });

    expect(document.body.querySelector('[role="alertdialog"]')).toBeFalsy();
    expect(document.body.querySelector('.cc-toast-success')).toBeFalsy();
  });

  it('cancels confirmation from the titlebar close button', async () => {
    await mount();
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent === '确认'));
    });

    const dialog = document.body.querySelector('[role="alertdialog"]');
    await act(async () => {
      Simulate.click(dialog.querySelector('[aria-label="关闭确认"]'));
      await Promise.resolve();
    });

    expect(document.body.querySelector('[role="alertdialog"]')).toBeFalsy();
    expect(document.body.querySelector('.cc-toast-success')).toBeFalsy();
  });

  it('keeps nested confirmation above a parent dialog and restores focus without closing both', async () => {
    const onClose = vi.fn();
    await act(async () => root.render(
      <FeedbackProvider><ParentDialog onClose={onClose} /></FeedbackProvider>,
    ));
    const opener = [...container.querySelectorAll('button')].find((button) => button.textContent === '确认');
    opener.focus();
    await act(async () => Simulate.click(opener));
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(document.activeElement).toBe(dialog.querySelector('.cc-confirm-cancel'));
    expect(container.hasAttribute('inert')).toBe(true);
    const last = dialog.querySelector('.cc-confirm-submit');
    last.focus();
    last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(dialog.querySelector('.cc-confirm-close'));
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(container.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(opener);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

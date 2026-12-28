import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChristmasScene from './scene';

vi.mock('./home-scene', () => ({ default: () => <div className="cc-winter-scene"/> }));

const motion = vi.hoisted(() => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  return media;
});

const referrals = {subscribe: () => () => {}, snapshot: () => false};
let container, root, idle;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  root = createRoot(container);
  motion.matches = false;
  vi.stubGlobal('requestIdleCallback', callback => {
    idle = callback;
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', () => { idle = null; });
});

afterEach(async () => {
  await act(async () => root.unmount());
  idle = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function render(props = {}) {
  return act(async () => root.render(
    <ChristmasScene referrals={referrals} lit paused={false} {...props}/>
  ));
}

async function settle() {
  await act(async () => vi.advanceTimersByTime(1000));
  expect(idle).toBeTypeOf('function');
  await act(async () => {
    const resume = idle;
    idle = null;
    resume();
  });
}

it('provides immediate home controls and cancels pending artwork when leaving', async () => {
  await render({home: true});
  expect(container.querySelector('[aria-label="关闭圣诞模式"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTime(1000));
  expect(idle).toBeTypeOf('function');
  expect(container.querySelector('canvas, .cc-winter-scene')).toBeNull();
  await act(async () => root.render(null));
  expect(idle).toBeNull();
});

it('defers loading while navigating and avoids pausing mounted artwork before the click', async () => {
  await render({home: true});
  const scene = container.querySelector('.cc-winter.is-home');
  await act(async () => vi.advanceTimersByTime(1000));
  expect(idle).toBeTypeOf('function');
  await act(async () => document.dispatchEvent(new Event('pointerdown')));
  expect(idle).toBeNull();
  await settle();
  expect(scene.querySelector('.cc-winter-scene')).not.toBeNull();
  expect(scene.dataset.paused).toBe('false');
  await act(async () => document.dispatchEvent(new Event('pointerdown')));
  expect(scene.dataset.paused).toBe('false');
  await act(async () => document.dispatchEvent(new Event('keydown')));
  expect(scene.dataset.paused).toBe('true');
  await settle();
  expect(scene.dataset.paused).toBe('false');
});

it('never mounts a canvas in conversations and pauses edge snow during interactions', async () => {
  await render();
  const scene = container.querySelector('.cc-winter.is-chat');
  expect(scene.dataset.paused).toBe('true');
  await settle();
  expect(scene.dataset.paused).toBe('false');
  expect(scene.childElementCount).toBe(0);
  for (const event of ['scroll', 'keydown', 'pointerdown']) {
    await act(async () => document.dispatchEvent(new Event(event)));
    expect(scene.dataset.paused).toBe('true');
    await settle();
    expect(scene.dataset.paused).toBe('false');
  }
  await render({blocked: true});
  await act(async () => vi.advanceTimersByTime(2000));
  expect(scene.dataset.paused).toBe('true');
  expect(idle).toBeNull();
});

it('honors manual pause and changes to reduced motion without reloading', async () => {
  await render({paused: true});
  const scene = container.querySelector('.cc-winter');
  await act(async () => vi.advanceTimersByTime(2000));
  expect(idle).toBeNull();
  expect(scene.dataset.paused).toBe('true');
  await render();
  await settle();
  expect(scene.dataset.paused).toBe('false');
  await act(async () => {
    motion.matches = true;
    motion.dispatchEvent(new Event('change'));
  });
  expect(scene.dataset.paused).toBe('true');
});

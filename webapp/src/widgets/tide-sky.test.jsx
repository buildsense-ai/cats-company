import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { TideSky, useTideScene } from './tide-sky';

function Workspace({ enabled }) {
  const [scene, onChange] = useTideScene(enabled);
  return enabled ? <TideSky scene={scene} onChange={onChange} /> : null;
}

it('restores weather and motion preferences without leaking night into other themes', async () => {
  const host = document.createElement('div');
  host.className = 'v3-app';
  const root = createRoot(host);
  const dataset = document.documentElement.dataset;
  localStorage.setItem('catsco_tide_scene', 'unknown');
  try {
    await act(async () => root.render(<Workspace enabled />));
    expect(dataset.tide).toBe('sun');
    expect(host.hasAttribute('data-tide-sky')).toBe(true);
    await act(async () => Simulate.click(host.querySelector('.tide-controls button')));
    await act(async () => Simulate.click(host.querySelector('[data-scene="night"]')));
    await act(async () => Simulate.click(host.querySelector('.tide-controls button')));
    await act(async () => Simulate.change(host.querySelector('[aria-label="暂停天气动画"]')));
    expect(dataset.tide).toBe('night');
    await act(async () => root.render(<Workspace enabled={false} />));
    expect(dataset.tide).toBeUndefined();
    expect(host.hasAttribute('data-tide-sky')).toBe(false);
    await act(async () => root.render(<Workspace key="reload" enabled />));
    expect(dataset.tide).toBe('night');
    expect(host.querySelector('.tide-sky').dataset.paused).toBe('true');
    await act(async () => Simulate.click(host.querySelector('.tide-controls button')));
    await act(async () => Simulate.click(host.querySelector('[data-scene="quiet"]')));
    expect(host.querySelector('.tide-sky').childElementCount).toBe(0);
    expect(host.querySelector('.tide-picker')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem('catsco_tide_scene');
    localStorage.removeItem('catsco_tide_paused');
  }
});

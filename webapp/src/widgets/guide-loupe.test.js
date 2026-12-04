import { afterEach, expect, it, vi } from 'vitest';
import { centeredLoupe, placeGuideBubble } from './guide-loupe';

it('keeps a dialog title visible when the caption fits beside the tab', () => {
  const title = { left: 40, right: 360, top: 30, bottom: 70 };
  const placement = placeGuideBubble({ x: 120, y: 120, size: 52 }, 180, 80, 750, 600, [title]);
  expect(placement.side).toBe('right');
});

afterEach(() => vi.unstubAllGlobals());

it('fits a text label and places a side caption beyond the full lens', () => {
  vi.stubGlobal('innerWidth', 780);
  vi.stubGlobal('innerHeight', 390);
  const lens = centeredLoupe(160, 24, 120);
  expect(lens).toMatchObject({ width: 142, size: 42, x: 89, y: 3 });
  expect(placeGuideBubble(lens, 180, 72, 780, 390)).toMatchObject({ side: 'right', left: 243 });
});

it.each([
  [1390, 850, 419.5, 267.5, 58],
  [390, 790, 339, 328.5, 52],
  [390, 790, 375, 328.5, 26],
  [780, 380, 110, 15, 26],
])('keeps the lens centred on the control at %i × %i, even near an edge', (width, height, cx, cy, diameter) => {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
  const { x, y, size } = centeredLoupe(cx, cy);
  expect(size).toBe(diameter);
  expect([x + size / 2, y + size / 2]).toEqual([cx, cy]);
});

it.each([
  [100, 150, 'above', 26, 94],
  [10, 8, 'right', 74, 12],
  [320, 8, 'below', 180, 72],
])('keeps the caption visible beside the lens at %i, %i', (x, y, side, left, top) => {
  expect(placeGuideBubble({ x, y, size: 52 }, 200, 44, 390, 790)).toMatchObject({ side, left, top });
});

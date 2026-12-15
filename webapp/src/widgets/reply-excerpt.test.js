import { afterEach, describe, expect, it, vi } from 'vitest';
import { revealReplyExcerpt } from './reply-excerpt';

function rect(left, width, top = 40) {
  return { left, right: left + width, width, top, bottom: top + 20, height: 20 };
}

function locate({ pinned = true, match = '本周', cell, text }) {
  const timeline = document.createElement('div');
  timeline.getBoundingClientRect = () => ({ top: 0, height: 300, bottom: 300 });
  timeline.scrollBy = vi.fn();
  timeline.innerHTML = '<article><div class="v3-message-content"><p>本周</p>' +
    '<div class="oc-table-scroll"><table><thead><tr><th>项目</th><th><strong>本周</strong></th></tr></thead></table></div>' +
    '</div></article>';
  const message = timeline.firstChild;
  const table = message.querySelector('.oc-table-scroll');
  table.classList.toggle('is-pinned', pinned);
  Object.defineProperties(table, { clientWidth: { value: 400 }, scrollWidth: { value: 1000 } });
  table.scrollLeft = 200;
  table.getBoundingClientRect = () => rect(100, 400);
  const [label, value] = table.querySelectorAll('th');
  label.getBoundingClientRect = () => rect(100, 80);
  value.getBoundingClientRect = () => cell;
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = new Range();
    range.getClientRects = () => [text];
    return range;
  });
  const start = message.textContent.lastIndexOf(match);
  const clear = revealReplyExcerpt(timeline, message, { start, end: start + match.length, match });
  clear();
  return { scrollLeft: table.scrollLeft, scrollBy: timeline.scrollBy };
}

describe('locating a quote in a wide table', () => {
  afterEach(() => vi.restoreAllMocks());

  it('uncovers the matching header behind the pinned label only when necessary', () => {
    const partial = { cell: rect(140, 110), text: rect(151, 36) };
    expect(locate(partial).scrollLeft).toBe(160);
    expect(locate({ ...partial, pinned: false }).scrollLeft).toBe(200);
    expect(locate({ match: '项目', text: rect(110, 36) }).scrollLeft).toBe(200);
  });

  it('moves only to the right edge and preserves vertical quote navigation', () => {
    const result = locate({ cell: rect(480, 140), text: rect(492, 36, 510) });
    expect(result.scrollLeft).toBe(320);
    expect(result.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 370 }));
  });

  it('uses the actual excerpt within a cell wider than the available space', () => {
    const result = locate({ cell: rect(120, 650), text: rect(580, 40) });
    expect(result.scrollLeft).toBe(320);
    expect(result.scrollBy).not.toHaveBeenCalled();
  });
});

import {describe, expect, it} from 'vitest';
import {assess, compare, summarize} from './budget.mjs';

const run = (feedback, view = 24, ready = 90) => ({
  search:{feedback, view, ready, event:feedback},
});

describe('interaction thresholds', () => {
  it('marks a single spike, without failing a responsive median', () => {
    const [row] = compare([run(168), run(24), run(16)]);
    expect(row).toMatchObject({feedback:24, slowest:168, failures:[]});
    expect(row.notes).toContain('单次反馈超过 100 ms');
  });

  it('checks click, destination and content separately', () => {
    const current = {feedback:50, view:100, ready:380, slowest:50};
    expect(assess(current)).toEqual({failures:[], notes:[]});
    expect(assess({...current, feedback:56}).notes).toHaveLength(1);
    expect(assess({...current, feedback:120, view:101}).failures).toHaveLength(2);
    expect(assess(current, {...current, ready:220}).failures).toContain('内容 慢了 160 ms');
  });

  it('detects regressions below the absolute limits while ignoring frame noise', () => {
    const baseline = Array(3).fill(run(24, 24, 90));
    expect(compare(Array(3).fill(run(40)), baseline)[0].failures).toHaveLength(0);
    expect(compare(Array(3).fill(run(48, 50)), baseline)[0].failures).toHaveLength(2);
    const [earlierReply] = compare(Array(3).fill(run(56, 30, 60)), baseline);
    expect(earlierReply.failures).toHaveLength(0);
    expect(earlierReply.notes).toContain('反馈 慢了 32 ms');
  });

  it('rejects missing measurements or unmatched paths', () => {
    expect(() => summarize([])).toThrow();
    expect(() => summarize([run(24), {}, run(24)])).toThrow();
    expect(() => summarize(Array(3).fill(run(NaN)))).toThrow();
    expect(() => compare(Array(3).fill(run(24)), Array(3).fill({another:run(24).search}))).toThrow();
  });
});

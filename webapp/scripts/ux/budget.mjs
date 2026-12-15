import assert from 'node:assert/strict';

const metrics = ['feedback', 'view', 'ready'];
const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

export function summarize(rounds) {
  assert(rounds.length >= 3 && rounds.length % 2, 'Expected an odd number of rounds (at least three)');
  const names = Object.keys(rounds[0]);
  assert(names.length > 0, 'Empty UX run');
  for (const round of rounds) assert.deepEqual(Object.keys(round).sort(), [...names].sort(), 'Missing UX scenario');
  return Object.fromEntries(names.map(name => {
    const samples = rounds.map(round => round[name]);
    const fields = metrics.map(metric => {
      const values = samples.map(sample => sample[metric]);
      assert(values.every(value => Number.isFinite(value) && value >= 0), name + ': invalid ' + metric);
      return [metric, median(values)];
    });
    return [name, {
      ...Object.fromEntries(fields),
      slowest:Math.max(...samples.map(sample => sample.feedback)),
      estimates:samples.filter(sample => sample.event === undefined).length,
    }];
  }));
}

export function assess(current, baseline) {
  const failures = [];
  const notes = [];
  if (current.feedback > 100) failures.push('反馈超过 100 ms');
  else if (current.feedback > 50) notes.push('反馈未达 50 ms 目标');
  if (current.view > 100) failures.push('界面切换超过 100 ms');
  if (current.slowest > 100 && current.feedback <= 100) notes.push('单次反馈超过 100 ms');
  if (baseline) {
    // Require both absolute and relative changes to avoid failing on frame rounding.
    for (const [metric, label, floor] of [['feedback','反馈',24], ['view','界面',24], ['ready','内容',50]]) {
      const delta = current[metric] - baseline[metric];
      if (delta < floor || delta < baseline[metric] * 0.25) continue;
      // A cached conversation can replace a quick placeholder with the actual reply.
      // Keep this visible for review even when total time to content improved.
      const earlierContent = current.ready < baseline.ready && metric !== 'ready';
      (earlierContent ? notes : failures).push(label + ' 慢了 ' + delta + ' ms');
    }
  }
  return {failures, notes};
}

export function compare(rounds, previous) {
  const current = summarize(rounds);
  const baseline = previous && summarize(previous);
  if (baseline) assert.deepEqual(Object.keys(current).sort(), Object.keys(baseline).sort(), 'Baseline mismatch');
  return Object.entries(current).map(([name, sample]) => ({
    name, ...sample, baseline:baseline?.[name], ...assess(sample, baseline?.[name]),
  }));
}

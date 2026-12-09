import { describe, expect, it, vi } from 'vitest';
import { createSingleFlightRunner } from './single-flight-runner';

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

describe('single flight runner', () => {
  it('starts the first round immediately', () => {
    const run = vi.fn();
    const runner = createSingleFlightRunner(run);

    expect(runner.schedule()).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('drops the signals that arrive while the round is still running', () => {
    const gate = deferred();
    const run = vi.fn(() => gate.promise);
    const runner = createSingleFlightRunner(run);

    runner.schedule();
    runner.schedule();
    runner.schedule();

    expect(run).toHaveBeenCalledTimes(1);
    expect(runner.isRunning()).toBe(true);
  });

  it('lets the next signal through once the round settles', async () => {
    const gate = deferred();
    const run = vi.fn(() => gate.promise);
    const runner = createSingleFlightRunner(run);

    runner.schedule();
    gate.resolve();
    await gate.promise;
    await Promise.resolve();
    await Promise.resolve();

    expect(runner.isRunning()).toBe(false);
    expect(runner.schedule()).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps accepting signals after a failed round', async () => {
    const run = vi.fn(() => Promise.reject(new Error('offline')));
    const runner = createSingleFlightRunner(run);

    runner.schedule();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(runner.isRunning()).toBe(false);
    expect(runner.schedule()).toBe(true);
  });

  it('forgets the round on cancel', () => {
    const gate = deferred();
    const run = vi.fn(() => gate.promise);
    const runner = createSingleFlightRunner(run);

    runner.schedule();
    runner.cancel();

    expect(runner.isRunning()).toBe(false);
    expect(runner.schedule()).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

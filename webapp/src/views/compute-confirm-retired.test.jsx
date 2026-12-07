import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { describe, expect, it } from 'vitest';
import ComputeConfirmRetired, { readRetiredQuoteID } from './compute-confirm-retired';

const QUOTE_ID = 'hpc_0123456789abcdef0123456789abcdef';

async function render(search) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<ComputeConfirmRetired search={search} />);
  });
  return {
    container,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

describe('compute confirm retired page', () => {
  it('accepts only a server-shaped hpc quote id', () => {
    expect(readRetiredQuoteID(`?quote=${QUOTE_ID}`)).toBe(QUOTE_ID);
    expect(readRetiredQuoteID('?quote=hpc_short')).toBe('');
    expect(readRetiredQuoteID('')).toBe('');
  });

  it('sends the visitor back to the conversation instead of a dead end', async () => {
    const { container, unmount } = await render(`?quote=${QUOTE_ID}`);
    try {
      expect(container.textContent).toContain('算力任务确认已经改在对话里完成');
      expect(container.textContent).toContain('回复一句「确认」');
      expect(container.textContent).toContain(QUOTE_ID);
    } finally {
      await unmount();
    }
  });

  it('still explains the new path when the link lost its quote id', async () => {
    const { container, unmount } = await render('');
    try {
      expect(container.textContent).toContain('回复一句「确认」');
      expect(container.querySelector('code')).toBeNull();
    } finally {
      await unmount();
    }
  });
});

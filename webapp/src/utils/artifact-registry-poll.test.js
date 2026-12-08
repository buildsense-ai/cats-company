import { describe, expect, it } from 'vitest';
import { shouldPollArtifactRegistry } from './artifact-registry-poll';

describe('artifact registry polling', () => {
  it('polls while a preview is open on a visible page', () => {
    expect(shouldPollArtifactRegistry({ previewOpen: true, visibilityState: 'visible' })).toBe(true);
  });

  it('stops polling while the tab is hidden', () => {
    expect(shouldPollArtifactRegistry({ previewOpen: true, visibilityState: 'hidden' })).toBe(false);
  });

  it('does not poll without an open preview', () => {
    expect(shouldPollArtifactRegistry({ previewOpen: false, visibilityState: 'visible' })).toBe(false);
    expect(shouldPollArtifactRegistry({ previewOpen: false, visibilityState: 'hidden' })).toBe(false);
  });
});

/**
 * The artifact registry polls while a preview is open. A hidden tab has no
 * preview to keep in sync, so the poll has to stop there instead of
 * re-rendering a conversation nobody is looking at.
 */

export const ARTIFACT_REGISTRY_POLL_MS = 5000;

/**
 * A hidden tab has no visible artifact preview to keep in sync. Polling there
 * only burns CPU on a conversation the user is not looking at.
 */
export function shouldPollArtifactRegistry({ previewOpen, visibilityState }) {
  if (!previewOpen) return false;
  return visibilityState !== 'hidden';
}

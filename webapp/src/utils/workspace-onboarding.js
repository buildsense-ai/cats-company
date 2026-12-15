export const WORKSPACE_ONBOARDING_REFERRED = 'referred';
export const WORKSPACE_ONBOARDING_DISMISSED_VALUE = 'dismissed';
export const WORKSPACE_ONBOARDING_INVITE_REDEEMED = 'invite-redeemed';

export function firstVisitTourStorageKey(userId) {
  return `cc_first_visit_reply_hint:${userId}`;
}

export function workspaceOnboardingStorageKey(userId) {
  const normalizedUserId = String(userId || '').trim();
  return normalizedUserId ? `cc_workspace_onboarding_v1:${normalizedUserId}` : '';
}

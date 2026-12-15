import { api } from '../api';
import { beginOperation } from './session-operations';

export function reviewKey(agentId, request) {
  return ['friend', agentId, request.from_user_id, request.id || request.created_at || ''].join(':');
}

export async function reviewAgentFriend(agentId, request, action) {
  const finish = beginOperation(reviewKey(agentId, request));
  if (!finish) return false;
  try {
    if (action === 'accept') await api.acceptAgentFriend(agentId, request.from_user_id);
    else await api.rejectAgentFriend(agentId, request.from_user_id);
    return finish({ reviewed: true });
  } catch (error) {
    finish();
    throw error;
  }
}

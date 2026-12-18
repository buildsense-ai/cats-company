import { readStorageValue, writeStorageValue } from './storage-access';

const key = uid => 'catsco.tide.model-tasks.v1.' + uid;

export function ownedTaskAgent(agent) {
  return Boolean((agent?.uid || agent?.id) && agent.relation !== 'friend' &&
    agent.is_owner !== false && agent.isOwner !== false &&
    (agent.relation === 'owner' || agent.is_owner === true || agent.isOwner === true));
}

export function taskModelEnabled(uid) {
  return Boolean(uid) && readStorageValue(key(uid)) === '1';
}

export function setTaskModel(uid, enabled) {
  return Boolean(uid) && writeStorageValue(key(uid), enabled ? '1' : '0');
}

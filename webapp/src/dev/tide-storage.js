import { getAuthRevision } from '../api';

// Keep example submissions and interactions out of the signed-in account's persistent storage.
const records = new Map();
export const previewStorage = {
  getItem(key) { return records.get(getAuthRevision() + ':' + key) ?? null; },
  setItem(key, value) { records.set(getAuthRevision() + ':' + key, value); },
};

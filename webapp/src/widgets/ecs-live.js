import { useEffect, useReducer } from 'react';
import { getAuthRevision, getToken, isCurrentAuthSession, isTokenExpired } from '../auth-session';
import { jobEnded, newerSnapshot, readSnapshot, rentalEnded } from './ecs-compute';

// Only mounted cards share data. One timer spaces starts across orders, and
// each order has at most one request, even with many copies in chat history.
const orders = new Map();
let timer, nextStart = 0;

function notify(entry) {
  for (const update of entry.listeners) update();
}

function schedule() {
  clearTimeout(timer);
  if (document.hidden) return;
  let first;
  for (const entry of orders.values()) {
    if (entry.request || entry.stopped || (rentalEnded(entry.rental?.data) && !entry.pending.size)) continue;
    if (!first || first.due > entry.due) first = entry;
  }
  if (!first) return;
  timer = setTimeout(() => {
    if (document.hidden) return;
    nextStart = Date.now() + 600;
    poll(first);
    schedule();
  }, Math.max(0, Math.max(first.due, nextStart) - Date.now()));
}

function merge(entry, data, ids) {
  const { jobs, ...lease } = data;
  const quote_id = entry.order;
  const rental = readSnapshot({ action: 'status', quote_id }, lease);
  if (!rental || !Array.isArray(lease.machines) || !lease.machines.length || lease.machines.length > 32
    || lease.machines.some(m => !m?.spec || typeof m.state !== 'string')
    || !Array.isArray(jobs) || jobs.length > ids.length) throw new Error();
  const updates = new Map();
  for (const item of jobs) {
    const job_id = item.job_id;
    const job = readSnapshot({ action: 'exec_status', quote_id, job_id }, { mode: 'ecs', quote_id, ...item });
    if (!job || !ids.includes(job_id) || updates.has(job_id) || jobEnded(item) !== item.terminal) throw new Error();
    updates.set(job_id, job);
  }
  entry.rental = newerSnapshot(entry.rental, rental);
  for (const id of ids) {
    const job = newerSnapshot(entry.jobs.get(id), updates.get(id));
    entry.jobs.set(id, job);
    // Rotate batches, retaining work that was not found in this read.
    entry.pending.delete(id);
    if (!jobEnded(job.data) && (updates.has(id) || !rentalEnded(entry.rental.data))) entry.pending.add(id);
  }
  entry.stale = updates.size !== ids.length;
}

async function poll(entry) {
  const token = getToken();
  if (!isCurrentAuthSession(token, entry.revision) || isTokenExpired(token)) {
    entry.stopped = entry.stale = true;
    notify(entry);
    return;
  }
  const ids = [...entry.pending].slice(0, 8);
  const params = new URLSearchParams({ quote_id: entry.order });
  for (const id of ids) params.append('job_id', id);
  const request = new AbortController();
  entry.request = request;
  const timeout = setTimeout(() => request.abort(), 10000);
  try {
    const response = await fetch(`/api/ecs-rentals/status?${params}`, {
      mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: request.signal, headers: { Authorization: `Bearer ${token}` },
    });
    if (request.signal.aborted || !isCurrentAuthSession(token, entry.revision)) throw new Error();
    if (response.status !== 200) {
      entry.stopped = [400, 401, 403, 404].includes(response.status);
      throw new Error();
    }
    const data = await response.json();
    if (request.signal.aborted || !isCurrentAuthSession(token, entry.revision) || isTokenExpired(token)) throw new Error();
    merge(entry, data, ids);
  } catch {
    if (entry.request === request) entry.stale = true;
  } finally {
    clearTimeout(timeout);
    if (entry.request === request) {
      entry.request = null;
      entry.failures = entry.stale ? Math.min(entry.failures + 1, 4) : 0;
      const idle = !entry.pending.size && entry.rental?.data.state === 'active';
      entry.due = Date.now() + (entry.stale ? 5000 * 2 ** entry.failures : idle ? 30000 : 5000);
      notify(entry);
      schedule();
    }
  }
}

function cancel(entry) {
  entry.request?.abort();
  entry.request = null;
}

function visibility() {
  for (const entry of orders.values()) {
    if (document.hidden) cancel(entry);
    else if (!entry.stale) entry.due = 0;
  }
  schedule();
}

function reset() {
  for (const entry of orders.values()) cancel(entry);
  orders.clear();
  clearTimeout(timer);
  nextStart = 0;
}

export function useEcsLive(blocks) {
  const [, update] = useReducer(n => n + 1, 0);
  const revision = getAuthRevision();
  const snapshots = blocks.map(b => b.ecs?.snapshot).filter(s => s?.data?.quote_id);
  const orderKey = [...new Set(snapshots.map(s => s.data.quote_id))].sort().join(',');
  // Don't restart a poll for every streamed character or React render.
  const key = JSON.stringify(snapshots.map(({ data: d }) => [d.quote_id, d.job_id, d.state, d.quote_expired,
    d.discard_confirmed, Array.isArray(d.machines) && d.machines.map(m => [m?.state, m?.term_revision, m?.release_requested])]));
  useEffect(() => {
    if (!orderKey) return;
    window.addEventListener('cc:auth-changed', reset);
    window.addEventListener('cc:auth-changed', update);
    document.addEventListener('visibilitychange', visibility);
    const subscribed = new Set();
    const token = getToken();
    if (isCurrentAuthSession(token, revision) && !isTokenExpired(token)) {
      for (const order of orderKey.split(',')) {
        let entry = orders.get(order);
        if (!entry) {
          entry = { order, revision, jobs: new Map(), pending: new Set(), listeners: new Set(), due: 0, failures: 0 };
          orders.set(order, entry);
        }
        entry.listeners.add(update);
        subscribed.add(entry);
      }
    }
    return () => {
      window.removeEventListener('cc:auth-changed', update);
      for (const entry of subscribed) {
        entry.listeners.delete(update);
        if (!entry.listeners.size && orders.get(entry.order) === entry) {
          cancel(entry);
          orders.delete(entry.order);
        }
      }
      if (!orders.size) {
        window.removeEventListener('cc:auth-changed', reset);
        document.removeEventListener('visibilitychange', visibility);
        nextStart = 0;
      }
      schedule();
    };
  }, [orderKey, revision]);

  // A new receipt in a mounted turn must not drop a newer live observation.
  useEffect(() => {
    const changed = new Set();
    for (const snapshot of snapshots) {
      const { quote_id: order, job_id: id } = snapshot.data;
      const entry = orders.get(order);
      if (!entry || entry.revision !== revision) continue;
      if (id) {
        const job = newerSnapshot(snapshot, entry.jobs.get(id));
        entry.jobs.set(id, job);
        if (jobEnded(job.data) && snapshot.data.state !== 'collecting') entry.pending.delete(id);
        else if (!entry.pending.has(id)) {
          entry.pending.add(id);
          entry.due = 0;
        }
      } else entry.rental = newerSnapshot(snapshot, entry.rental);
      changed.add(entry);
    }
    for (const entry of changed) notify(entry);
    schedule();
  }, [key, revision]);
  return orders;
}

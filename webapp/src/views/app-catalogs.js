import { api } from '../api';
import { REQUEST_ERROR_CODE, retryAfterMs } from '../utils/request-error';

const MAX_CONCURRENT = 4;

function ownerID(agent) {
  const value = String(agent.owner_id ?? agent.owner_uid ?? '').trim();
  return /^[1-9]\d*$/.test(value) ? value : '';
}

function groupCatalogs(agents) {
  const groups = new Map();
  for (const agent of agents) {
    const owner = ownerID(agent);
    const key = owner ? `${agent.relation}:${owner}` : `agent:${agent.uid}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(agent);
  }
  return [...groups.values()];
}

function retryDelay(error) {
  if (error?.data?.error === 'artifact_gateway_unauthorized') return 0;
  if (error?.status === 429) return retryAfterMs(error) || 1000;
  if ([408, 502, 503, 504].includes(error?.status)
    || error?.code === REQUEST_ERROR_CODE.TIMEOUT
    || (error?.code === REQUEST_ERROR_CODE.NETWORK && navigator.onLine !== false)) {
    return retryAfterMs(error) || 500;
  }
  return 0;
}

function sleep(ms, signal) {
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

// A friend's bot may outlive its owner configuration. If both the roster and
// the owner window lack metadata, try the authenticated publisher view.
function canReadPublisher(agent, error) {
  return agent.relation === 'friend' && !ownerID(agent)
    && error?.status === 503 && error.data?.error === 'artifact_management_unavailable';
}

// The authenticated ?agent= window returns a whole owner's catalogue. Use
// one window per known owner, never a local ownership claim for permissions.
export async function loadAppCatalogs(agents, signal, onResult) {
  const queue = groupCatalogs(agents);
  let next = 0;
  let resumeAt = 0;
  let throttled = null;
  async function worker() {
    while (!signal.aborted && next < queue.length) {
      const group = queue[next++];
      let publisherOnly = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        while (!signal.aborted && !throttled && resumeAt > Date.now()) await sleep(resumeAt - Date.now(), signal);
        if (signal.aborted) return;
        if (throttled) {
          onResult(group, null, throttled);
          break;
        }
        // An individual Agent can be unavailable even if a sibling window
        // still works. Keep the original group order for card attribution.
        const agent = group[attempt] || group[0];
        let result;
        let failure;
        try {
          result = await api.listArtifactApps(agent.uid, publisherOnly
            ? { agentCatalog: true, signal } : { agentWindow: true, signal });
        } catch (error) {
          if (signal.aborted) return;
          const delay = retryDelay(error);
          if (error?.status === 429) {
            // Do not keep launching requests during a long rate limit.
            if (delay > 10000) throttled = error;
            else resumeAt = Math.max(resumeAt, Date.now() + delay);
          }
          if (attempt === 0 && delay > 0 && delay <= 10000) {
            publisherOnly = canReadPublisher(agent, error);
            if (error.status !== 429) await sleep(delay, signal);
            continue;
          }
          failure = error;
        }
        if (signal.aborted) return;
        // A denied/legacy Agent or a publisher-only dev response tells us
        // nothing about the other Agents. Try their own window separately.
        const single = result?.agentScoped || [400, 403, 404, 405, 501].includes(failure?.status);
        if (single && group.length > 1) queue.push(group.filter(member => member !== agent));
        onResult(single ? [agent] : group, result, failure);
        break;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(queue.length, MAX_CONCURRENT) }, worker));
}

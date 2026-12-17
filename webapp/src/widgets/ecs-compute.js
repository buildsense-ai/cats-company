// ECS tool results contain guidance and one JSON line, sometimes repeated by
// the transport. Never mine prose (or the contents of a log) for a state.
const rentalActions = new Set(['preview', 'quote', 'confirm', 'status', 'release', 'extend', 'shorten']);
const jobActions = new Set(['exec', 'exec_status', 'exec_logs', 'collect', 'list_artifacts']);
const otherActions = new Set(['catalog', 'stock', 'credentials', 'bill_evidence', 'put_file', 'get_file', 'get_artifact']);
const rentalStates = {
  quoted: [1, '待确认'], provisioning: [2, '开通中'], active: [3, '租用中'],
  releasing: [4, '回收中'], awaiting_bill: [4, '待结算'], settled: [4, '已结算'], failed: [null, '租用失败'],
};
const jobStates = {
  queued: [3, '作业排队中'], starting: [3, '作业启动中'], running: [3, '作业运行中'],
  collecting: [4, '收集结果中'], completed: [4, '作业已结束，结果待核验'],
  failed: [null, '作业失败'], timeout: [null, '作业超时'],
};

function parseJSON(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function resultView(content) {
  if (typeof content !== 'string') return content?.mode === 'ecs' ? content : null;
  if (content.length > 512 * 1024) return null;
  let json;
  for (const line of content.split('\n')) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    if (json && json !== text) return null;
    json = text;
  }
  const data = json && parseJSON(json);
  return data?.mode === 'ecs' ? data : null;
}

function isOrderId(id) {
  return typeof id === 'string' && /^ecs_[a-f0-9]{32}$/.test(id);
}

function catalogAvailability({ rental_enabled: enabled, issue, compatible_image_ids: images }) {
  // Discovery-only rows also have an empty image list. Check authorization first.
  if (enabled === false || issue === 'rental_not_enabled') return '仅发现';
  if (issue === 'no_compatible_image' || (enabled === true && Array.isArray(images) && !images.length)) return '无兼容镜像';
  if (enabled === true && !issue && Array.isArray(images) && images.some(id => typeof id === 'string' && id.trim())) return '平台开放';
  return '开放状态未知';
}

// Model fields can also contain a cloud SKU, location or diagnostic. Accept
// hardware model labels only; never derive a model or capacity from a SKU.
export function gpuModel(value) {
  if (typeof value !== 'string' || value.length > 64) return '';
  const model = value.trim().replace(/^(?:NVIDIA|AMD|Intel) +/i, '');
  if (model === 'GPU H') return model;
  return /^(?:(?:GeForce|Tesla|Quadro|Radeon|Instinct|RTX|GTX|PRO|RX|Arc|Ascend) +)*[a-z]{0,3}\d{1,5}[a-z]{0,3}(?:[ -](?:Ti|Super|Ada|Generation|Laptop|GPU|PCIe|SXM\d?|NVL|\d{1,3}G(?:i?B)?))*$/i.test(model)
    ? model : '';
}

function catalogSnapshot(catalog) {
  if (catalog?.provider !== 'aliyun' || !Array.isArray(catalog.flavors) || catalog.flavors.length > 50) return null;
  const rows = [];
  for (const item of catalog.flavors) {
    if (typeof item?.id !== 'string' || !/^ecs\.[a-z\d][a-z\d._-]{0,63}$/i.test(item.id)) continue;
    const count = Number.isSafeInteger(item.gpu_count) && item.gpu_count > 0 ? item.gpu_count : null;
    const model = gpuModel(item.gpu_type);
    if (model || count) rows.push({
      id: item.id, model, count, availability: catalogAvailability(item),
      hardware: { vcpu: item.vcpu, memory_gib: item.ram_gb, gpu_memory_gib: item.gpu_memory_gib },
    });
  }
  // Offsets and totals include CPU rows, and different calls may have different filters.
  const { offset, next_offset, matched_flavors: total } = catalog;
  const paged = (Number.isSafeInteger(offset) && offset > 0) || Number.isSafeInteger(next_offset)
    || (Number.isSafeInteger(total) && total > catalog.flavors.length);
  return { label: '目录已返回', rows, paged, partial: catalog.discovery_partial === true };
}

function readSnapshot(input, result) {
  const data = resultView(result);
  const { action, quote_id: order, job_id: job } = input;
  if (action === 'catalog') return catalogSnapshot(data?.catalog);
  if (!data || typeof data.state !== 'string') return null;
  const isJob = jobActions.has(action);
  if (action === 'preview') {
    if (data.quote_id || order || data.state !== 'quoted') return null;
  } else {
    if (!isOrderId(data.quote_id)) return null;
    if (action === 'quote') {
      if (data.state !== 'quoted' || order) return null;
    } else if (data.quote_id !== order) return null;
  }
  if (isJob) {
    if (typeof job !== 'string' || !/^[\w-]{1,48}$/.test(job) || data.job_id !== job) return null;
  } else if (data.job_id || job || !rentalActions.has(action)) return null;
  const states = isJob ? jobStates : rentalStates;
  if (!Object.hasOwn(states, data.state)) return null;
  const [stage, label] = states[data.state];
  if (data.state === 'quoted') {
    if (!Array.isArray(data.machines) || !data.machines.length || data.machines.length > 32
      || data.machines.some(machine => !machine?.spec || typeof machine.spec !== 'object')) return null;
    if (action === 'preview') return { stage: 0, label: '试算', data };
    if (data.quote_expired === true) return { stage: null, label: '报价已过期', data };
  }
  if (isJob && data.problem === 'remote_unavailable' && stage === 3) {
    return { stage: null, label: '作业状态待核验', data };
  }
  if (isJob && data.state === 'completed' && (data.problem || data.exit_code > 0)) {
    return { stage: null, label: '作业结束，有异常', data };
  }
  return { stage, label, data };
}

// Only use the last local probe in this turn. Generic tool pairing can fall
// back to position, which is not evidence for a hardware comparison.
function localResources(blocks) {
  const call = blocks.findLast(block => block.type === 'tool_use' && block.name === 'local_compute_resources');
  const id = call?.id || call?.tool_use_id;
  if (typeof id !== 'string' || !id.trim()) return null;
  if (blocks.filter(b => b.type === 'tool_use' && (b.id || b.tool_use_id) === id).length !== 1) return null;
  const results = blocks.filter(b => b.type === 'tool_result' && (b.tool_use_id || b.id) === id);
  if (results.length !== 1 || results[0].is_error) return null;
  const content = results[0].content ?? results[0].text;
  const data = typeof content === 'string' ? (content.length <= 65536 && parseJSON(content)) : content;
  if (data?.scope !== 'agent_runtime' || data.ok === false || data.errorCode || data.error
    || typeof data.sampledAt !== 'string' || !Number.isFinite(Date.parse(data.sampledAt))
    || !Number.isSafeInteger(data.cpuLogicalCount) || data.cpuLogicalCount < 1) return null;
  return data;
}

function looksLikeEcs(content) {
  return typeof content === 'string' ? /"mode"\s*:\s*"ecs"/.test(content) : content?.mode === 'ecs';
}

// Reserve these blocks before the generic positional fallback. An unmatched,
// reused or missing tool ID must never turn another tool's result into a quote.
export function ecsToolPairs(blocks) {
  const pairs = new Map();
  const calls = new Map();
  for (const block of blocks) {
    if (block.type !== 'tool_use' || block.name !== 'catsco_compute') continue;
    const input = typeof block.input === 'string' ? parseJSON(block.input) : block.input;
    if (input?.mode !== 'ecs') continue;
    const id = block.id || block.tool_use_id;
    const action = input.action;
    const catalog = action === 'catalog' && input.provider === 'aliyun' && input.catalog_query?.kind !== 'cpu';
    const visible = catalog || rentalActions.has(action) || (jobActions.has(action) && (action !== 'exec' || Boolean(input.job_id)));
    const safeAction = visible || otherActions.has(action) || action === 'exec' ? action : 'unknown';
    const pair = {
      type: 'tool_pair', name: block.name, id, input: { action: safeAction, mode: 'ecs' },
      result: null, isError: false, ecs: { visible, order: action !== 'preview' && action !== 'quote' && isOrderId(input.quote_id) ? input.quote_id : null },
    };
    pairs.set(block, pair);
    if (typeof id === 'string' && id) calls.set(id, { input, pair });
  }
  if (!pairs.size && !blocks.some(block => block.type === 'tool_result' && looksLikeEcs(block.content ?? block.text))) return pairs;
  const seen = new Set();
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;
    const id = block.id || block.tool_use_id;
    if (seen.has(id) && calls.has(id)) calls.set(id, null);
    seen.add(id);
  }
  for (const block of blocks) {
    if (block.type !== 'tool_result') continue;
    const id = block.tool_use_id || block.id;
    const call = calls.get(id);
    if (!call) {
      // History can start in the middle of a credential or file transfer.
      if (calls.has(id) || (!seen.has(id) && (pairs.size || looksLikeEcs(block.content ?? block.text)))) {
        pairs.set(block, { type: 'tool_result_orphan', content: '未匹配的工具结果已隐藏', ecs: { visible: false } });
      }
      continue;
    }
    pairs.set(block, null);
    const { pair, input } = call;
    const result = block.content ?? block.text;
    if (call.received && call.result === result && pair.isError === !!block.is_error) continue;
    pair.isError = !!block.is_error;
    const snapshot = !call.received && !pair.isError && pair.ecs.visible && readSnapshot(input, result);
    pair.ecs.snapshot = snapshot || null;
    pair.result = pair.isError ? '调用失败' : !pair.ecs.visible ? '返回内容已隐藏'
      : snapshot ? snapshot.label : '无法核实返回状态';
    call.received = true;
    call.result = result;
  }
  const preview = [...pairs.values()].find(pair => pair?.input?.action === 'preview' && pair.ecs.snapshot);
  if (preview) preview.ecs.snapshot.local = localResources(blocks);
  return pairs;
}

export function hasEcsCard(item) {
  return item.ecs?.visible;
}

// A WorkingProcess is scoped to one assistant turn. A preview has no order;
// only a verified quote_id can connect a rental to its jobs. Keep the latest
// observation per job, not just the last tool call in the turn.
export function ecsCards(blocks, finished) {
  const estimates = [];
  const orders = new Map();
  const pages = [];
  for (const item of blocks.filter(hasEcsCard)) {
    const { snapshot, order } = item.ecs;
    const action = item.input.action;
    const status = snapshot || {
      stage: null,
      label: item.isError ? '调用失败' : (item.result || finished) ? '状态未知' : '等待回执',
    };
    if (action === 'catalog') {
      pages.push(status);
      continue;
    }
    const key = snapshot?.data.quote_id || order;
    if (!key && (action === 'preview' || action === 'quote')) {
      estimates.push(status);
      continue;
    }
    const id = key || Symbol();
    if (!orders.has(id)) orders.set(id, { order: key, jobs: new Map() });
    const card = orders.get(id);
    card.current = status;
    if (snapshot?.data.job_id) card.jobs.set(snapshot.data.job_id, status);
    else if (snapshot) card.rental = status;
  }
  const cards = [];
  for (const card of orders.values()) {
    if (!card.jobs.size && card.current === card.rental && card.rental.data.state === 'quoted') {
      estimates.push(card.rental);
    } else cards.push(card);
  }
  if (estimates.length || pages.length) {
    const rows = new Map();
    for (const page of pages) {
      for (const row of page.rows || []) rows.set(row.id, row);
    }
    const catalog = pages.length ? {
      rows: [...rows.values()], partial: pages.some(page => page.partial), paged: pages.some(page => page.paged),
      notices: [...new Set(pages.filter(page => !page.rows).map(page => page.label))],
      received: pages.some(page => page.rows),
    } : null;
    cards.unshift({ estimates: estimates.length ? estimates : null, catalog });
  }
  return cards;
}

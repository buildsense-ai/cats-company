// ECS tool results contain guidance and one JSON line, sometimes repeated by
// the transport. Never mine prose (or the contents of a log) for a state.
const rentalActions = new Set(['preview', 'quote', 'confirm', 'status', 'release', 'extend', 'shorten']);
const jobActions = new Set(['exec', 'exec_status', 'exec_logs', 'collect', 'list_artifacts']);
const otherActions = new Set(['catalog', 'stock', 'credentials', 'bill_evidence', 'put_file', 'get_file', 'get_artifact',
  'software_catalog', 'software_resolve', 'software_fetch']);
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

const errors = {
  compute_credit_insufficient: '可用积分不足。请补充积分，或缩短租期、降低配置后重新报价。',
  compute_release_blocked: '上次退机被拦截，仍有未归档结果。当时主机仍在计费，请及时核对租约并补收结果。',
  compute_release_active: '退机被拦截，作业仍在运行或收集结果，主机仍在计费。请等待作业结束并核对结果。',
  compute_quote_expired: '报价已过期，未下单。不代表云机不可用，请重新报价并确认费用。',
  compute_quote_mismatch: '报价与当前请求不符，请核对订单和配置后重新报价。',
  compute_task_not_found: '找不到任务或无权访问，请核对账号、订单和作业编号。',
  compute_action_required: '缺少操作类型，请明确要执行的操作。',
  invalid_compute_rental: '算力请求不符合要求，请核对参数、租约和作业状态。',
  compute_rental_unavailable: '算力服务暂不可用，请稍后先查询订单状态，避免重复下单。',
  compute_term_changed: '租期已变化，本次未调整。请核对当前到期时间和预占积分，避免重复续租。',
  compute_rental_busy: '租期可能已变化或主机正在处理请求。请稍后查询状态，核对到期时间和预占积分，避免重复续租。',
  compute_rental_not_ready: '主机尚未就绪或租期已结束，请核对租约状态。',
  compute_rental_credentials_unavailable: '连接凭据暂不可用，请核对主机状态，仍无法连接时请联系支持。',
  compute_rental_exec_failed: '远程执行失败，请核对主机和作业状态，避免重复执行。',
  compute_rental_file_failed: '文件传输失败，请核对文件大小和读写权限。',
};

// Only an explicit, paired release error can nominate one machine for a live check.
function toolFailure(input, text) {
  if (typeof text !== 'string' || text.length > 65536) return null;
  const code = /^([a-z_]+)(?=:|$)/.exec(text)?.[1];
  if (!Object.hasOwn(errors, code)) return null;
  const failure = { label: errors[code] };
  if (input.action !== 'release' || code !== 'compute_release_blocked' || !isOrderId(input.quote_id)) return failure;
  const target = /^compute_release_blocked: machine_index=(0|[1-9]\d?) job_id=[\w-]{1,48}(?![\w-])/.exec(text);
  if (!target || text.slice(target[0].length).includes('machine_index=')) return failure;
  const index = Number(target[1]);
  if (index < 32 && (input.machine_index === undefined || input.machine_index === index)) failure.blockedIndex = index;
  return failure;
}

export function pendingCounts(job) {
  const counts = job?.pending_counts;
  if (counts && [counts.files, counts.dirs].every(n => Number.isSafeInteger(n) && n >= 0)
    && typeof counts.output === 'boolean' && (counts.files || counts.dirs || counts.output)) return counts;
  const pending = job?.pending_results;
  const files = Array.isArray(pending?.result_files) ? pending.result_files.length : 0;
  const dirs = Array.isArray(pending?.result_dirs) ? pending.result_dirs.length : 0;
  const output = pending?.output_dir === true;
  return files || dirs || output ? { files, dirs, output } : null;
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

export function readSnapshot(input, result) {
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
    pair.ecs.failure = !call.received && block.is_error === true ? toolFailure(input, result) : null;
    const snapshot = !call.received && !pair.isError && pair.ecs.visible && readSnapshot(input, result);
    pair.ecs.snapshot = snapshot || null;
    pair.result = pair.isError ? pair.ecs.failure?.label || '调用失败' : !pair.ecs.visible ? '返回内容已隐藏'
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

export const rentalEnded = data => ['settled', 'failed'].includes(data?.state)
  || (data?.state === 'quoted' && data.quote_expired === true);
export const jobEnded = data => ['completed', 'failed', 'timeout'].includes(data?.state);

// History can be prepended or replayed. A collection can reopen a finished
// job, but queued/running snapshots cannot. Only the server knows its round.
export function newerSnapshot(previous, next) {
  if (!previous || !next) return next || previous;
  const a = previous.data, b = next.data;
  if (a.job_id) {
    if (a.collections != null && b.collections != null && a.collections !== b.collections) {
      return a.collections > b.collections ? previous : next;
    }
    if (jobEnded(a)) {
      if (b.state === 'collecting' && b.collections > 0 && a.collections == null) return next;
      if (!jobEnded(b) || (a.discard_confirmed && !b.discard_confirmed)) return previous;
    } else if (!jobEnded(b) && Object.keys(jobStates).indexOf(b.state) < Object.keys(jobStates).indexOf(a.state)) return previous;
  } else {
    if (rentalEnded(a) && a.state !== 'quoted' && a.state !== b.state) return previous;
    if (Object.keys(rentalStates).indexOf(b.state) < Object.keys(rentalStates).indexOf(a.state)) return previous;
    if (a.state === b.state && (a.quote_expired && !b.quote_expired || (Array.isArray(a.machines) && a.machines.some((m, i) => {
      const other = b.machines?.[i];
      return m?.term_revision > (other?.term_revision ?? 0) || (m?.release_requested && !other?.release_requested)
        || (m?.state === 'ready' && ['planned', 'prepared', 'creating', 'provisioning', 'verified'].includes(other?.state));
    })))) return previous;
  }
  return next;
}

// A WorkingProcess is scoped to one assistant turn. A preview has no order;
// only a verified quote_id can connect a rental to its jobs. Keep the latest
// observation per job, not just the last tool call in the turn.
export function ecsCards(blocks, finished, live = new Map()) {
  const estimates = [];
  const orders = new Map();
  const pages = [];
  for (const item of blocks.filter(hasEcsCard)) {
    const { snapshot, order } = item.ecs;
    const action = item.input.action;
    const status = snapshot || {
      stage: null,
      label: item.isError ? item.ecs.failure?.label || '调用失败' : (item.result || finished) ? '状态未知' : '等待回执',
      blockedIndex: item.ecs.failure?.blockedIndex,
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
    // Keep a blocked target across a follow-up inspection of its outstanding results only.
    const data = snapshot?.data;
    if (status.blockedIndex != null) card.blockedIndex = status.blockedIndex;
    else if (!data?.job_id || data.machine_index !== card.blockedIndex || data.terminal !== true
      || data.discard_confirmed || !pendingCounts(data)) card.blockedIndex = null;
    if (data?.job_id) {
      card.current = newerSnapshot(card.jobs.get(data.job_id), status);
      card.jobs.set(data.job_id, card.current);
    } else if (snapshot) card.current = card.rental = newerSnapshot(card.rental, status);
  }
  const cards = [];
  for (const card of orders.values()) {
    const entry = live.get(card.order);
    if (entry && (card.rental || card.jobs.size)) {
      card.rental = newerSnapshot(card.rental, entry.rental);
      for (const [id, job] of entry.jobs) card.jobs.set(id, newerSnapshot(card.jobs.get(id), job));
      card.stale = entry.stale;
    }
    if (card.current.data) {
      const job = card.jobs.get(card.current.data.job_id);
      card.current = rentalEnded(card.rental?.data) ? card.rental : job || card.rental;
      if (card.rental?.data.state === 'quoted' && card.jobs.size) {
        card.rental = null;
        card.current = job || [...card.jobs.values()].at(-1);
      }
    }
    if (!card.jobs.size && card.current === card.rental && card.rental.data.state === 'quoted') {
      estimates.push(card.stale ? { ...card.rental, stale: true } : card.rental);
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

import React from 'react';
import { ChevronRight, Cpu } from 'lucide-react';
import { useEcsLive } from './ecs-live';
import { ecsCards, ecsToolPairs, gpuModel, pendingCounts, rentalEnded } from './ecs-compute';
import DiscardRelease from './ecs-discard-release';
import './ecs-task-card.css';

const stages = ['评估', '确认', '开通', '运行', '交付 / 结算'];
const valid = value => Number.isSafeInteger(value) && value >= 0;

function credits(value, scale) {
  if (!valid(value) || !valid(scale) || !scale) return '未知';
  return `${(value / scale).toLocaleString('zh-CN', { maximumFractionDigits: 9 })} 积分`;
}

function duration(seconds) {
  if (!valid(seconds) || !seconds) return '未知';
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${seconds} 秒`;
}

function machinesOf(data) {
  return Array.isArray(data?.machines) && data.machines.length <= 32 ? data.machines : [];
}

const capacity = n => Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER;

function hardwareText(hw) {
  if (!hw) return '';
  const { vcpu, memory_gib: ram, gpu_count: count, gpu_type: type, gpu_memory_gib: vram } = hw;
  const model = gpuModel(type);
  const parts = [];
  if (valid(vcpu) && vcpu) parts.push(`${vcpu} 核 vCPU`);
  if (capacity(ram)) parts.push(`内存 ${ram} GiB`);
  if (count === 0) {
    if (!type && !vram) parts.push('无 GPU');
  } else {
    const knownCount = valid(count) && count > 0;
    if (model || knownCount) parts.push(`${model || 'GPU'}${knownCount ? ` × ${count}` : ''}`);
    if (capacity(vram)) parts.push(`单卡显存 ${vram} GiB`);
  }
  return parts.join(' · ');
}

function egressNotice(machine) {
  const provider = machine?.spec?.provider ?? machine?.provider;
  if ((provider && provider !== 'aliyun') || machine?.egress_billing === 'shared_nat') return '';
  switch (machine?.egress_metering) {
    case 'disabled': return '出网计量未启用。预算仅用于预占，无法到量自动回收，未核实流量不计费。';
    case 'pending': return '出网计量等待首个核实样本，暂不能自动执行预算，请自行控制出网。';
    case 'incomplete': return ['releasing', 'awaiting_bill', 'done'].includes(machine.state)
      ? '出网计量不完整。按报价结算只计缺口前的连续样本，后续核实用量仅用于判断到量回收。'
      : '出网计量不完整，预算可能失效。已核实用量到量仍会回收，未核实流量不计费。';
    case 'unknown': return '出网计量能力未知，无法自动执行预算，请自行控制出网。';
    case 'unavailable': return '出网计量不可用。无核实样本，无法自动执行预算，未核实流量不计费。';
    case 'monitoring': return '出网监控中。已核实用量达到预算后开始回收，采样延迟可能导致超额。';
    case 'ended': return '出网监控已结束，按报价结算只计已核实的连续样本。';
    default: return '';
  }
}

function MachineSummary({ machines, showTerms }) {
  const groups = new Map();
  machines.forEach((machine, index) => {
    // Keep distinct offers apart even if their public hardware labels match.
    const spec = machine?.spec;
    const hardware = hardwareText(machine?.hardware);
    const offer = egressNotice(machine);
    const key = JSON.stringify([machine?.provider, spec, hardware, machine?.hourly_units, machine?.max_units, offer]);
    const group = groups.get(key) || { hardware, term: duration(spec?.duration_seconds), numbers: [] };
    group.numbers.push(index + 1);
    groups.set(key, group);
  });
  return [...groups.values()].map(({ hardware, term, numbers }) => <div className="cc-ecs-machine" key={numbers[0]}>
    {numbers.join('、')} 号机 × {numbers.length} 台{showTerms && ` · 租期 ${term}`}
    {hardware ? <div className="cc-ecs-hardware">每台 {hardware}</div> : ' · 硬件未知'}
  </div>);
}

function Batch({ data, number, label, compareLocal }) {
  const machines = machinesOf(data);
  const terms = new Set(machines.map(machine => duration(machine?.spec?.duration_seconds)));
  return <>
    <th scope="row"><strong>{compareLocal && '云主机 · '}方案 {number}</strong>
      <MachineSummary machines={machines} showTerms={terms.size > 1} />
      {label && <small>{label}</small>}
      {machines.some(machine => machine?.spec?.purchase_mode === 'spot') && <small>含抢占式</small>}
    </th>
    <td data-label="租期">{terms.size === 1 ? [...terms][0] : '不等期'}</td>
    <td data-label="整批最高预占">{credits(data.max_units, data.units_per_credit)}</td>
  </>;
}

function Configuration({ data }) {
  const scale = data.units_per_credit;
  const parts = data.reserve_breakdown;
  const machines = machinesOf(data);
  const breakdown = [['租期', parts?.rental_units], ['开通', parts?.startup_units], ['宽限', parts?.grace_units], ['流量', parts?.egress_units]];
  const reconciles = breakdown.every(([, value]) => valid(value))
    && breakdown.reduce((sum, [, value]) => sum + value, 0) === data.max_units;
  const expiry = typeof data.quote_expires_at === 'string' && Date.parse(data.quote_expires_at);
  const meteringNotices = [...new Set(machines.map(egressNotice).filter(Boolean))];
  return <>
    {data.quote_id && <div>报价编号 · {data.quote_id}</div>}
    {data.state === 'quoted' && Number.isFinite(expiry) && <div>报价到期 · {new Date(expiry).toLocaleString('zh-CN')}（本地时间）</div>}
    {machines.map((machine, i) => {
      const spec = machine?.spec;
      const mode = spec?.purchase_mode === 'spot' ? '抢占式，可被回收' : spec?.purchase_mode === 'on_demand' ? '按量' : '';
      const fields = [hardwareText(machine?.hardware) || '硬件未知', mode, `租期 ${duration(spec?.duration_seconds)}`,
        valid(spec?.disk_gib) && `磁盘 ${spec.disk_gib} GiB`, valid(spec?.bandwidth_mbps) && `带宽 ${spec.bandwidth_mbps} Mbps`,
        valid(spec?.egress_budget_gb) && `出网预算 ${spec.egress_budget_gb} GB`,
        valid(machine?.hourly_units) && `${credits(machine.hourly_units, scale)}/小时`,
        valid(machine?.charged_units) ? `单机实扣 ${credits(machine.charged_units, scale)}`
          : valid(machine?.estimated_units) ? `单机预估 ${credits(machine.estimated_units, scale)}（非实扣）`
            : valid(machine?.estimated_compute_units) && `仅计算费预估 ${credits(machine.estimated_compute_units, scale)}（非实扣）`,
        valid(machine?.max_units) && `单机上限 ${credits(machine.max_units, scale)}`];
      return <div key={i}><strong>{i + 1} 号机</strong><div>{fields.filter(Boolean).join(' · ')}</div></div>;
    })}
    {reconciles && <div>整批预占构成 · {breakdown.map(([name, value]) => `${name} ${credits(value, scale)}`).join(' / ')}</div>}
    {meteringNotices.map(notice => <div className="cc-ecs-note" key={notice}>{notice}</div>)}
  </>;
}

function Details({ title, children }) {
  return <details onClick={event => event.stopPropagation()}>
    <summary><ChevronRight size={14} aria-hidden="true" />{title}</summary>
    <div className="cc-ecs-details">{children}</div>
  </details>;
}

function localMemory(bytes) {
  const gib = bytes / (1024 ** 3);
  return gib > 0 && gib < 0.1 ? '< 0.1 GiB' : `${Number(gib.toFixed(1))} GiB`;
}

function LocalRow({ sample }) {
  const { cpuLogicalCount, totalMemoryBytes: total, availableMemoryBytes: available, nvidiaGpus } = sample;
  const parts = [`${cpuLogicalCount} 逻辑核`];
  const hasTotal = valid(total) && total > 0;
  if (hasTotal) parts.push(`内存总量 ${localMemory(total)}`);
  if (valid(available) && (!hasTotal || available <= total)) parts.push(`可用内存 ${localMemory(available)}`);
  const devices = new Map();
  if (Array.isArray(nvidiaGpus) && nvidiaGpus.length <= 64) {
    for (const gpu of nvidiaGpus) {
      const { name, totalMemoryMiB } = gpu || {};
      if (!gpuModel(name)) continue;
      const vram = valid(totalMemoryMiB) && totalMemoryMiB > 0 ? totalMemoryMiB / 1024 : null;
      const key = `${name}:${vram}`;
      const group = devices.get(key) || { gpu_type: name, gpu_count: 0, gpu_memory_gib: vram };
      group.gpu_count++;
      devices.set(key, group);
    }
  }
  return <tr>
    <th scope="row"><strong>本机</strong>
      <div className="cc-ecs-hardware">{parts.join(' · ')}</div>
      {[...devices].map(([key, gpu]) => <div className="cc-ecs-hardware" key={key}>{hardwareText(gpu)}</div>)}
    </th>
    <td data-label="租期">—</td><td data-label="费用">无需租机</td>
  </tr>;
}

function Comparison({ estimates }) {
  const validRows = estimates.filter(row => machinesOf(row.data).length);
  const hasQuote = validRows.some(row => row.data.quote_id);
  const local = validRows.find(row => row.local)?.local;
  return <>
    {validRows.length > 0 && <table className="cc-ecs-comparison" aria-label={local ? '本机与云主机方案对比' : '云主机方案对比'}>
      <thead><tr><th scope="col">机器配置</th><th scope="col">租期</th><th scope="col">整批最高预占</th></tr></thead>
      <tbody>
        {local && <LocalRow sample={local} />}
        {validRows.map(({ data, label }, index) => <tr key={index}>
          <Batch data={data} number={index + 1} label={hasQuote && label} compareLocal={!!local} />
        </tr>)}
      </tbody>
    </table>}
    {estimates.length > 1 && estimates.filter(row => !row.data).map((row, i) => <div className="cc-ecs-note" key={i}>其他方案 · {row.label}</div>)}
    {validRows.length > 0 && <div className="cc-ecs-note">{hasQuote ? '报价未下单' : '仅试算，未下单'} · 最高预占不等于实扣</div>}
    {validRows.some(row => row.data.quote_id && row.data.quote_expired === true) &&
      <div className="cc-ecs-note">报价过期不代表云机不可用。仍需租用时，请让助手重新报价，核对新费用后再确认。</div>}
    {validRows.length > 0 && <Details title="配置与预占明细">
      {validRows.map(({ data, label }, i) => <section key={i}><strong>方案 {i + 1} · {label}</strong><Configuration data={data} /></section>)}
    </Details>}
  </>;
}

const machineStates = {
  planned: '等待开通', prepared: '准备开通', creating: '创建中', provisioning: '开通中', verified: '已核验',
  ready: '已就绪', releasing: '回收中', recovering: '核对资源中', awaiting_bill: '待结算', done: '已结束',
};

const machineProblemText = {
  create_rejected_no_stock: '云主机规格当前缺货，未交付、未收费。请更换可用区、规格或购买模式后重新报价。',
  create_rejected_quota: '云主机受供应商配额限制，未交付、未收费。请联系支持处理配额后再重新报价。',
  create_rejected_invalid: '云主机配置参数不被供应商支持，未交付、未收费。请重新查询目录并调整配置后报价。',
  create_rejected: '云主机开通被供应商拒绝，未交付、未收费。请核对库存提示和配置后重新报价。',
  order_not_created: '云主机订单未生成实例，按未交付处理，预占积分已退还。',
  undelivered: '等待期内未找到已开通资源，按未交付处理，预占积分已退还。',
};

function leaseProblemText(machine) {
  const code = machine?.problem_code;
  return typeof code === 'string' && Object.hasOwn(machineProblemText, code) ? machineProblemText[code] : '';
}

function leaseTime(value) {
  // Accept timestamps with an explicit zone only, never a duration or a quote deadline.
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  return Date.parse(value);
}

function Lease({ machine, number, active }) {
  const due = leaseTime(machine?.due_at);
  const ready = leaseTime(machine?.ready_at);
  const hasDue = Number.isFinite(due) && (!machine.ready_at || ready < due);
  const watch = active && hasDue && machine.state === 'ready' && !machine.release_requested;
  const [now, setNow] = React.useState(Date.now);
  const reminder = leaseTime(machine?.remind_at);
  const warningAt = reminder < due && (!machine?.ready_at || reminder >= ready) ? reminder : due - 5 * 60 * 1000;
  React.useEffect(() => {
    if (!watch) return;
    // Refresh only when crossing a warning boundary. No job ETA or polling.
    const update = () => {
      const time = Date.now();
      setNow(time);
      if (time < due) timer = setTimeout(update, Math.min((time < warningAt ? warningAt : due) - time, 2147483647));
    };
    let timer;
    update();
    return () => clearTimeout(timer);
  }, [watch, due, warningAt]);
  const state = typeof machine?.state === 'string' && Object.hasOwn(machineStates, machine.state) ? machineStates[machine.state] : '';
  const problem = leaseProblemText(machine);
  if (!state && !hasDue && !problem && !machine?.problem) return null;
  return <div>
    {number} 号机{state && ` · ${state}`}
    {hasDue && ` · 到期时间 ${new Date(due).toLocaleString('zh-CN')}（本地时间）`}
    {(problem || machine?.problem) && <small className="cc-ecs-warning">{problem || '主机状态异常，请核对租约和结算回执。'}</small>}
    {watch && now >= warningAt && <small className="cc-ecs-warning">{now >= due
      ? '已到回执中的租期截止时间，请核对最新租约和已归档文件。'
      : '租期临近到期，请先保存检查点和结果。如需续租，请先确认费用。'}</small>}
  </div>;
}

function archiveGap(job, missing, discarded, ended) {
  const counts = [missing.files > 0 && `${missing.files} 个文件`, missing.dirs > 0 && `${missing.dirs} 个目录`]
    .filter(Boolean).join('、');
  const gaps = [missing.output && '默认输出', counts].filter(Boolean).join('及 ');
  if (discarded) return `归档未完成：${gaps}已确认放弃。`;
  if (job.state === 'collecting') return `正在保存结果：${gaps}待确认。`;
  const reason = job.problem === 'artifacts_limit' ? '文件数超过上限，' : '';
  return `归档未完成：${reason}${gaps}尚未保存${ended ? '；租期已结束' : ''}。`;
}

function JobSummary({ job, label, number, showLabel, delivered = false, ended = false }) {
  const files = job.artifacts;
  const known = Array.isArray(files) && files.length <= 32 && files.every(file => file && typeof file === 'object' && !Array.isArray(file));
  const count = valid(job.artifact_count) ? job.artifact_count : known ? files.length : null;
  const missing = pendingCounts(job);
  const discarded = job.discard_confirmed === true;
  if (!showLabel && !missing && !(count || (count === 0 && job.terminal === true))) return null;
  return <div className="cc-ecs-note">
    {showLabel && <>作业 {number}{valid(job.machine_index) && job.machine_index < 32 && ` · ${job.machine_index + 1} 号机`} · {label}</>}
    {missing && <div>{archiveGap(job, missing, discarded, ended)}</div>}
    {count > 0 && <div>{delivered
      ? `已归档 ${count} 个文件，已交付到聊天的产物见上方。`
      : '已归档 ' + count + ' 个文件；如尚未交付，请让助手取回并发送至原会话。'}</div>}
    {count === 0 && job.terminal === true && <div>暂无已归档文件。</div>}
  </div>;
}

function RentalNote({ card, mode = 'full' }) {
  const { rental, current } = card;
  if (!rental) return null;
  const data = rental.data;
  const terminal = ['settled', 'failed'].includes(data?.state);
  const machines = machinesOf(data);
  const showCost = mode === 'full' || mode === 'settlement' || (mode === 'run' && !terminal);
  return <div className="cc-ecs-note">
    {showCost && <>
      {current !== rental && `租约回执：${rental.label} · `}
      {machines.length > 0 && `${machines.length} 台 · `}
      {terminal ? `实扣 ${credits(data.charged_units, data.units_per_credit)}`
        : `整批最高预占 ${credits(data.max_units, data.units_per_credit)}（非实扣）`}
      {!terminal && valid(data.estimated_units) && <div>回执时整批预估 {credits(data.estimated_units, data.units_per_credit)}（非实扣）</div>}
      {terminal && valid(data.released_units) && ` · 释放预占 ${credits(data.released_units, data.units_per_credit)}`}
    </>}
    <MachineSummary machines={machines} showTerms />
    {machines.map((machine, i) => <Lease key={i} machine={machine} number={i + 1} active={data.state === 'active'} />)}
    {data.state === 'provisioning' && <div>请等待主机就绪后再执行作业，避免重复下单。</div>}
    {data.state === 'failed' && <small className="cc-ecs-warning">请核对开通结果和预占释放情况，再决定是否重新下单。</small>}
  </div>;
}

function BlockedNotice({ card }) {
  const index = card.blockedIndex;
  if (index == null || card.current?.blockedIndex != null) return null;
  const ended = rentalEnded(card.rental?.data);
  return <div className="cc-ecs-note">{ended
    ? `此前 ${index + 1} 号机退机未执行，最终费用以结算回执为准。`
    : `此前 ${index + 1} 号机退机未执行，主机当时继续计费。`}</div>;
}

function JobNotes({ card, delivered = false }) {
  const { jobs, current } = card;
  const ended = rentalEnded(card.rental?.data);
  return <>{[...jobs.values()].map((job, i) => <JobSummary key={job.data.job_id} job={job.data} label={job.label}
    number={i + 1} showLabel={jobs.size > 1 || current !== job} delivered={delivered} ended={ended} />)}</>;
}

function DiscardControl({ card }) {
  const { rental, jobs } = card;
  const data = rental?.data;
  const terminal = ['settled', 'failed'].includes(data?.state);
  const machines = machinesOf(data);
  const index = card.blockedIndex;
  const discarded = [...jobs.values()].some(({ data: job }) => job.discard_confirmed === true && job.machine_index === index);
  if (index == null || discarded || terminal || machines[index]?.release_requested) return null;
  return <DiscardRelease key={index} order={card.order} index={index} />;
}

function TaskDetails({ card }) {
  const { rental, jobs } = card;
  if (!rental && jobs.size === 0) return null;
  return <Details title="任务详情">
    {rental ? <Configuration data={rental.data} /> : <div>报价编号 · {card.order}</div>}
    {[...jobs.values()].map(({ data: job, label }, i) => <div key={job.job_id}>
      作业 {i + 1} · {label}{valid(job.machine_index) && job.machine_index < 32 && ` · ${job.machine_index + 1} 号机`}
      {job.terminal === true && valid(job.exit_code) && ` · 退出码 ${job.exit_code}`}
    </div>)}
  </Details>;
}

function Progress({ card }) {
  return <>
    <RentalNote card={card} />
    <BlockedNotice card={card} />
    <JobNotes card={card} />
    <DiscardControl card={card} />
    <TaskDetails card={card} />
  </>;
}

const runActions = new Set([
  'software_catalog', 'software_resolve', 'software_fetch', 'put_file', 'get_file',
  'exec', 'exec_status', 'exec_logs', 'collect', 'list_artifacts', 'get_artifact', 'extend', 'shorten',
]);
const runActionLabels = {
  software_catalog: '查询软件目录', software_resolve: '解析软件包', software_fetch: '获取软件',
  put_file: '上传文件', get_file: '读取文件', exec: '执行命令', exec_status: '查询作业状态',
  exec_logs: '读取作业日志', collect: '收集结果', list_artifacts: '列出产物',
  get_artifact: '取回产物', extend: '延长租期', shorten: '缩短租期',
};
const stagePlaceholders = [
  '尚未进行评估。',
  '尚未确认方案。确认正式报价前不会开通资源。',
  '尚未开通资源。',
  '尚未开始运行作业。',
  '尚未进入交付 / 结算。',
];

function operationsByOrder(blocks) {
  const byOrder = new Map();
  const pairs = (blocks || []).filter(item => item?.type === 'tool_pair' && item.name === 'catsco_compute');
  if (!pairs.length) {
    for (const pair of ecsToolPairs(blocks).values()) {
      if (pair?.type === 'tool_pair' && pair.name === 'catsco_compute') pairs.push(pair);
    }
  }
  for (const pair of pairs) {
    if (pair.input?.mode !== 'ecs') continue;
    const order = pair.ecs?.order;
    const action = pair.input?.action;
    if (!order || !runActions.has(action)) continue;
    const records = byOrder.get(order) || new Map();
    const key = typeof pair.id === 'string' && pair.id ? pair.id : `${action}:${records.size}`;
    if (!records.has(key)) {
      const data = pair.ecs.snapshot?.data;
      const jobId = typeof data?.job_id === 'string' && /^[\w-]{1,48}$/.test(data.job_id) ? data.job_id : '';
      const exitCode = valid(data?.exit_code) ? data.exit_code : null;
      const label = pair.isError ? (pair.result || '调用失败')
        : pair.ecs.snapshot ? (pair.result || '状态未知') : '已调用';
      records.set(key, { key, action, label, jobId, exitCode });
    }
    byOrder.set(order, records);
  }
  return new Map([...byOrder].map(([order, records]) => [order, [...records.values()]]));
}

function OperationLog({ records, card }) {
  const [copied, setCopied] = React.useState('');
  const [showAll, setShowAll] = React.useState(false);
  const earlierCount = Math.max(0, records.length - 1);
  const expanded = showAll && earlierCount > 0;
  const shownRecords = earlierCount > 0 && !expanded ? records.slice(-1) : records;
  React.useEffect(() => {
    if (earlierCount === 0) setShowAll(false);
  }, [earlierCount]);
  if (!records.length) return <div className="cc-ecs-note">运行阶段暂无可核实的工具调用记录。</div>;
  const labelFor = item => item.jobId && card?.jobs?.get(item.jobId)?.label ? card.jobs.get(item.jobId).label : item.label;
  const summary = records.map((item, i) => `${i + 1}. ${runActionLabels[item.action] || item.action} (${item.action}) · ${labelFor(item)}`
    + `${item.jobId ? ` · 作业 ${item.jobId}` : ''}${item.exitCode != null ? ` · 退出码 ${item.exitCode}` : ''}`).join('\n');
  const copy = () => {
    const write = navigator.clipboard?.writeText;
    if (typeof write !== 'function') {
      setCopied('复制失败，请手动选择文本');
      return;
    }
    Promise.resolve(write.call(navigator.clipboard, summary)).then(
      () => setCopied('已复制操作摘要'),
      () => setCopied('复制失败，请手动选择文本'),
    );
  };
  return <div className="cc-ecs-ops">
    <div className="cc-ecs-note">运行操作记录</div>
    {earlierCount > 0 && <button type="button" className="cc-ecs-ops-toggle" aria-expanded={expanded}
      onClick={() => setShowAll(current => !current)}>
      <ChevronRight size={14} aria-hidden="true" />
      {expanded ? `收起更早的 ${earlierCount} 项` : `展开更早的 ${earlierCount} 项`}
    </button>}
    <ul className="cc-ecs-op-list">{shownRecords.map(item => <li key={item.key}>
      <strong>{runActionLabels[item.action] || item.action}</strong>
      <code>{item.action}</code>
      <span>{labelFor(item)}</span>
      {item.jobId && <small>作业 {item.jobId}{item.exitCode != null ? ` · 退出码 ${item.exitCode}` : ''}</small>}
    </li>)}</ul>
    <button type="button" className="cc-ecs-copy" onClick={copy}>复制操作摘要</button>
    {copied && <small className="cc-ecs-copy-status">{copied}</small>}
  </div>;
}

function StageTabs({ currentStage, activeStage, onSelect }) {
  return <ol className="cc-ecs-stages" role="tablist" aria-label="算力阶段">
    {stages.map((name, i) => <li key={name} role="tab"
      aria-selected={i === activeStage}
      aria-current={i === currentStage ? 'step' : undefined}
      className={i > currentStage ? 'is-future' : undefined}
      tabIndex={0}
      onClick={() => onSelect(i)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(i);
        }
      }}>{name}</li>)}
  </ol>;
}

function ConfirmSummary({ card }) {
  const data = card.rental?.data;
  if (!data) {
    return <div className="cc-ecs-note">
      已确认任务{card.order && ` #${card.order.slice(-6)}`}；方案详情未随任务卡片保留。
    </div>;
  }
  const machines = machinesOf(data);
  return <div className="cc-ecs-note">
    <div>用户确认的正式方案 · 最高预占不等于实扣</div>
    {machines.length > 0 && <div>{machines.length} 台 · 整批最高预占 {credits(data.max_units, data.units_per_credit)}（非实扣）</div>}
    <MachineSummary machines={machines} showTerms />
  </div>;
}

function TaskCard({ title, card, estimates, current, evaluations, operations, renderDeliverables = null }) {
  const currentStage = current?.stage ?? null;
  const defaultStage = estimates ? 0 : (currentStage ?? 0);
  const [active, setActive] = React.useState(defaultStage);
  const previousStage = React.useRef(currentStage);
  React.useEffect(() => {
    if (!estimates && currentStage != null && previousStage.current !== currentStage) setActive(currentStage);
    previousStage.current = currentStage;
  }, [currentStage, estimates]);

  let body;
  if (currentStage == null) {
    body = estimates ? <Comparison estimates={estimates} /> : <Progress card={card} />;
  } else if (active > currentStage) {
    body = <div className="cc-ecs-note">{stagePlaceholders[active]}</div>;
  } else if (estimates) {
    if (active === 0) body = <Comparison estimates={estimates} />;
    else {
      const quotes = estimates.filter(row => row.stage === 1);
      body = quotes.length
        ? <Comparison estimates={quotes} />
        : <div className="cc-ecs-note">尚未确认方案。确认正式报价前不会开通资源。</div>;
    }
  } else if (active === 0) {
    body = evaluations?.length
      ? <Comparison estimates={evaluations} />
      : <div className="cc-ecs-note">评估阶段的候选方案未随任务卡片保留，可在原对话中查看。</div>;
  } else if (active === 1) {
    body = <ConfirmSummary card={card} />;
  } else if (active === 2) {
    body = card.rental
      ? <><div className="cc-ecs-section-title">资源开通</div><RentalNote card={card} mode="provision" /></>
      : <div className="cc-ecs-note">开通记录未随任务卡片保留。</div>;
  } else if (active === 3) {
    body = <>
      <RentalNote card={card} mode="run" />
      <OperationLog records={operations} card={card} />
      {card.jobs.size > 0 ? <JobNotes card={card} /> : <div className="cc-ecs-note">暂无作业记录。</div>}
    </>;
  } else {
    body = <>
      <div className="cc-ecs-section">
        <div className="cc-ecs-section-title">产物与交付</div>
        {renderDeliverables && <div className="cc-ecs-deliverables">{renderDeliverables()}</div>}
        {card.jobs.size > 0 ? <JobNotes card={card} delivered={Boolean(renderDeliverables)} /> : <div className="cc-ecs-note">尚未归档作业产物。</div>}
      </div>
      <div className="cc-ecs-section">
        <div className="cc-ecs-section-title">费用结算</div>
        {card.rental ? <RentalNote card={card} mode="settlement" /> : <div className="cc-ecs-note">结算记录未随任务卡片保留。</div>}
      </div>
    </>;
  }

  return <section className="cc-ecs" aria-label={title}>
    <div className="cc-ecs-heading">
      <Cpu aria-hidden="true" size={16} /><strong>{title}</strong>
      {card.order && <span>#{card.order.slice(-6)}</span>}
      <span role="status" className={current?.stage == null ? 'is-uncertain' : ''}>{current?.label}</span>
    </div>
    {currentStage != null && <StageTabs currentStage={currentStage} activeStage={active} onSelect={setActive} />}
    <div className="cc-ecs-stage" role={currentStage != null ? 'tabpanel' : undefined}
      aria-label={currentStage != null ? stages[active] : undefined}>
      {body}
      <span hidden aria-hidden="true" />
    </div>
    {!estimates && currentStage != null && <>
      <BlockedNotice card={card} />
      <DiscardControl card={card} />
      <TaskDetails card={card} />
    </>}
    {(card.stale || estimates?.some(row => row.stale)) && <small className="cc-ecs-warning">暂时无法更新，显示上次已知状态。</small>}
    {card.catalog && <Catalog catalog={card.catalog} embedded />}
  </section>;
}

function Catalog({ catalog, embedded }) {
  const { rows, received, partial, paged, notices } = catalog;
  const title = 'GPU 算力目录';
  const count = rows.length ? `本轮 ${rows.length} 种规格` : '本轮未返回 GPU 规格';
  const scope = [partial && '扫描不完整', paged && '仅统计已返回分页', ...notices].filter(Boolean);
  const status = received ? [count, ...scope] : scope;
  const note = '目录非库存，未返回不代表无货';
  const list = rows.length > 0 && <table aria-label="GPU 规格与平台状态">
    <thead><tr><th scope="col">GPU / 规格</th><th scope="col">张数</th><th scope="col">平台状态</th></tr></thead>
    <tbody>{rows.map(({ id, model, count, availability, hardware }, i) => <tr key={id}>
      <th scope="row"><strong>规格 {i + 1} · {model || '型号未知'}</strong>
        <div className="cc-ecs-hardware">{hardwareText(hardware)}</div>
      </th>
      <td>{count ?? '未知'}</td><td>{availability}</td>
    </tr>)}</tbody>
  </table>;
  if (embedded) {
    const summary = `${title} · ${status.join(' · ')}`;
    if (!list) return <div className="cc-ecs-note">{summary}{received && ` · ${note}`}</div>;
    return <Details title={summary}><div>{note}</div>{list}</Details>;
  }
  return <section className="cc-ecs" aria-label={title}>
    <div className="cc-ecs-heading">
      <Cpu aria-hidden="true" size={16} /><strong>{title}</strong>
      <span role="status" className={rows.length ? '' : 'is-uncertain'}>{status[0]}</span>
    </div>
    {received && <div className="cc-ecs-note">{note}</div>}
    {status.length > 1 && <small className="cc-ecs-warning">{status.slice(1).join(' · ')}</small>}
    {list && <Details title="规格与开放状态">{list}</Details>}
  </section>;
}

export default function EcsTaskCards({ blocks, finished, renderDeliverables = null }) {
  const live = useEcsLive(blocks);
  const cards = ecsCards(blocks, finished, live);
  const estimateCard = cards.find(card => card.estimates);
  const evaluations = estimateCard?.estimates || null;
  const catalog = cards.find(card => card.catalog)?.catalog || null;
  const tasks = cards.filter(card => !card.estimates && !card.catalog);
  const orderIds = new Set(tasks.map(card => card.order).filter(Boolean));
  const mergeIntoTask = tasks.length > 0 && tasks.every(card => card.current?.stage != null);
  const hasUnconfirmedQuote = Boolean(evaluations?.some(row => row?.data?.quote_id && !orderIds.has(row.data.quote_id)));
  const showEstimates = Boolean(evaluations) && (!mergeIntoTask || hasUnconfirmedQuote);
  const shownEstimates = hasUnconfirmedQuote
    ? evaluations.filter(row => !row?.data?.quote_id || !orderIds.has(row.data.quote_id))
    : evaluations;
  const attachCatalog = !showEstimates && Boolean(catalog) && Boolean(evaluations);
  const operations = operationsByOrder(blocks);
  return <>
    {showEstimates && <TaskCard key="estimates" title="算力方案" card={{ catalog }} estimates={shownEstimates}
      current={shownEstimates.find(row => row.stage === 1) || shownEstimates.find(row => row.data) || shownEstimates.at(-1)}
      operations={[]} />}
    {!showEstimates && catalog && !attachCatalog && <Catalog key="catalog" catalog={catalog} />}
    {tasks.map((card, index) => {
      const withCatalog = attachCatalog && index === 0 ? { ...card, catalog } : card;
      const withDeliverables = renderDeliverables && index === tasks.length - 1 ? renderDeliverables : null;
      return <TaskCard key={card.order || index} title="算力任务" card={withCatalog}
        evaluations={evaluations} current={card.current} operations={operations.get(card.order) || []}
        renderDeliverables={withDeliverables} />;
    })}
  </>;
}

import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Cloud,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { AssistantBadge } from './desktop-icons';
import CloudWorkerUpgrade from './cloud-worker-upgrade';
import { isCloudWorkerPending } from '../cloud-worker-pending';
import {
  MINUTE_MS,
  expiryModeLabel,
  formatDate,
  isUrgentExpiry,
  lifecycleStateLabel,
  remainingLabel,
  remainingUntil,
} from './cloud-worker-lifecycle';

const CLOUD_STATUS_META = {
  provisioning: { label: '实例创建中', tone: 'info' },
  creating: { label: '实例创建中', tone: 'info' },
  running: { label: '运行中', tone: 'ok' },
  online: { label: '在线', tone: 'ok' },
  offline: { label: '离线', tone: 'muted' },
  stopped: { label: '已停止', tone: 'warn' },
  shelve: { label: '已暂停，保留数据', tone: 'warn' },
  shelved: { label: '已暂停，保留数据', tone: 'warn' },
  expired: { label: '已到期，等待续费', tone: 'warn' },
  freezing: { label: '冻结保留中', tone: 'warn' },
  frozen: { label: '冻结保留中', tone: 'warn' },
  unsubscribed: { label: '已释放', tone: 'danger' },
  released: { label: '实例已释放', tone: 'danger' },
  deleted: { label: '实例已释放', tone: 'danger' },
  missing: { label: '实例不存在', tone: 'danger' },
  error: { label: '异常', tone: 'danger' },
  failed: { label: '异常', tone: 'danger' },
  unavailable: { label: '状态暂不可用', tone: 'muted' },
  unknown: { label: '状态未知', tone: 'muted' },
};

const statusMeta = (status) => (
  CLOUD_STATUS_META[String(status || '').toLowerCase()]
  || CLOUD_STATUS_META.unknown
);

// A shared-container worker answers "missing" while its container is still
// being created: the roster row exists (the tenant name is persisted before
// provisioning) but the cluster has nothing to report yet. Rendering that as a
// red "实例不存在" made every purchase look broken for the ~25 seconds the
// provision takes, and the buyer's first instinct is to refresh or buy again.
const displayStatus = (worker) => (isCloudWorkerPending(worker)
  && ['missing', 'unavailable', ''].includes(String(worker?.cloud_status || '').toLowerCase())
  ? 'provisioning'
  : worker?.cloud_status);

const isSharedWorker = (worker) => worker.deployment_profile === 'packed_shared' || worker.backend === 'packed';

const cloudLifecycleHint = (worker) => {
  const normalized = String(worker.cloud_status || '').toLowerCase();
  if (['shelve', 'shelved', 'expired', 'freezing', 'frozen'].includes(normalized)) {
    // retain_data 是后端写死的「不因套餐到期删数据」承诺：暂停只是停算力，
    // 既不是免费算力，也不会自己清理，只有显式删除才真的删。
    if (worker.retain_data) {
      return '机器已暂停：文件和历史记录继续保留，不会因套餐到期自动删除；暂停期间不提供算力，不等同免费算力；需要清理时请显式删除。';
    }
    const retention = worker.retention_days > 0 ? `普通机器停服后通常保留 ${worker.retention_days} 天，` : '';
    return `机器已到期或暂停，${retention}实际以这台机器自己的到期与保留截止为准；请在套餐页确认可续费的同类机器权益，或联系管理员单独延长机器期限。`;
  }
  if (['unsubscribed', 'released', 'deleted'].includes(normalized)) {
    return '云托管员工已经释放，无法通过续费恢复；请联系支持清理旧记录。';
  }
  return '';
};

const cloudActionsBlocked = (status) => (
  ['shelve', 'shelved', 'expired', 'freezing', 'frozen', 'unsubscribed', 'released', 'deleted', 'missing']
    .includes(String(status || '').toLowerCase())
);

const parseVersion = (value) => {
  const match = String(value || '').trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
};

const compareVersions = (left, right) => {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
};

const CLOUD_ACTION_LABELS = {
  update: '正在更新应用版本，期间员工会短暂离线，请保持页面打开',
  rollback: '正在回滚应用版本，期间员工会短暂离线，请保持页面打开',
  reset: '正在原实例内重装基础镜像，所有数据会被清空，请勿关闭或重复提交',
};

// Do not render an exhausted quota as `0/1`: users can read that as a
// remaining slot. The managed-hosting switch should describe the actionable
// state in plain language.
const cloudHostingSummary = (quota, quotaError) => {
  if (quotaError) return '云端状态查询失败，请稍后重试';
  if (!quota || !quota.enabled) return '云端部署当前未开放，请联系管理员开通';
  const remaining = Number(quota.remaining);
  return remaining > 0
    ? `云托管员工（剩余 ${remaining} 次创建权益）`
    : '云托管员工创建权益已用完';
};

/**
 * 云托管专属面板 —— 当创建助手的「部署方式」选中云托管时替换自托管表单。
 * 聚合云托管创建权益、创建云托管员工、以及已有云托管员工的管理
 * （版本/更新/回滚/重置），全部走云控制面。
 */
const randomCode = () => String(Math.floor(1000 + Math.random() * 9000));

export default function CloudWorkerPanel({
  quota,
  quotaError,
  queue = null,
  workers = [],
  images = [],
  imagesByWorker = null,
  releases = [],
  actions = null,
  actioning = null,
  focusedWorker = null,
  showHostingSwitch = true,
  onCreate,
  creation,
  draftName,
  onNameChange,
  onUpdate,
  onRollback,
  onReset,
  onSwitchMode,
}) {
  const [localName, setLocalName] = useState('');
  const name = creation?.pending ? creation.name : draftName ?? localName;
  const setName = onNameChange || setLocalName;
  const [submitting, setCreating] = useState(false);
  const creating = submitting || !!creation?.pending;
  const [createError, setCreateError] = useState('');
  const [updateSelections, setUpdateSelections] = useState({});
  const [rollbackSelections, setRollbackSelections] = useState({});
  const [imageSelections, setImageSelections] = useState({});
  // Reset captcha flow: tenant being confirmed / its code / typed input / mismatch
  const [resetConfirming, setResetConfirming] = useState(null);
  const [resetCodes, setResetCodes] = useState({});
  const [resetInputs, setResetInputs] = useState({});
  const [resetErrors, setResetErrors] = useState({});
  const focusedWorkerRef = useRef(null);
  // 到期 / 保留截止的剩余天小时每分钟重算一次；卸载时清掉计时器，
  // 面板关闭后不留后台 interval。
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), MINUTE_MS);
    return () => window.clearInterval(timer);
  }, []);

  // Missing action metadata means an older backend; preserve compatibility
  // during a rolling web/server deployment. Explicit false always disables.
  const actionAvailable = (action) => actions?.[action] !== false;
  const canCreate = Boolean(
    quota && quota.enabled && quota.remaining > 0 && actionAvailable('create') && !queue?.queued && !creation?.uncertain,
  );
  const usedPct = quota && quota.total > 0
    ? Math.min(100, Math.round((quota.used / quota.total) * 100))
    : 0;
  // A worker that has not connected yet may still be provisioning right after
  // a purchase or a create click (the credit is already reserved). Only fresh
  // workers count: an established worker that dropped offline, or a
  // self-hosted assistant, must not be shown as "创建中".
  const hasPendingWorker = (workers || []).some((worker) => isCloudWorkerPending(worker));

  // Available image versions (deduplicated, order from the control plane).
  const imageVersions = [...new Set(
    (images || []).map((img) => img?.version).filter(Boolean),
  )];
  const workerImageVersions = (worker) => imagesByWorker == null
    ? imageVersions
    : [...new Set((imagesByWorker[worker.tenant_name] || []).map(image => image?.version).filter(Boolean))];
  const releaseVersions = [...new Set(
    (releases || []).map((release) => release?.version).filter(Boolean),
  )];
  const activeAction = typeof actioning === 'string'
    ? { name: actioning, action: 'update' }
    : (actioning || {});
  const hasActiveAction = Boolean(activeAction.name);
  const requestedWorkerUid = String(focusedWorker?.workerUid || focusedWorker?.uid || '').trim();
  const requestedTenantName = String(
    focusedWorker?.tenantName || focusedWorker?.tenant_name || '',
  ).trim();
  const focusedWorkerKey = (() => {
    const byUID = requestedWorkerUid && workers.find((worker) => (
      String(worker.id || worker.uid || '') === requestedWorkerUid
    ));
    const matched = byUID || (requestedTenantName && workers.find((worker) => (
      String(worker.tenant_name || '') === requestedTenantName
    )));
    return matched ? String(matched.tenant_name || matched.id || matched.uid) : '';
  })();

  useEffect(() => {
    if (!focusedWorkerKey || !focusedWorkerRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => {
      focusedWorkerRef.current?.focus({ preventScroll: true });
      focusedWorkerRef.current?.scrollIntoView?.({ block: 'center', behavior: 'auto' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusedWorkerKey]);

  const handleSubmit = async () => {
    const displayName = name.trim();
    if (!displayName || creating || hasActiveAction || !canCreate) return;
    setCreating(true);
    setCreateError('');
    try {
      await onCreate(displayName);
      if (!onNameChange) setLocalName('');
    } catch (e) {
      // 显示按错误码分类后的提示（具体技术原因只在后端日志）
      setCreateError(e?.message || '云端资源创建失败，请稍后重试或联系管理员');
    } finally {
      setCreating(false);
    }
  };

  const beginReset = (tenantName) => {
    setResetErrors({});
    setResetCodes((prev) => (prev[tenantName] ? prev : { ...prev, [tenantName]: randomCode() }));
    setResetConfirming(tenantName);
  };

  const cancelReset = () => {
    setResetConfirming(null);
    setResetInputs({});
    setResetErrors({});
  };

  const confirmReset = (worker) => {
    const tenantName = worker.tenant_name;
    const code = resetCodes[tenantName];
    const input = (resetInputs[tenantName] || '').trim();
    if (!code || input !== code) {
      setResetErrors({ [tenantName]: true });
      return;
    }
    const imageVersions = workerImageVersions(worker);
    const selected = imageSelections[tenantName] || worker.cloud_version;
    const version = imageVersions.includes(selected) ? selected : (imageVersions[0] || '');
    if (!version) { setResetErrors({ [tenantName]: true }); return; }
    Promise.resolve(onReset(worker, version, { verified: true }))
      .then(cancelReset, () => {});
  };

  const quotaNote = queue && queue.queued ? (
    <p className="cc-cloud-quota-wait">
      <RefreshCw size={13} /> 高峰期排队中{Number(queue.position) > 0 ? `，前面还有 ${Number(queue.position)} 位` : ''}
      ，轮到时自动开工，无需重复提交
    </p>
  ) : quotaError ? (
    <p className="cc-cloud-quota-err"><AlertCircle size={13} /> 云端状态查询失败，请稍后重试</p>
  ) : !actionAvailable('create') ? (
    <p className="cc-cloud-quota-err"><AlertCircle size={13} /> 云端创建服务尚未配置，请联系管理员</p>
  ) : (!quota || !quota.enabled) ? (
    <p className="cc-cloud-quota-err"><AlertCircle size={13} /> 云端部署当前未开放，请联系管理员开通</p>
  ) : quota.remaining <= 0 ? (
    hasPendingWorker ? (
      <p className="cc-cloud-quota-wait"><RefreshCw size={13} /> 已有云托管员工尚未上线（正在创建中或当前离线）；上线后即可使用。</p>
    ) : (
      <p className="cc-cloud-quota-err"><AlertCircle size={13} /> 云托管员工创建权益已用完；可购买含共享机器的套餐，或联系管理员单独补发机器权益。</p>
    )
  ) : (
    <>
      <div className="cc-cloud-quota-bar"><i style={{ width: `${usedPct}%` }} /></div>
      <p>还可使用 <b>{quota.remaining}</b> 次创建权益</p>
    </>
  );

  return (
    <div className="cc-cloud-panel">
      {/* 部署方式：云托管面板自带切换入口，切回自托管恢复原表单（管理视图可隐藏） */}
      {showHostingSwitch && (
        <fieldset className="cc-agent-hosting" disabled={creating}>
          <legend><span><Zap size={16} /></span>部署方式 <small>高级设置</small></legend>
          <label>
            <input
              type="radio"
              name="hosting"
              checked={false}
              onChange={() => { if (onSwitchMode) onSwitchMode(); }}
            />
            <span><strong>自托管</strong><small>生成本地身份 Key，后续连接你的服务。</small></span>
          </label>
          <label className="active">
            <input
              type="radio"
              name="hosting"
              checked
              readOnly
              onChange={() => {}}
            />
            <span>
              <strong>云托管</strong>
              <small>{cloudHostingSummary(quota, quotaError)}</small>
            </span>
          </label>
        </fieldset>
      )}

      {/* 配额与说明 */}
      {showHostingSwitch && <p className="cc-cloud-create-hint">云托管沿用名称、角色和用途。请在创建后为云端助手添加技能。</p>}
      {creation?.error && (!createError || !canCreate) && <p role="alert" className="cc-cloud-create-error">{creation.error}</p>}
      <section className="cc-cloud-quota" aria-label="云托管创建权益">
        <div className="cc-cloud-quota-head">
          <div><Cloud size={16} /> <strong>云托管创建权益</strong></div>
          <span>{quota ? `${quota.used}/${quota.total} 已使用` : '—'}</span>
        </div>
        {quotaNote}
      </section>

      {/* 创建云托管员工 */}
      <section className="cc-agent-create-card cc-cloud-create-card">
        <h3><PlusCircle size={17} /> 创建云托管员工</h3>
        {canCreate ? (
          <>
            <label>
              <span>员工名称 <b>*</b></span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：云端审查助手"
                className="oc-auth-input"
                disabled={creating || hasActiveAction}
                maxLength={40}
              />
            </label>
            <button
              type="button"
              className="oc-btn oc-btn-primary cc-cloud-create-submit"
              onClick={handleSubmit}
              disabled={creating || hasActiveAction || !name.trim()}
            >
              {creating ? <><RefreshCw size={14} className="cc-spin" /> 正在供给云端实例...</> : '创建云托管员工'}
            </button>
            {creating && (
              <p className="cc-cloud-create-hint">
                正在创建云端实例并部署，通常需要 1-3 分钟，请稍候…
              </p>
            )}
            {createError && (
              <p className="cc-cloud-create-error"><AlertCircle size={13} /> {createError}</p>
            )}
            {!creating && !createError && (
              <p className="cc-cloud-create-hint">
                按可用创建权益提供对应的云端运行环境并自动部署。已有 ECS 和共享机各自保留原配置与期限。
              </p>
            )}
          </>
        ) : (
          <p className={hasPendingWorker ? 'cc-cloud-quota-wait' : 'cc-cloud-quota-err'}>
            {creation?.uncertain ? '正在核对创建状态，请稍后查看列表。'
              : queue?.queued ? '已加入创建队列。'
              : quotaError ? '云端状态查询失败，暂时无法创建。'
              : (!actionAvailable('create')
                  ? '云端创建服务尚未配置，请联系管理员。'
                  : hasPendingWorker
                    ? '已有云托管员工尚未上线（正在创建中或当前离线）；上线后即可使用。'
                    : '配额已用完或未开放，暂时无法继续创建。')}
          </p>
        )}
      </section>

      {/* 已有云托管员工 */}
      <section aria-label="已有云托管员工">
        <div className="cc-cloud-workers-head">
          <h3><Server size={16} /> 已有云托管员工</h3>
          <span>{workers.length} 个 · 应用发布 {releaseVersions.length} 个 · 基础镜像 {imageVersions.length} 个</span>
        </div>

        {workers.length === 0 ? (
          <div className="cc-cloud-empty">
            <AssistantBadge size={36} strokeWidth={1.5} />
            <strong>还没有云托管员工</strong>
            <p>在上方输入名称并创建，云端实例供给完成后会出现在这里。</p>
          </div>
        ) : (
          <div className="cc-cloud-worker-list">
            {workers.map((worker) => {
              const imageVersions = workerImageVersions(worker);
              const id = worker.id || worker.uid;
              const workerKey = String(worker.tenant_name || id);
              const isFocusedWorker = workerKey === focusedWorkerKey;
              const meta = statusMeta(displayStatus(worker));
              const shownStatus = displayStatus(worker);
              const lifecycleHint = worker.trial_notice || cloudLifecycleHint(worker);
              const managementBlocked = cloudActionsBlocked(worker.cloud_status);
              const remoteActing = worker.cloud_operation_status === 'running';
              const acting = activeAction.name === worker.tenant_name || remoteActing;
              const confirming = activeAction.name === worker.tenant_name && activeAction.phase === 'confirming';
              const actionName = activeAction.name === worker.tenant_name
                ? activeAction.action
                : (remoteActing ? worker.cloud_operation_action : '');
              // 已释放/已删除的机器不再有可续费恢复的期限，也不再谈保留承诺。
              const releasedWorker = ['unsubscribed', 'released', 'deleted']
                .includes(String(shownStatus || '').toLowerCase());
              const currentVersion = parseVersion(worker.app_version);
              const upgradeVersions = currentVersion
                ? releaseVersions.filter((version) => compareVersions(version, worker.app_version) > 0)
                : [];
              const rollbackVersions = currentVersion
                ? releaseVersions.filter((version) => compareVersions(version, worker.app_version) < 0)
                : [];
              const updateTarget = updateSelections[worker.tenant_name] || upgradeVersions[0] || '';
              const rollbackTarget = rollbackSelections[worker.tenant_name] || rollbackVersions[0] || '';
              const imageTarget = (imageVersions.includes(imageSelections[worker.tenant_name]) ? imageSelections[worker.tenant_name] : '')
                || (imageVersions.includes(worker.cloud_version) ? worker.cloud_version : '')
                || imageVersions[0] || '';
              return (
                <div
                  key={worker.tenant_name || id}
                  ref={isFocusedWorker ? focusedWorkerRef : null}
                  className={`cc-cloud-worker${isFocusedWorker ? ' is-focused' : ''}`}
                  data-focused-worker={isFocusedWorker ? 'true' : undefined}
                  tabIndex={isFocusedWorker ? -1 : undefined}
                  aria-busy={acting ? 'true' : undefined}
                >
                  <div className="cc-cloud-worker-head">
                    <div className="cc-cloud-worker-avatar">
                      {(worker.display_name || worker.username || '?').charAt(0).toUpperCase()}
                    </div>
                    <div className="cc-cloud-worker-name">
                      <strong>{worker.display_name}</strong>
                      <small>
                        @{worker.username} · uid {id}
                        <span className="cc-cloud-worker-backend" title={isSharedWorker(worker) ? '运行在共享集群中，机器期限独立显示' : '机器形态以已登记配置为准'}>
                          {isSharedWorker(worker) ? '共享机' : worker.deployment_profile || worker.backend ? '独享 ECS' : '机器形态待确认'}
                        </span>
                      </small>
                    </div>
                    <span className={`cc-cloud-worker-status ${meta.tone}`}>
                      {meta.label}
                    </span>
                  </div>

                  <div className="cc-cloud-worker-meta">
                    <span>员工连接 <b>{worker.runtime_status === 'connected'
                      ? '已连接'
                      : worker.runtime_status === 'not_connected'
                        ? (['provisioning', 'creating'].includes(String(shownStatus || '').toLowerCase())
                          ? '启动中，通常 1 分钟内上线'
                          : '未连接，等待上线')
                        : '暂未确认'}</b></span>
                    <span>应用版本 <b>{worker.app_version || '暂未读取'}</b></span>
                    <span>基础镜像 <b>{worker.cloud_version || '暂未读取'}</b></span>
                    {(worker.package_expires_at || worker.expiry_mode === 'permanent' || worker.expiry_mode === 'follow_plan') && (() => {
                      const span = remainingUntil(worker.package_expires_at, nowMs);
                      const urgent = isUrgentExpiry(span);
                      const stateLabel = lifecycleStateLabel(worker.lifecycle_state);
                      const modeLabel = expiryModeLabel(worker.expiry_mode);
                      const renewalLabel = worker.expiry_mode === 'follow_plan'
                        ? (worker.cats_auto_renew === true ? 'Cats 自动续费已开启'
                          : worker.cats_auto_renew === false ? 'Cats 自动续费未开启' : '续费状态待确认')
                        : '';
                      return (
                        <span>
                          机器到期时间{' '}
                          <b style={urgent ? { color: 'var(--v3-danger, #d33)' } : undefined}>
                            {formatDate(worker.package_expires_at) || (worker.expiry_mode === 'permanent' ? '长期有效' : '待同步')}
                            {span.known ? `（${remainingLabel(span)}）` : ''}
                          </b>
                          {[stateLabel, worker.expiry_mode === 'permanent' && !span.known ? '' : modeLabel, renewalLabel].filter(Boolean).map(label => ` · ${label}`).join('')}
                        </span>
                      );
                    })()}
                    {/* 数据保留截止只认后端给的 delete_after；没有真实截止时不编一个
                        日期，只说明这一台按什么规则处理。已释放/已删除不再谈保留。 */}
                    {worker.delete_after ? (() => {
                      const span = remainingUntil(worker.delete_after, nowMs);
                      return (
                        <span>
                          数据保留截止 <b>{formatDate(worker.delete_after)}（{remainingLabel(span)}）</b>
                        </span>
                      );
                    })() : releasedWorker ? null : worker.retain_data ? (
                      <span>数据保留 <b>不会因套餐到期自动删除</b></span>
                    ) : worker.retention_days > 0 ? (
                      <span>数据保留 <b>普通机器停服后通常 {worker.retention_days} 天，以逐台截止为准</b></span>
                    ) : null}
                    {!worker.app_version && !worker.cloud_version && !worker.cloud_image_id && (
                      <span>
                        {['provisioning', 'creating'].includes(String(shownStatus || '').toLowerCase())
                          ? '实例创建完成后显示版本信息'
                          : '暂未读取到版本信息'}
                      </span>
                    )}
                  </div>
                  {lifecycleHint && (
                    <p className="cc-cloud-version-hint"><AlertCircle size={13} /> {lifecycleHint}</p>
                  )}

                  {isSharedWorker(worker) && !managementBlocked && actionAvailable('upgrade') && (
                    <CloudWorkerUpgrade worker={worker} disabled={hasActiveAction || acting} />
                  )}

                  <div className="cc-cloud-worker-controls">
                    <div className="cc-cloud-version-controls">
                      <label className="cc-cloud-version-field">
                        <span>更新版本</span>
                        <select
                          className="cc-cloud-version-select cc-cloud-update-version-select"
                          value={updateTarget}
                          disabled={hasActiveAction || managementBlocked || upgradeVersions.length === 0 || !actionAvailable('update')}
                          onChange={(e) => setUpdateSelections((prev) => ({ ...prev, [worker.tenant_name]: e.target.value }))}
                          title={!currentVersion ? '当前应用版本未知，无法判断可更新版本' : (upgradeVersions.length === 0 ? '暂无高于当前版本的应用发布' : '仅显示高于当前应用版本的发布')}
                        >
                          {upgradeVersions.length === 0 ? (
                            <option value="">{currentVersion ? '暂无更高版本' : '当前版本未知'}</option>
                          ) : (
                            upgradeVersions.map((v) => <option key={v} value={v}>{v}</option>)
                          )}
                        </select>
                      </label>

                      <label className="cc-cloud-version-field">
                        <span>回滚版本</span>
                        <select
                          className="cc-cloud-version-select cc-cloud-rollback-version-select"
                          value={rollbackTarget}
                          disabled={hasActiveAction || managementBlocked || rollbackVersions.length === 0 || !actionAvailable('rollback')}
                          onChange={(e) => setRollbackSelections((prev) => ({ ...prev, [worker.tenant_name]: e.target.value }))}
                          title={!currentVersion ? '当前应用版本未知，无法判断可回滚版本' : (rollbackVersions.length === 0 ? '暂无低于当前版本的应用发布' : '仅显示低于当前应用版本的发布')}
                        >
                          {rollbackVersions.length === 0 ? (
                            <option value="">{currentVersion ? '暂无更低版本' : '当前版本未知'}</option>
                          ) : (
                            rollbackVersions.map((v) => <option key={v} value={v}>{v}</option>)
                          )}
                        </select>
                      </label>

                      <label className="cc-cloud-version-field">
                        <span>基础镜像</span>
                        <select
                          className="cc-cloud-image-select"
                          value={imageTarget}
                          disabled={hasActiveAction || managementBlocked || imageVersions.length === 0 || !actionAvailable('reset')}
                          onChange={(e) => setImageSelections((prev) => ({ ...prev, [worker.tenant_name]: e.target.value }))}
                          title={imageVersions.length === 0 ? '暂无可用基础镜像' : '仅重置实例时使用，重置会清空数据'}
                        >
                          {imageVersions.length === 0 ? (
                            <option value="">暂无基础镜像</option>
                          ) : (
                            imageVersions.map((v) => <option key={v} value={v}>{v}</option>)
                          )}
                        </select>
                      </label>
                    </div>
                    <p className="cc-cloud-version-hint">更新只显示更高版本；回滚只显示更低版本；基础镜像用于重置并会清空数据。</p>

                    <div className="cc-cloud-worker-actions">
                    <button
                      type="button"
                      className="oc-btn oc-btn-primary"
                      onClick={() => onUpdate(worker, updateTarget)}
                      disabled={hasActiveAction || managementBlocked || !updateTarget || !actionAvailable('update')}
                      title={managementBlocked ? '实例到期冻结或已经释放，当前不能更新' : (!actionAvailable('update') ? '云端更新服务尚未配置' : (!updateTarget ? '暂无高于当前版本的应用发布，无法更新' : '更新到所选应用版本，保留当前数据'))}
                    >
                      {actionName === 'update' ? <><RefreshCw size={13} className="cc-spin" /> 更新中...</> : <><ArrowUpCircle size={13} /> 更新</>}
                    </button>

                    <button
                      type="button"
                      className="oc-btn oc-btn-default"
                      onClick={() => onRollback(worker, rollbackTarget, { fromPanel: true })}
                      disabled={hasActiveAction || managementBlocked || !rollbackTarget || !actionAvailable('rollback')}
                      title={managementBlocked ? '实例到期冻结或已经释放，当前不能回滚' : (!actionAvailable('rollback') ? '云端回滚服务尚未配置' : (!rollbackTarget ? '暂无低于当前版本的应用发布，无法回滚' : '回滚到所选应用版本，保留当前数据'))}
                    >
                      {actionName === 'rollback' ? <><RefreshCw size={13} className="cc-spin" /> 回滚中...</> : <><RotateCcw size={13} /> 回滚</>}
                    </button>

                    {resetConfirming === worker.tenant_name ? (
                      <div className="cc-cloud-reset-confirm">
                        <p className="cc-cloud-reset-confirm-title">
                          <ShieldAlert size={13} /> 重置「{worker.display_name}」会在原实例内使用基础镜像 {imageTarget} 重装系统盘，并清空全部数据
                        </p>
                        <p className="cc-cloud-reset-confirm-warning">此操作不可撤销，员工会暂时离线。请核对镜像版本后输入验证码完成二次确认。</p>
                        <p className="cc-cloud-reset-confirm-code">
                          验证码 <b>{resetCodes[worker.tenant_name]}</b>
                        </p>
                        <div className="cc-cloud-reset-confirm-input">
                          <input
                            type="text"
                            value={resetInputs[worker.tenant_name] || ''}
                            onChange={(e) => {
                              setResetInputs((prev) => ({ ...prev, [worker.tenant_name]: e.target.value }));
                              setResetErrors({});
                            }}
                            placeholder="输入验证码"
                            disabled={hasActiveAction}
                          />
                          <button
                            type="button"
                            className="oc-btn oc-btn-primary"
                            onClick={() => confirmReset(worker)}
                            disabled={hasActiveAction}
                          >
                            确认重置
                          </button>
                          <button
                            type="button"
                            className="oc-btn oc-btn-default"
                            onClick={cancelReset}
                          >
                            取消
                          </button>
                        </div>
                        {resetErrors[worker.tenant_name] && (
                          <p className="cc-cloud-quota-err">验证码不正确，请重新输入</p>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="oc-btn oc-btn-default"
                        onClick={() => beginReset(worker.tenant_name)}
                        disabled={hasActiveAction || managementBlocked || imageVersions.length === 0 || !actionAvailable('reset')}
                          title={managementBlocked ? '实例到期冻结或已经释放，当前不能重置' : (!actionAvailable('reset') ? '云端重置服务尚未配置' : (imageVersions.length === 0 ? '暂无可用基础镜像，无法重置' : '重置：在原实例内重装所选镜像，保留包月到期时间但清空所有数据（需验证码）'))}
                      >
                          {actionName === 'reset' ? <><RefreshCw size={13} className="cc-spin" /> 重置中...</> : <><RefreshCw size={13} /> 重置</>}
                      </button>
                    )}

                    </div>
                  </div>
                  {acting && (
                    <div className="cc-cloud-operation-status" role="status" aria-live="polite">
                      <RefreshCw size={14} className="cc-spin" />
                      <div className="cc-cloud-operation-status-copy">
                        <strong>{confirming
                          ? (actionName === 'rollback' ? '回滚完成，正在等待版本生效' : '更新完成，正在等待新版本生效')
                          : (CLOUD_ACTION_LABELS[actionName] || '云端操作正在执行，请勿重复提交')}</strong>
                        <span>{confirming
                          ? '版本号会自动更新，请稍候，不要重复操作。'
                          : '云端正在处理，请勿重复点击；完成后页面会自动刷新状态。'}</span>
                        <i className="cc-cloud-operation-progress" aria-hidden="true"><b /></i>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {actions && Object.entries(actions).some(([, enabled]) => enabled === false) && (
        <p className="cc-cloud-footnote">
          <AlertCircle size={13} /> 部分云端管理功能暂不可用，已禁用对应按钮。
        </p>
      )}

      <p className="cc-cloud-footnote">
        <CheckCircle2 size={13} /> 更新与回滚只切换应用并保留数据；重置会在原实例内按所选镜像重装系统盘并清空数据。
      </p>
      <p className="cc-cloud-footnote">
        <CheckCircle2 size={13} /> 到期与数据保留以每台机器自己的截止时间为准，剩余时间每分钟刷新；普通机器的保留窗口通常比存量机器短，存量保留承诺保持不变。
      </p>
    </div>
  );
}

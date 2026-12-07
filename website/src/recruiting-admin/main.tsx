import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import { Icon } from '../components/Icons'
import { RecruitingTrend } from './RecruitingTrend'
import { RecruitSelect } from './RecruitSelect'
import './recruiting-admin.css'

const isPreview = import.meta.env.DEV
const apiBase = isPreview ? '/api/recruiting-preview' : '/api/recruiting'
const applicationsPath = isPreview ? '/applications' : '/admin/applications'
const statusLabels = { new: '待处理', contacted: '已联系', archived: '已归档' } as const
type Status = keyof typeof statusLabels
const statusOptions = (Object.keys(statusLabels) as Status[]).map((value) => ({ value, label: statusLabels[value] }))
const statusFilterOptions = [{ value: '', label: '全部状态' }, ...statusOptions]
type Application = {
  id: string
  jobId: string
  jobTitle: string
  name: string
  country: string
  phone: string
  email: string
  github: string
  strengths: string
  submittedAt: string
  status: Status
  attachments: { index: number; name: string; size: number }[]
}
type Inbox = { jobs: { id: string; title: string }[]; openJobIds?: string[]; records: Application[] }
type Session = 'checking' | 'signedOut' | 'signedIn'
const formatDate = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const fullDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiBase + path, init).catch((error) => {
    if (init?.signal?.aborted) throw error
    throw new RequestError('暂时无法连接招聘后台，请重试。', 0)
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || data === null) {
    throw new RequestError(data?.message || '暂时无法连接招聘后台，请重试。', response.status)
  }
  return data as T
}

function json(method: string, value: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }
}

function Login({ onLogin, initialError }: { onLogin: () => void; initialError: string }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(initialError)

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = new FormData(event.currentTarget)
    setPending(true)
    setError('')
    try {
      await request('/session', json('POST', isPreview
        ? { code: form.get('code') }
        : { account: form.get('account'), password: form.get('password') }))
      onLogin()
    } catch (error) {
      setError(error instanceof Error ? error.message : '登录失败，请重试。')
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="recruit-login" id="main-content">
      <form onSubmit={signIn} aria-labelledby="login-title">
        <h1 id="login-title">登录招聘后台</h1>
        {isPreview ? (
          <>
            <label htmlFor="preview-code">试用访问码</label>
            <input id="preview-code" name="code" type="password" inputMode="numeric" autoComplete="off"
              required maxLength={8} pattern="[0-9]{8}" />
          </>
        ) : (
          <>
            <label htmlFor="account">CatsCo 账号</label>
            <input id="account" name="account" type="text" autoComplete="username" required maxLength={254} />
            <label htmlFor="password">密码</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required />
          </>
        )}
        {error && <p className="recruit-error" role="alert">{error}</p>}
        <button type="submit" className="recruit-primary" disabled={pending}>{pending ? '正在登录…' : '登录'}</button>
      </form>
    </main>
  )
}

function StatusLabel({ status }: { status: Status }) {
  return <span className="recruit-status" data-status={status}>{statusLabels[status]}</span>
}

function ApplicationDetail({ record, jobTitle, pending, statusError, onStatusChange }: {
  record: Application
  jobTitle: string
  pending: boolean
  statusError: string
  onStatusChange: (status: Status) => void
}) {
  return (
    <>
      <div className="recruit-candidate">
        <div>
          <h2 id="candidate-title" tabIndex={-1}>{record.name}</h2>
          <p>{jobTitle} <span aria-hidden="true">·</span> <time dateTime={record.submittedAt}>{fullDate.format(new Date(record.submittedAt))}</time></p>
        </div>
        <StatusLabel status={record.status} />
      </div>
      <section className="recruit-detail-section" aria-labelledby="contact-title">
        <h3 id="contact-title">联系方式</h3>
        <dl>
          <div><dt>邮箱</dt><dd>{record.email}</dd></div>
          <div><dt>手机号</dt><dd>{record.phone}</dd></div>
          <div><dt>居住国家 / 地区</dt><dd>{record.country}</dd></div>
          {record.github && <div><dt>GitHub</dt><dd><a href={record.github} target="_blank" rel="noreferrer">{record.github}</a></dd></div>}
        </dl>
      </section>
      {record.strengths && <section className="recruit-detail-section">
        <h3>个人优势</h3>
        <p className="recruit-strengths">{record.strengths}</p>
      </section>}
      <section className="recruit-detail-section">
        <h3>附件</h3>
        {record.attachments.length ? <ul className="recruit-files">
          {record.attachments.map((file) => <li key={file.index}>
            <Icon name="file" />
            <span>{file.name}<small>{file.size >= 1024 * 1024 ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(file.size / 1024))} KB`}</small></span>
            <a href={`${apiBase}${applicationsPath}/${record.id}/attachments/${file.index}`} aria-label={`下载 ${file.name}`} download>
              <Icon name="download" />
            </a>
          </li>)}
        </ul> : <p>这份申请未附文件。</p>}
      </section>
      <div className="recruit-detail-actions">
        <span>处理状态</span>
        <RecruitSelect key={record.id} id="applicant-status" label="处理状态"
          value={record.status} options={statusOptions} pending={pending} onChange={onStatusChange} />
      </div>
      {statusError && <p className="recruit-error recruit-status-error" role="alert">{statusError}</p>}
    </>
  )
}

function InboxView({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [inbox, setInbox] = useState<Inbox | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [query, setQuery] = useState('')
  const [job, setJob] = useState('')
  const [status, setStatus] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [statusError, setStatusError] = useState<{ id: string; message: string } | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const detail = useRef<HTMLElement>(null)
  const listHeading = useRef<HTMLHeadingElement>(null)
  const jobs = inbox?.jobs ?? []
  const openJobIds = new Set(inbox?.openJobIds ?? jobs.map(({ id }) => id))
  const openJobs = jobs.filter(({ id }) => openJobIds.has(id))
  const jobLabels = new Map(jobs.map(({ id, title }) => [id, openJobIds.has(id) ? title : `${title}（已关闭）`]))
  const jobOptions = [{ value: '', label: '全部岗位' }, ...Array.from(jobLabels, ([value, label]) => ({ value, label }))]
  const records = inbox?.records ?? []
  const pendingCount = records.filter(({ status }) => status === 'new').length
  const normalized = query.trim().toLocaleLowerCase()
  const filtered = records.filter((record) => (!job || record.jobId === job) && (!status || record.status === status)
    && (!normalized || `${record.name} ${record.email}`.toLocaleLowerCase().includes(normalized)))
  const selected = filtered.find((record) => record.id === selectedId)

  function displayJobTitle(record: Application) {
    return jobLabels.get(record.jobId) ?? record.jobTitle
  }

  function report(error: unknown, showError: (message: string) => void = setError) {
    if (error instanceof RequestError && error.status === 401) {
      onSessionExpired()
    } else {
      showError(error instanceof Error ? error.message : '操作失败，请重试。')
    }
  }

  async function refresh(signal?: AbortSignal) {
    setRefreshing(true)
    setError('')
    setStatusError(null)
    try {
      const result = await request<Inbox>(applicationsPath, { signal })
      setInbox(result)
      setJob((current) => result.jobs.some(({ id }) => id === current) ? current : '')
    } catch (error) {
      if (!signal?.aborted) report(error)
    } finally {
      if (!signal?.aborted) setRefreshing(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [])

  function select(record: Application) {
    setSelectedId(record.id)
    setNotice('')
    if (window.matchMedia('(max-width: 850px)').matches) {
      requestAnimationFrame(() => detail.current?.querySelector('h2')?.focus())
    }
  }

  async function updateStatus(record: Application, nextStatus: Status) {
    setUpdating(true)
    setStatusError(null)
    setNotice('')
    try {
      const result = await request<Application>(`${applicationsPath}/${record.id}`, json('PATCH', { status: nextStatus }))
      setInbox((current) => current && { ...current, records: current.records.map((item) => item.id === result.id ? result : item) })
      setNotice(`处理状态已更新为「${statusLabels[result.status]}」。`)
      if (status && status !== result.status) listHeading.current?.focus({ preventScroll: true })
    } catch (error) {
      report(error, (message) => setStatusError({ id: record.id, message }))
    } finally {
      setUpdating(false)
    }
  }

  return (
    <main className="recruit-main" id="main-content">
      <header className="recruit-page-heading">
        <h1>投递管理</h1>
        <button type="button" className="recruit-secondary" onClick={() => void refresh()} disabled={refreshing || updating}>
          <Icon name="refresh" />{refreshing ? '正在刷新…' : '刷新'}
        </button>
      </header>
      {inbox && <section className="recruit-overview" aria-label="投递概况">
        <dl>
          <div className="recruit-overview-total">
            <dt>总投递</dt><dd>{records.length} <span>份</span></dd>
            <dd className="recruit-overview-note">全部岗位，含历史投递</dd>
          </div>
          <div>
            <dt>待处理</dt><dd>{pendingCount} <span>份</span></dd>
            <dd className="recruit-overview-note">{records.length ? `占总投递的 ${Math.round(pendingCount / records.length * 100)}%` : '暂无待处理投递'}</dd>
          </div>
        </dl>
      </section>}
      {error && <p className="recruit-error recruit-banner" role="alert">{error}</p>}
      <p className="recruit-visually-hidden" role="status">{notice}</p>
      {inbox && <RecruitingTrend records={records} openJobs={openJobs} jobOptions={jobOptions} />}
      <div className="recruit-workspace">
        <section className="recruit-panel recruit-list-panel" aria-labelledby="applications-title">
          <header className="recruit-list-header">
            <div className="recruit-list-heading">
              <h2 id="applications-title" ref={listHeading} tabIndex={-1}>投递列表</h2>
              {inbox && <span>{filtered.length} 份</span>}
            </div>
            <div className="recruit-filters">
              <label className="recruit-search">
                <Icon name="search" />
                <span className="recruit-visually-hidden">搜索姓名或邮箱</span>
                <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索姓名或邮箱" />
              </label>
              <RecruitSelect id="recruit-filter-job" label="筛选岗位" value={job} options={jobOptions} align="start" onChange={setJob} />
              <RecruitSelect id="recruit-filter-status" label="筛选处理状态" value={status} options={statusFilterOptions} onChange={setStatus} />
            </div>
          </header>
          {filtered.length ? (
            <div className="recruit-list-scroll">
              <div className="recruit-row recruit-table-head" aria-hidden="true"><span>姓名</span><span>岗位</span><span>投递时间</span><span>状态</span></div>
              <ul className="recruit-list">
                {filtered.map((record) => <li key={record.id}>
                  <button className="recruit-row" type="button" aria-pressed={selected?.id === record.id} onClick={() => select(record)}>
                    <strong>{record.name}</strong><span className="recruit-row-job">{displayJobTitle(record)}</span>
                    <time dateTime={record.submittedAt}>{formatDate.format(new Date(record.submittedAt))}</time>
                    <StatusLabel status={record.status} />
                  </button>
                </li>)}
              </ul>
            </div>
          ) : <p className="recruit-empty">{!inbox && refreshing ? '正在读取投递…' : !inbox ? '暂时无法读取投递。' : records.length ? '没有符合条件的投递。' : '还没有收到投递。'}</p>}
        </section>
        <section className="recruit-panel recruit-details" ref={detail} aria-label="申请详情">
          {selected ? (
            <>
              <button type="button" className="recruit-back-list" onClick={() => listHeading.current?.focus()}>返回投递列表</button>
              <ApplicationDetail record={selected} jobTitle={displayJobTitle(selected)} pending={updating}
                statusError={statusError?.id === selected.id ? statusError.message : ''}
                onStatusChange={(value) => void updateStatus(selected, value)} />
            </>
          ) : <p className="recruit-empty">请选择一条投递</p>}
        </section>
      </div>
    </main>
  )
}

function RecruitingAdmin() {
  const [session, setSession] = useState<Session>('checking')
  const [sessionError, setSessionError] = useState('')
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    request<{ signedIn: boolean }>('/session', { signal: controller.signal }).then(({ signedIn }) => {
      setSession(signedIn ? 'signedIn' : 'signedOut')
    }).catch(() => {
      if (!controller.signal.aborted) {
        setSessionError('暂时无法连接招聘后台。')
        setSession('signedOut')
      }
    })
    return () => controller.abort()
  }, [])

  async function signOut() {
    setSigningOut(true)
    setSessionError('')
    try {
      await request('/session', { method: 'DELETE' })
      setSession('signedOut')
    } catch (error) {
      if (error instanceof RequestError && error.status === 401) setSession('signedOut')
      else setSessionError('退出失败，请重试。')
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <>
      <a className="recruit-skip" href="#main-content">跳到主要内容</a>
      <header className="recruit-topbar">
        <div className="recruit-brand">
          <img src="/catsco-brand-mark.webp" alt="" width="256" height="96" />
          <span>CatsCo 招聘后台</span>
        </div>
        <div className="recruit-account">
          {isPreview && <span>本地试用</span>}
          {session === 'signedIn' && <button className="recruit-secondary" type="button" disabled={signingOut} onClick={() => void signOut()}>退出</button>}
        </div>
      </header>
      {session === 'signedIn' && sessionError && <p className="recruit-error recruit-session-error" role="alert">{sessionError}</p>}
      {session === 'checking' && <main id="main-content" className="recruit-empty" role="status">正在检查登录状态…</main>}
      {session === 'signedOut' && <Login initialError={sessionError} onLogin={() => { setSessionError(''); setSession('signedIn') }} />}
      {session === 'signedIn' && <InboxView onSessionExpired={() => { setSessionError('请重新登录。'); setSession('signedOut') }} />}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<RecruitingAdmin />)

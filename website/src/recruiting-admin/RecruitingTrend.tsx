import { useState, type CSSProperties, type FormEvent } from 'react'
import { RecruitSelect } from './RecruitSelect'

const periods = {
  day: { label: '按日', length: 14, unit: '天', averageLabel: '近 3 日均值' },
  month: { label: '按月', length: 6, unit: '个月', averageLabel: '近 3 个月均值' },
} as const

type Period = keyof typeof periods
type TrendRecord = { submittedAt: string; jobId: string }
type OpenJob = { id: string; title: string }
type JobOption = { value: string; label: string }
type DateRange = { start: string; end: string }
const averageWindow = 3
const dayMilliseconds = 86_400_000
const bucketsPerPage = 21
const shareFormat = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })

const beijingDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function dateKey(date: Date) {
  const parts = beijingDate.formatToParts(date)
  const year = parts.find(({ type }) => type === 'year')?.value.padStart(4, '0')
  const month = parts.find(({ type }) => type === 'month')?.value
  const day = parts.find(({ type }) => type === 'day')?.value
  return `${year}-${month}-${day}`
}

function bucketIndex(date: string, period: Period) {
  if (period === 'day') return Date.parse(`${date}T00:00:00Z`) / dayMilliseconds
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1
}

function bucketDate(index: number, period: Period) {
  if (period === 'day') return new Date(index * dayMilliseconds)
  const date = new Date(0)
  date.setUTCFullYear(Math.floor(index / 12), index % 12, 1)
  return date
}

function shortDate(date: string) {
  return date.replace(/-/g, '/')
}

function showTick(offset: number, length: number, step: number) {
  const last = length - 1
  return offset === last || (offset % step === 0 && offset <= last - step)
}

export function RecruitingTrend({ records, openJobs, jobOptions }: {
  records: readonly TrendRecord[]
  openJobs: readonly OpenJob[]
  jobOptions: readonly JobOption[]
}) {
  const [period, setPeriod] = useState<Period>('day')
  const [job, setJob] = useState('')
  const [customRange, setCustomRange] = useState<DateRange | null>(null)
  const [draft, setDraft] = useState<DateRange | null>(null)
  const [rangeError, setRangeError] = useState('')
  const [page, setPage] = useState(0)
  const { length: defaultLength, unit, averageLabel } = periods[period]
  const today = dateKey(new Date())
  const defaultStart = bucketDate(bucketIndex(today, period) - defaultLength + 1, period).toISOString().slice(0, 10)
  const { start, end } = customRange ?? { start: defaultStart, end: today }
  const fields = draft ?? { start, end }
  const rangeLabel = customRange ? `${shortDate(start)} 至 ${shortDate(end)}` : `近 ${defaultLength} ${unit}`
  const activeJob = jobOptions.some(({ value }) => value === job) ? job : ''
  const firstIndex = bucketIndex(start, period)
  const lastIndex = bucketIndex(end, period)
  const pageCount = Math.ceil((lastIndex - firstIndex + 1) / bucketsPerPage)
  const currentPage = Math.min(page, pageCount - 1)
  const pageEnd = lastIndex - currentPage * bucketsPerPage
  const pageStart = Math.max(firstIndex, pageEnd - bucketsPerPage + 1)
  const length = pageEnd - pageStart + 1
  const labelStep = length <= 14 ? 1 : 4
  const compactLabelStep = length <= 7 ? 1 : Math.max(2, labelStep)
  const counts = new Map<number, number>()
  const jobCounts = new Map(openJobs.map(({ id }) => [id, 0]))
  let historicalCount = 0
  let total = 0
  let trendTotal = 0
  let maximum = 0
  for (const { submittedAt, jobId } of records) {
    const date = new Date(submittedAt)
    if (Number.isNaN(date.getTime())) continue
    const key = dateKey(date)
    if (key < start || key > end) continue
    total += 1
    const jobCount = jobCounts.get(jobId)
    if (jobCount === undefined) historicalCount += 1
    else jobCounts.set(jobId, jobCount + 1)
    if (activeJob && jobId !== activeJob) continue
    trendTotal += 1
    const index = bucketIndex(key, period)
    const count = (counts.get(index) ?? 0) + 1
    counts.set(index, count)
    maximum = Math.max(maximum, count)
  }
  const buckets = Array.from({ length }, (_, offset) => {
    const index = pageStart + offset
    const date = bucketDate(index, period)
    const month = date.getUTCMonth() + 1
    const day = date.getUTCDate()
    const year = date.getUTCFullYear()
    const monthLabel = `${year} 年 ${month} 月`
    const count = counts.get(index) ?? 0
    const sampleLength = Math.min(averageWindow, index - firstIndex + 1)
    let sum = 0
    for (let lag = 0; lag < sampleLength; lag++) sum += counts.get(index - lag) ?? 0
    return {
      index,
      date: period === 'day' ? `${monthLabel} ${day} 日` : monthLabel,
      label: period === 'day' ? `${month}/${day}` : `${month}月`,
      count,
      average: sum / sampleLength,
    }
  })
  const axisMax = Math.max(2, Math.ceil(maximum / 2) * 2)
  const points = buckets.map(({ average }, index) =>
    `${(index + 0.5) / length * 100},${(1 - average / axisMax) * 100}`,
  ).join(' ')
  const jobRows = openJobs.map(({ id, title }) => ({ id, title, count: jobCounts.get(id) ?? 0 }))
  if (historicalCount) jobRows.push({ id: 'historical', title: '历史岗位', count: historicalCount })
  jobRows.sort((first, second) => second.count - first.count)

  function applyRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!fields.start || !fields.end || fields.start > fields.end || fields.end > today) {
      setRangeError('请选择有效的起止日期。开始日期不能晚于结束日期。')
      return
    }
    setCustomRange(fields)
    setDraft(null)
    setRangeError('')
    setPage(0)
  }

  function resetRange() {
    setCustomRange(null)
    setDraft(null)
    setRangeError('')
    setPage(0)
  }

  return (
    <div className="recruit-analytics">
      <form className="recruit-analytics-filters" aria-label="投递分析筛选" onSubmit={applyRange}>
        <div className="recruit-analytics-job">
          <label htmlFor="recruit-trend-job">趋势岗位</label>
          <RecruitSelect id="recruit-trend-job" label="趋势岗位" value={activeJob} options={jobOptions} align="start"
            onChange={setJob} />
        </div>
        <div>
          <label htmlFor="recruit-trend-start">开始日期</label>
          <input id="recruit-trend-start" type="date" required min="0001-01-01" max={today} value={fields.start}
            aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'recruit-range-error' : undefined}
            onChange={(event) => { setDraft({ ...fields, start: event.target.value }); setRangeError('') }} />
        </div>
        <div>
          <label htmlFor="recruit-trend-end">结束日期</label>
          <input id="recruit-trend-end" type="date" required min="0001-01-01" max={today} value={fields.end}
            aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'recruit-range-error' : undefined}
            onChange={(event) => { setDraft({ ...fields, end: event.target.value }); setRangeError('') }} />
        </div>
        <div className="recruit-analytics-actions">
          <button className="recruit-secondary" type="button" onClick={resetRange} disabled={!customRange && !draft}>重置日期</button>
          <button className="recruit-primary" type="submit">应用日期</button>
        </div>
        {rangeError && <p className="recruit-error" id="recruit-range-error" role="alert">{rangeError}</p>}
      </form>
      <section className="recruit-trend" aria-labelledby="recruit-trend-title">
        <header className="recruit-trend-header">
          <div>
            <h2 id="recruit-trend-title">投递趋势</h2>
            <p className="recruit-trend-summary" aria-live="polite">
              {rangeLabel} · {trendTotal} 份投递
            </p>
          </div>
          <div className="recruit-trend-periods" role="group" aria-label="趋势统计周期">
            {(['day', 'month'] as const).map(value => (
              <button key={value} type="button" aria-pressed={period === value} onClick={() => { setPeriod(value); setPage(0) }}>
                {periods[value].label}
              </button>
            ))}
          </div>
        </header>
        <div className="recruit-trend-legend">
          <span className="recruit-trend-legend-bar">投递量</span>
          <span className="recruit-trend-legend-line">{averageLabel}</span>
        </div>
        <div className="recruit-trend-chart">
          <div className="recruit-trend-axis" aria-hidden="true"><span>{axisMax}</span><span>{axisMax / 2}</span><span>0</span></div>
          <div className="recruit-trend-plot">
            <ul className="recruit-trend-buckets" aria-label="投递数量，按北京时间统计">
              {buckets.map(({ index, date, label, count, average }, offset) => {
                const description = `${date} · ${count} 份投递 · ${averageLabel} ${Number(average.toFixed(1))} 份`
                return (
                  <li key={index} title={description}>
                    <span className="recruit-visually-hidden">{description}</span>
                    <span className="recruit-trend-column" aria-hidden="true" style={{ '--recruit-trend-level': `${count / axisMax * 100}%` } as CSSProperties}>
                      <span className="recruit-trend-bar" />
                      {count > 0 && <span className="recruit-trend-value">{count}</span>}
                    </span>
                    <span className="recruit-trend-label" aria-hidden="true"
                      data-wide={showTick(offset, length, labelStep)} data-compact={showTick(offset, length, compactLabelStep)}>{label}</span>
                  </li>
                )
              })}
            </ul>
            {trendTotal > 0 ? (
              <svg className="recruit-trend-line" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
                {length === 1
                  ? <line x1="45" x2="55" y1={(1 - buckets[0].average / axisMax) * 100} y2={(1 - buckets[0].average / axisMax) * 100} vectorEffect="non-scaling-stroke" />
                  : <polyline points={points} vectorEffect="non-scaling-stroke" />}
              </svg>
            ) : <p className="recruit-trend-empty recruit-trend-empty-in-plot"><span>这段时间暂无投递</span></p>}
          </div>
        </div>
        {pageCount > 1 && <nav className="recruit-trend-pages" aria-label="趋势时间分段">
          <button className="recruit-secondary" type="button" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>更早</button>
          <span aria-live="polite">{buckets[0].date} 至 {buckets[length - 1].date}</span>
          <button className="recruit-secondary" type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>更近</button>
        </nav>}
      </section>
      <section className="recruit-distribution" aria-labelledby="recruit-distribution-title">
        <h2 id="recruit-distribution-title">岗位投递分布</h2>
        <p className="recruit-trend-summary">所选日期内的全部岗位</p>
        {total > 0 ? (
          <ol className="recruit-distribution-list">
            {jobRows.map(({ id, title, count }) => (
              <li key={id}>
                <div className="recruit-distribution-label">
                  <span>{title}</span>
                  <span className="recruit-distribution-count">{count} 份 <small>{shareFormat.format(count / total)}</small></span>
                </div>
                <div className="recruit-distribution-track" aria-hidden="true">
                  <span style={{ width: `${count / total * 100}%` }} />
                </div>
              </li>
            ))}
          </ol>
        ) : <p className="recruit-trend-empty">这段时间暂无投递</p>}
      </section>
    </div>
  )
}

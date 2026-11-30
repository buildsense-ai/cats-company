import '../styles/pages/careers.css'
import { useLayoutEffect, useState, type MouseEvent } from 'react'
import { applicationPath, type Opening, type OpeningDetails } from '../careers-openings'
import { CareersApplicationPage } from './CareersApplicationPage'

type CareersListPosition = { expandedIds: string[]; openingId: string; scrollY: number }

function listingId(openingId: string) {
  return `job-${openingId}`
}

function linkedOpening(openings: readonly Opening[]) {
  return openings.find(({ id }) => `#${listingId(id)}` === window.location.hash)
}

function isSameTabClick(event: MouseEvent<HTMLAnchorElement>) {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey
    && !event.ctrlKey && !event.shiftKey && !event.altKey
}

function PostingDetails({ opening }: { opening: OpeningDetails }) {
  const { applicationMaterials, benefits, facts, qualifications, responsibilities, specialization, summary } = opening.posting

  return (
    <div className="careers-posting">
      <p className="careers-posting-title">
        {opening.title}{specialization && <span>（{specialization}）</span>}
      </p>
      <p className="careers-posting-summary">{summary}</p>
      <dl className="careers-posting-facts">
        <div>
          <dt>工作地点</dt>
          <dd>{facts.location}</dd>
        </div>
        <div>
          <dt>实习周期</dt>
          <dd>{facts.period}</dd>
        </div>
        <div>
          <dt>到岗安排</dt>
          <dd>
            {facts.attendance}
            {facts.attendanceNote && ` · ${facts.attendanceNote}`}
          </dd>
        </div>
      </dl>
      <div className="careers-detail-columns">
        <section>
          <h4>岗位职责</h4>
          <ul>{responsibilities.map((item) => <li key={item}>{item}</li>)}</ul>
        </section>
        <section>
          <h4>岗位要求</h4>
          <ul>{qualifications.map((item) => <li key={item}>{item}</li>)}</ul>
        </section>
      </div>
      <section className="careers-posting-notes">
        <h4>你会获得</h4>
        <p>{benefits}</p>
      </section>
      <section className="careers-posting-application">
        <h4>投递材料</h4>
        <p>{applicationMaterials}</p>
      </section>
    </div>
  )
}

function JobListing({ opening, expanded, onToggle, onApply }: {
  opening: OpeningDetails
  expanded: boolean
  onToggle: () => void
  onApply: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const detailId = `job-details-${opening.id}`

  return (
    <article className="careers-listing" id={listingId(opening.id)}>
      <div className="careers-listing-row">
        <h3>
          <button
            type="button"
            className="careers-listing-toggle"
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={onToggle}
          >
            {opening.title}
          </button>
        </h3>
        <a
          href={applicationPath(opening.id)}
          className="careers-apply-trigger"
          aria-label={`投递岗位：${opening.title}`}
          onClick={onApply}
        >
          投递岗位
        </a>
      </div>
      <div className="careers-listing-detail" id={detailId} hidden={!expanded}>
        <PostingDetails opening={opening} />
      </div>
    </article>
  )
}

export function CareersPage({ path, onLocationChange, openings }: {
  path: string
  onLocationChange: () => void
  openings: readonly Opening[]
}) {
  const [expandedIds, setExpandedIds] = useState<string[]>(() => {
    const position = window.history.state?.careersList as CareersListPosition | undefined
    const linked = linkedOpening(openings)
    return position?.expandedIds ?? (linked ? [linked.id] : [])
  })
  const selected = openings.find(({ id }) => applicationPath(id) === path)

  useLayoutEffect(() => {
    if (selected) return

    const position = window.history.state?.careersList as CareersListPosition | undefined
    const openingId = position?.openingId ?? linkedOpening(openings)?.id
    if (!openingId) return

    const listing = document.getElementById(listingId(openingId))
    if (position) {
      listing?.querySelector<HTMLElement>('.careers-apply-trigger')?.focus({ preventScroll: true })
      window.scrollTo({ top: position.scrollY, behavior: 'instant' })
    } else {
      listing?.scrollIntoView({ behavior: 'instant', block: 'start' })
    }
  }, [openings, selected])

  function openApplication(event: MouseEvent<HTMLAnchorElement>, openingId: string) {
    if (!isSameTabClick(event)) return
    event.preventDefault()
    const position: CareersListPosition = { expandedIds, openingId, scrollY: window.scrollY }
    window.history.replaceState({ ...window.history.state, careersList: position }, '')
    window.history.pushState({ careersFromList: true, careersList: position }, '', applicationPath(openingId))
    onLocationChange()
  }

  if (selected) {
    return (
      <CareersApplicationPage
        key={selected.id}
        opening={selected}
        destination={selected.application}
        backHref={`/careers#${listingId(selected.id)}`}
        onBack={(event) => {
          if (!isSameTabClick(event) || !window.history.state?.careersFromList) return
          event.preventDefault()
          window.history.back()
        }}
      />
    )
  }

  return (
    <main id="main-content" className="careers-page">
      <header>
        <div className="careers-shell careers-intro">
          <h1>加入 CatsCo</h1>
          <p>一起做能帮人完成真实工作的 AI 产品。</p>
        </div>
      </header>
      <section className="careers-shell careers-openings" aria-labelledby="openings-title">
        <div className="careers-section-heading">
          <h2 id="openings-title">开放岗位</h2>
        </div>
        {openings.length > 0 ? (
          openings.map((opening) => (
            <JobListing
              key={opening.id}
              opening={opening}
              expanded={expandedIds.includes(opening.id)}
              onToggle={() => setExpandedIds((ids) => ids.includes(opening.id)
                ? ids.filter((id) => id !== opening.id)
                : [...ids, opening.id])}
              onApply={(event) => openApplication(event, opening.id)}
            />
          ))
        ) : (
          <div className="careers-empty">
            <p>暂无开放岗位</p>
            <p>开放后，岗位详情和投递方式会在这里公布。</p>
          </div>
        )}
      </section>
    </main>
  )
}

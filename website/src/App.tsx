import { lazy, Suspense, useEffect, useState } from 'react'
import { LazyMotion } from 'framer-motion'
import { Capabilities } from './components/Capabilities'
import { Comparison } from './components/Comparison'
import { Footer } from './components/Footer'
import { Header } from './components/Header'
import { Hero } from './components/Hero'
import { ResourceConvergence } from './components/ResourceConvergence'
import { TaskDemoSection } from './components/TaskDemoSection'
import { Team } from './components/Team'
import { WorkEnvironment } from './components/WorkEnvironment'
import { WorkflowSection } from './components/WorkflowSection'
import { WorkflowStories } from './components/WorkflowStories'
import { applyRouteMetadata, normalizePathname, resolveSiteRoute, type SiteRoute } from './site-routes'
import { fetchPublishedOpenings, visibleOpenings, type Opening } from './careers-openings'

// Non-home routes are split into separate chunks so the landing page ships
// the smallest possible initial bundle. Home sections stay synchronous to
// avoid layout shift and keep hash-anchor navigation reliable.
const AsyncPricingPage = lazy(() => import('./components/PricingPage').then((m) => ({ default: m.PricingPage })))
const AsyncDownloadPage = lazy(() => import('./components/DownloadPage').then((m) => ({ default: m.DownloadPage })))
const AsyncContactPage = lazy(() => import('./components/ContactPage').then((m) => ({ default: m.ContactPage })))
const AsyncCareersPage = lazy(() => import('./components/CareersPage').then((m) => ({ default: m.CareersPage })))
const AsyncLegalPage = lazy(() => import('./components/LegalPage').then((m) => ({ default: m.LegalPage })))
const AsyncLoginPage = lazy(() => import('./components/LoginPage').then((m) => ({ default: m.LoginPage })))
const AsyncNotFoundPage = lazy(() => import('./components/NotFoundPage').then((m) => ({ default: m.NotFoundPage })))

// framer-motion feature set is split into an async chunk; strict mode throws if
// any component still uses full `motion.*` elements instead of `m.*`.
const loadMotionFeatures = () => import('./motion-features').then((mod) => mod.default)

function HomePage() {
  return (
    <main id="main-content">
      <Hero />
      <WorkflowSection />
      <WorkflowStories />
      <ResourceConvergence />
      <TaskDemoSection />
      <WorkEnvironment />
      <Comparison />
      <Capabilities />
      <Team />
    </main>
  )
}

function renderPage(route: SiteRoute, onLocationChange: () => void, openings: readonly Opening[]) {
  switch (route.page) {
    case 'home': return <HomePage />
    case 'pricing': return <AsyncPricingPage />
    case 'download': return <AsyncDownloadPage />
    case 'contact': return <AsyncContactPage />
    case 'careers': return <AsyncCareersPage path={route.path} onLocationChange={onLocationChange} openings={openings} />
    case 'privacy':
    case 'terms':
      return <AsyncLegalPage kind={route.page} />
    case 'login': return <AsyncLoginPage />
  }
}

export default function App() {
  const [pathname, setPathname] = useState(() => normalizePathname(window.location.pathname))
  const [publishedOpenings, setPublishedOpenings] = useState<Opening[] | null>(null)
  const [openingsError, setOpeningsError] = useState(false)
  const needsOpenings = !import.meta.env.DEV && (pathname === '/careers' || pathname.startsWith('/careers/'))
  const openings = publishedOpenings ?? visibleOpenings
  const waitingForOpenings = needsOpenings && publishedOpenings === null && !openingsError
  const route = resolveSiteRoute(pathname, openings)

  function updateRoute() {
    setPathname(normalizePathname(window.location.pathname))
  }

  useEffect(() => {
    window.addEventListener('popstate', updateRoute)
    return () => window.removeEventListener('popstate', updateRoute)
  }, [])

  useEffect(() => {
    if (!needsOpenings) return
    const controller = new AbortController()
    fetchPublishedOpenings(controller.signal).then(setPublishedOpenings).catch(() => {
      if (!controller.signal.aborted) setOpeningsError(true)
    })
    return () => controller.abort()
  }, [needsOpenings])

  useEffect(() => {
    if (!waitingForOpenings) applyRouteMetadata(route)
  }, [route, waitingForOpenings])

  useEffect(() => {
    if (route?.page !== 'home' || !window.location.hash) return undefined

    const targetId = window.location.hash.slice(1)
    if (!targetId) return undefined

    let target: HTMLElement | null = null
    try {
      target = document.getElementById(decodeURIComponent(targetId))
    } catch {
      return undefined
    }

    if (!target) return undefined

    const frame = window.requestAnimationFrame(() => {
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      target?.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'start',
      })
    })

    return () => window.cancelAnimationFrame(frame)
  }, [route])

  if (route?.page === 'login') {
    return (
      <LazyMotion features={loadMotionFeatures} strict>
        <Suspense fallback={null}>
          <AsyncLoginPage />
        </Suspense>
      </LazyMotion>
    )
  }

  return (
    <LazyMotion features={loadMotionFeatures} strict>
      <div className="min-h-screen bg-canvas text-ink">
        <a className="skip-link" href="#main-content">跳到主要内容</a>
        <Header />
        <Suspense fallback={null}>
          {waitingForOpenings ? null : needsOpenings && openingsError ? (
            <main id="main-content" className="mx-auto max-w-5xl px-6 py-16">
              <p role="alert">暂时无法读取开放岗位，请刷新页面重试。</p>
            </main>
          ) : route ? renderPage(route, updateRoute, openings) : <AsyncNotFoundPage />}
        </Suspense>
        <Footer />
      </div>
    </LazyMotion>
  )
}

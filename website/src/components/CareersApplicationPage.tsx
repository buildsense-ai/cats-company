import { useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent, type HTMLInputTypeAttribute, type MouseEventHandler } from 'react'
import { applicationLink, type ApplicationDestination, type OpeningDetails } from '../careers-openings'
import { Icon } from './Icons'

const maxAttachments = 3
const maxAttachmentMegabytes = 30
const maxAttachmentBytes = maxAttachmentMegabytes * 1024 * 1024
const maxAttachmentNameLength = 180
const allowedFileTypes = ['application/pdf', 'image/jpeg', 'image/png']
const allowedExtensions = /\.(pdf|jpe?g|png)$/i
const requiredAttachmentMessage = '请至少上传一个附件。'

const contactFields = [
  { name: 'name', label: '姓名', autoComplete: 'name', placeholder: '姓名', maxLength: 100, requiredMessage: '请输入姓名。' },
  { name: 'country', label: '居住国家 / 地区', autoComplete: 'country-name', placeholder: '例如：中国', maxLength: 100, requiredMessage: '请输入居住国家或地区。' },
  { name: 'phone', label: '手机号', type: 'tel', autoComplete: 'tel', placeholder: '+86 138 0000 0000', maxLength: 40, requiredMessage: '请输入手机号。' },
  { name: 'email', label: '邮箱地址', type: 'email', autoComplete: 'email', placeholder: '邮箱地址', maxLength: 254, requiredMessage: '请输入邮箱地址。' },
  { name: 'github', label: 'GitHub 链接', inputMode: 'url', autoComplete: 'url', placeholder: 'https://github.com/用户名', maxLength: 2048 },
] satisfies readonly {
  name: string
  label: string
  type?: HTMLInputTypeAttribute
  inputMode?: 'url'
  autoComplete: string
  placeholder: string
  maxLength: number
  requiredMessage?: string
}[]

function applicationError(input: HTMLInputElement) {
  if (input.name === 'previewConsent') {
    return input.checked ? '' : '请确认填写的信息无误。'
  }

  const value = input.value.trim()
  if (!value) return contactFields.find((field) => field.name === input.name)?.requiredMessage ?? ''
  if (input.name === 'email' && input.validity.typeMismatch) return '请输入有效的邮箱地址。'
  if (input.name !== 'github') return ''

  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`)
    const github = url.hostname === 'github.com' || url.hostname === 'www.github.com'
    if (github && url.protocol === 'https:' && !url.port && !url.username && !url.password && /^\/[a-z0-9-]+(?:\/|$)/i.test(url.pathname)) {
      return ''
    }
  } catch {
    // Keep the field available for correction.
  }
  return '请输入 GitHub 个人主页或仓库链接。'
}

function fileKey(file: File) {
  return JSON.stringify([file.name, file.size, file.lastModified])
}

function ApplicationJobDetails({ opening, collapsible = false }: { opening: OpeningDetails; collapsible?: boolean }) {
  const { summary, responsibilities, qualifications, benefits } = opening.posting
  const content = (
    <div className="careers-application-detail-content">
      <p>{summary}</p>
      <div>
        <h3>岗位职责</h3>
        <ul>{responsibilities.map((item) => <li key={item}>{item}</li>)}</ul>
      </div>
      <div>
        <h3>岗位要求</h3>
        <ul>{qualifications.map((item) => <li key={item}>{item}</li>)}</ul>
      </div>
      <div>
        <h3>你会获得</h3>
        <p>{benefits}</p>
      </div>
    </div>
  )

  return collapsible ? (
    <details className="careers-application-details careers-application-details-narrow">
      <summary>岗位详情 <Icon name="chevronDown" /></summary>
      {content}
    </details>
  ) : (
    <section className="careers-application-details careers-application-details-wide">
      <h2>岗位详情</h2>
      {content}
    </section>
  )
}

function ApplicationPreview({ opening }: { opening: OpeningDetails }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const browseButton = useRef<HTMLButtonElement>(null)
  const successDialog = useRef<HTMLDialogElement>(null)
  const consent = useRef<HTMLInputElement>(null)
  const pendingFocus = useRef<HTMLElement | null>(null)
  const requestId = useRef<string | null>(null)
  const [files, setFiles] = useState<File[]>([])
  const [fileMessage, setFileMessage] = useState('')
  const [dragging, setDragging] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const attachmentsFull = files.length >= maxAttachments
  const missingAttachments = files.length === 0 && Boolean(errors.attachments)

  function clearResult() {
    requestId.current = null
    setSubmitted(false)
    setSubmitError('')
  }

  useLayoutEffect(() => {
    pendingFocus.current?.focus()
    pendingFocus.current = null
  })

  useLayoutEffect(() => {
    const dialog = successDialog.current
    if (submitted && dialog && !dialog.open) dialog.showModal()
  }, [submitted])

  function addFiles(incoming: FileList) {
    if (submitting || incoming.length === 0) return

    const nextFiles = [...files]
    const issues = new Set<string>()

    for (const file of incoming) {
      if (!allowedExtensions.test(file.name) || (file.type && !allowedFileTypes.includes(file.type))) {
        issues.add('请选择 PDF、JPEG 或 PNG 文件。')
      } else if (file.size === 0 || file.size > maxAttachmentBytes) {
        issues.add(`附件不能为空，单个文件最大 ${maxAttachmentMegabytes} MB。`)
      } else if (Array.from(file.name).length > maxAttachmentNameLength) {
        issues.add('附件名称最多 180 个字符，请缩短文件名后重试。')
      } else if (nextFiles.some((item) => fileKey(item) === fileKey(file))) {
        issues.add('重复的附件已跳过。')
      } else if (nextFiles.length >= maxAttachments) {
        issues.add('最多添加 3 个附件。')
      } else {
        nextFiles.push(file)
      }
    }

    setFiles(nextFiles)
    setFileMessage([...issues].join(' '))
    clearResult()
  }

  async function submitPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || submitted) return
    const form = event.currentTarget
    const nextErrors: Record<string, string> = {}
    let firstInvalid: HTMLInputElement | undefined

    for (const field of Array.from(form.elements)) {
      if (!(field instanceof HTMLInputElement) || !field.name) continue
      const message = applicationError(field)
      if (message) {
        nextErrors[field.name] = message
        firstInvalid ??= field
      }
    }
    if (files.length === 0) {
      nextErrors.attachments = requiredAttachmentMessage
      setFileMessage('')
    }
    pendingFocus.current = firstInvalid ?? (nextErrors.attachments ? browseButton.current : null)
    setErrors(nextErrors)
    setSubmitError('')
    if (firstInvalid || nextErrors.attachments) return
    const payload = new FormData(form)
    const github = String(payload.get('github') ?? '').trim()
    if (github) payload.set('github', new URL(/^[a-z][a-z0-9+.-]*:/i.test(github) ? github : `https://${github}`).href)
    requestId.current ??= crypto.randomUUID()
    payload.set('requestId', requestId.current)
    payload.set('jobId', opening.id)
    files.forEach((file) => payload.append('attachments', file))
    setSubmitting(true)
    try {
      const submitPath = import.meta.env.DEV ? '/api/recruiting-preview/applications' : '/api/recruiting/applications'
      const response = await fetch(submitPath, { method: 'POST', body: payload })
      const result = await response.json()
      if (!response.ok) throw new Error(result.message || '申请未保存，请重试。')
      if (!result.id) throw new Error('申请未保存，请重试。')
      setSubmitted(true)
    } catch (error) {
      setSubmitError(error instanceof Error && !(error instanceof SyntaxError) && !(error instanceof TypeError)
        ? error.message : '暂时无法连接招聘后台，请稍后重试。')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      className="careers-form"
      noValidate
      onSubmit={submitPreview}
      onChange={(event) => {
        clearResult()
        const field = event.target
        if (field instanceof HTMLInputElement && errors[field.name]) {
          const message = applicationError(field)
          setErrors((current) => ({ ...current, [field.name]: message }))
        }
      }}
    >
      <p className="careers-form-intro">{import.meta.env.DEV
        ? '请使用示例资料。提交后，申请会保存到本地招聘后台。'
        : '请填写联系方式，便于招聘人员与你联系。'}</p>
      <fieldset className="careers-form-controls" disabled={submitting}>
        <div className="careers-form-fields">
          {contactFields.map(({ name, label, type, inputMode, autoComplete, placeholder, maxLength, requiredMessage }) => {
            const id = `careers-field-${name}`
            return (
              <div className={`careers-form-field${name === 'github' ? ' careers-form-field-wide' : ''}`} key={name}>
                <label htmlFor={id}>
                  <span>{label}{requiredMessage && <span className="careers-required" aria-hidden="true"> *</span>}</span>
                  {!requiredMessage && <span className="careers-optional">选填</span>}
                </label>
                <input
                  id={id}
                  name={name}
                  type={type}
                  inputMode={inputMode}
                  autoComplete={autoComplete}
                  placeholder={placeholder}
                  maxLength={maxLength}
                  required={Boolean(requiredMessage)}
                  aria-invalid={errors[name] ? true : undefined}
                  aria-describedby={errors[name] ? `${id}-error` : undefined}
                />
                {errors[name] && <p id={`${id}-error`} className="careers-field-error">{errors[name]}</p>}
              </div>
            )
          })}
          <div className="careers-form-field careers-form-field-wide">
            <label htmlFor="careers-field-strengths">
              <span>个人优势</span>
              <span className="careers-optional">选填</span>
            </label>
            <textarea
              id="careers-field-strengths"
              name="strengths"
              rows={3}
              maxLength={4000}
              placeholder={opening.posting.strengthsPlaceholder ?? '简要介绍与岗位相关的优势或经历'}
            />
          </div>
        </div>

        <fieldset className="careers-attachments">
          <legend>上传附件 <span className="careers-required" aria-hidden="true">*</span></legend>
          <div
            className={`careers-dropzone${dragging ? ' is-dragging' : ''}`}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return
              event.preventDefault()
              event.dataTransfer.dropEffect = attachmentsFull ? 'none' : 'copy'
              setDragging(!attachmentsFull)
            }}
            onDragLeave={(event) => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              addFiles(event.dataTransfer.files)
            }}
          >
            <button
              ref={browseButton}
              className="careers-browse"
              type="button"
              disabled={attachmentsFull}
              onClick={() => fileInput.current?.click()}
              aria-labelledby="careers-browse-label"
              aria-describedby="careers-attachment-help careers-attachment-message"
              aria-invalid={missingAttachments || undefined}
            >
              <span className="careers-browse-hint"><Icon name="file" />{attachmentsFull ? '已达附件上限' : '将文件拖放到此处'}</span>
              <span className="careers-browse-label" id="careers-browse-label">浏览文件</span>
            </button>
            <input
              ref={fileInput}
              type="file"
              aria-label="选择附件"
              accept=".pdf,.jpeg,.jpg,.png,application/pdf,image/jpeg,image/png"
              multiple
              disabled={attachmentsFull}
              hidden
              onChange={(event) => {
                if (event.currentTarget.files) addFiles(event.currentTarget.files)
                event.currentTarget.value = ''
              }}
            />
          </div>
          <div className="careers-attachment-meta">
            <p id="careers-attachment-help">请上传 1 至 {maxAttachments} 个 PDF、JPEG 或 PNG 文件，每个最大 {maxAttachmentMegabytes} MB。</p>
            <span role="status" aria-label="已选附件数量">{files.length} / {maxAttachments}</span>
          </div>
          <p id="careers-attachment-message" className="careers-file-message" role="status">
            {fileMessage || (missingAttachments ? errors.attachments : '')}
          </p>
          {files.length > 0 && (
            <ul className="careers-file-list" aria-label="已选附件">
              {files.map((file) => (
                <li key={fileKey(file)}>
                  <Icon name="file" />
                  <span>{file.name}</span>
                  <button
                    type="button"
                    aria-label={`移除附件：${file.name}`}
                    onClick={() => {
                      pendingFocus.current = browseButton.current
                      setFiles((current) => current.filter((item) => item !== file))
                      setFileMessage('')
                      clearResult()
                    }}
                  >
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        <div className="careers-submit-row">
          <div>
            <label className="careers-consent">
              <input ref={consent} type="checkbox" name="previewConsent" required aria-invalid={errors.previewConsent ? true : undefined} aria-describedby={errors.previewConsent ? 'careers-consent-error' : undefined} />
              <span>我确认填写的信息无误。</span>
            </label>
            {errors.previewConsent && <p className="careers-field-error" id="careers-consent-error">{errors.previewConsent}</p>}
          </div>
          <button className="careers-action" type="submit" disabled={submitted}>{submitting ? '正在提交…' : '提交申请'}</button>
          {submitError && <p className="careers-submit-error" role="alert">{submitError}</p>}
        </div>
      </fieldset>
      <dialog
        ref={successDialog}
        className="careers-success-dialog"
        aria-labelledby="careers-success-title"
        onClose={() => consent.current?.focus({ preventScroll: true })}
      >
        <h2 id="careers-success-title">提交成功</h2>
        <button className="careers-action" type="button" onClick={() => successDialog.current?.close()}>确定</button>
      </dialog>
    </form>
  )
}

export function CareersApplicationPage({ opening, destination, backHref, onBack }: {
  opening: OpeningDetails
  destination?: ApplicationDestination
  backHref: string
  onBack: MouseEventHandler<HTMLAnchorElement>
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const jobIntro = useRef<HTMLDivElement>(null)
  const formCard = useRef<HTMLElement>(null)
  const link = destination && applicationLink(opening.title, destination)
  const { facts } = opening.posting
  const jobFacts = [
    { key: 'employment', value: opening.employment },
    { key: 'location', value: opening.location },
    { key: 'period', value: facts.period },
    { key: 'attendance', value: facts.attendance },
  ].filter(({ value }) => value && value !== '待确认')
  const workAddress = facts.location && facts.location !== '待确认' && facts.location !== opening.location ? facts.location : undefined

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [])

  useLayoutEffect(() => {
    const container = grid.current
    const intro = jobIntro.current
    const card = formCard.current
    if (!container || !intro || !card) return

    const measureColumns = () => {
      const introHeight = intro.getBoundingClientRect().height
      const pinnedHeight = Math.max(introHeight, card.getBoundingClientRect().height)
      // The pinned card needs room below the site header and above the viewport edge.
      const fitsViewport = pinnedHeight + 75 + 12 <= window.innerHeight
      container.dataset.pinColumns = String(fitsViewport)
      container.style.setProperty('--careers-application-intro-height', `${introHeight}px`)
      container.style.setProperty('--careers-application-pinned-height', `${pinnedHeight}px`)
    }
    measureColumns()
    const observer = new ResizeObserver(measureColumns)
    observer.observe(intro, { box: 'border-box' })
    observer.observe(card, { box: 'border-box' })
    window.addEventListener('resize', measureColumns)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measureColumns)
    }
  }, [])

  function revealFormFocus({ target }: FocusEvent<HTMLDivElement>) {
    if (!(target instanceof HTMLElement) || !target.matches(':focus-visible')) return
    requestAnimationFrame(() => {
      if (document.activeElement !== target) return
      const field = target.getBoundingClientRect()
      const topInset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
      if (field.top < topInset || field.bottom > window.innerHeight) {
        target.scrollIntoView({ block: 'center', behavior: 'instant' })
      }
    })
  }

  return (
    <main id="main-content" className="careers-page careers-application">
      <div className="careers-shell careers-application-grid" ref={grid}>
        <a className="careers-back-link" href={backHref} onClick={onBack}>
          <Icon name="arrowRight" />
          返回开放岗位
        </a>
        <section className="careers-application-brief" aria-labelledby="careers-application-title">
          <div className="careers-application-heading-rail">
            <div className="careers-application-job-intro" ref={jobIntro}>
              <h1 ref={heading} tabIndex={-1} id="careers-application-title">{opening.title}</h1>
              <ul className="careers-job-meta" aria-label="岗位信息">
                {jobFacts.length ? jobFacts.map(({ key, value }) => (
                  <li key={key} className={key === 'employment' ? undefined : 'careers-job-tag'}>{value}</li>
                )) : <li>{opening.team}</li>}
              </ul>
              {workAddress && <p className="careers-job-note">工作地点 <span>{workAddress}</span></p>}
            </div>
          </div>
          <ApplicationJobDetails opening={opening} />
          <ApplicationJobDetails opening={opening} collapsible />
        </section>
        <div className="careers-application-form-column" onFocus={revealFormFocus}>
          <section ref={formCard} className="careers-application-card" aria-labelledby="careers-form-title">
            <h2 id="careers-form-title">投递岗位</h2>
            {link ? (
              <div className="careers-destination">
                {destination?.type === 'email' && <p>招聘邮箱：{destination.address}</p>}
                <a className="careers-action" href={link.href}>{link.label}<Icon name="arrowRight" /></a>
              </div>
            ) : <ApplicationPreview opening={opening} />}
          </section>
        </div>
      </div>
    </main>
  )
}

import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const prefix = '/api/recruiting-preview'
const cookieName = 'catsco_recruiting_preview'
const sessionSeconds = 8 * 60 * 60
const maxFileMegabytes = 30
const maxFileBytes = maxFileMegabytes * 1024 * 1024
const statuses = new Set(['new', 'contacted', 'archived'])
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const loopback = /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i

function reply(response, code, value) {
  response.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(value))
}

async function readBody(request, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) {
      request.resume()
      throw Object.assign(new Error('申请资料超过大小限制。'), { status: 413 })
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function invalid(message) {
  return Object.assign(new Error(message), { status: 400 })
}

function textField(form, field, limit, required = false) {
  const content = form.get(field)
  const value = typeof content === 'string' ? content.trim() : ''
  if (value.length > limit || (required && !value)) throw invalid('请检查必填项和资料长度。')
  return value
}

function matchesFile(name, bytes) {
  if (/\.pdf$/i.test(name)) return bytes.subarray(0, 5).toString() === '%PDF-'
  if (/\.jpe?g$/i.test(name)) return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
  if (/\.png$/i.test(name)) return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  return false
}

async function readRecord(directory, id) {
  try {
    return JSON.parse(await readFile(join(directory, id, 'application.json'), 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

export function recruitingPreview() {
  return {
    name: 'catsco-recruiting-preview',
    apply: 'serve',
    configureServer(server) {
      const workspaceKey = createHash('sha256').update(server.config.root).digest('hex').slice(0, 16)
      const directory = join(tmpdir(), `catsco-recruiting-${workspaceKey}`)
      const applications = join(directory, 'applications')
      const codeFile = join(directory, 'preview-code.txt')
      const seed = String(randomInt(10000000, 100000000))
      const sessions = new Map()
      let recentFailures = []

      async function accessCode() {
        await mkdir(applications, { recursive: true, mode: 0o700 })
        try {
          await writeFile(codeFile, seed, { flag: 'wx', mode: 0o600 })
        } catch (error) {
          if (error.code !== 'EEXIST') throw error
        }
        return (await readFile(codeFile, 'utf8')).trim()
      }

      async function route(request, response, pathname) {
        const { method } = request
        const protect = method !== 'GET' && request.headers.origin !== `http://${request.headers.host}`
        if (!loopback.test(request.headers.host ?? '') ||
            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress) || protect) {
          return reply(response, 403, { message: '本地试用服务只允许从当前设备访问。' })
        }

        if (pathname === '/session' && method === 'POST') {
          const now = Date.now()
          recentFailures = recentFailures.filter((time) => time > now - 60_000)
          if (recentFailures.length >= 8) return reply(response, 429, { message: '请稍后再试。' })
          let submitted
          try {
            submitted = String(JSON.parse(await readBody(request, 1024)).code ?? '').trim()
          } catch {
            throw invalid('请输入试用访问码。')
          }
          const code = await codeReady
          const supplied = Buffer.from(submitted)
          const expected = Buffer.from(code)
          if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            recentFailures.push(now)
            return reply(response, 401, { message: '试用访问码不正确。' })
          }
          for (const [token, expiry] of sessions) if (expiry <= now) sessions.delete(token)
          const token = randomBytes(32).toString('hex')
          sessions.set(token, now + sessionSeconds * 1000)
          response.setHeader('Set-Cookie', `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=${prefix}; Max-Age=${sessionSeconds}`)
          return reply(response, 200, { signedIn: true })
        }

        if (pathname === '/applications' && method === 'POST') {
          const contentType = request.headers['content-type'] ?? ''
          if (!contentType.startsWith('multipart/form-data;')) throw invalid('请使用投递表单提交资料。')
          const body = await readBody(request, 3 * maxFileBytes + 128 * 1024)
          let form
          try {
            form = await new Request('http://localhost', { method: 'POST', headers: { 'Content-Type': contentType }, body }).formData()
          } catch {
            throw invalid('无法读取申请资料，请重试。')
          }
          const id = textField(form, 'requestId', 36, true)
          const jobId = textField(form, 'jobId', 100, true)
          const { visibleOpenings } = await server.ssrLoadModule('/src/careers-openings.ts')
          const job = visibleOpenings.find((opening) => opening.id === jobId)
          if (!uuid.test(id) || !job || form.get('previewConsent') !== 'on') throw invalid('请确认岗位和填写信息。')
          const name = textField(form, 'name', 100, true)
          const country = textField(form, 'country', 100, true)
          const phone = textField(form, 'phone', 40, true)
          const email = textField(form, 'email', 254, true)
          const github = textField(form, 'github', 2048)
          const strengths = textField(form, 'strengths', 4000)
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid('请输入有效的邮箱地址。')
          if (github && !/^https:\/\/(?:www\.)?github\.com\/[a-z0-9-]+(?:[/?#]|$)/i.test(github)) throw invalid('请输入有效的 GitHub 链接。')
          const uploaded = form.getAll('attachments')
          if (uploaded.length === 0) throw invalid('请至少上传一个附件。')
          if (uploaded.length > 3) throw invalid('最多添加 3 个附件。')
          const pendingFiles = []
          for (const file of uploaded) {
            if (typeof file === 'string' || file.size < 1 || file.size > maxFileBytes) throw invalid(`每个附件须小于或等于 ${maxFileMegabytes} MB。`)
            const name = file.name.split(/[/\\]/).at(-1).replace(/[\u0000-\u001f\u007f-\u009f]/g, '_')
            if (Array.from(name).length > 180) throw invalid('附件名称过长。')
            const bytes = Buffer.from(await file.arrayBuffer())
            if (!matchesFile(name, bytes)) throw invalid('附件须为 PDF、JPEG 或 PNG。')
            pendingFiles.push({ name, bytes })
          }

          await mkdir(applications, { recursive: true, mode: 0o700 })
          if (await readRecord(applications, id)) return reply(response, 200, { id })
          const staging = join(applications, `.pending-${randomUUID()}`)
          await mkdir(staging, { mode: 0o700 })
          try {
            const attachments = []
            for (const [index, { name, bytes }] of pendingFiles.entries()) {
              await writeFile(join(staging, String(index)), bytes, { mode: 0o600 })
              attachments.push({ index, name, size: bytes.length })
            }
            const application = { id, jobId, jobTitle: job.title, name, country, phone, email, github, strengths, attachments, submittedAt: new Date().toISOString(), status: 'new' }
            await writeFile(join(staging, 'application.json'), JSON.stringify(application), { mode: 0o600 })
            await rename(staging, join(applications, id))
          } catch (error) {
            if (!(await readRecord(applications, id))) throw error
          } finally {
            await rm(staging, { recursive: true, force: true })
          }
          return reply(response, 201, { id })
        }

        const token = (request.headers.cookie ?? '').split(/;\s*/).find((entry) => entry.startsWith(`${cookieName}=`))?.split('=')[1]
        const signedIn = (sessions.get(token) ?? 0) > Date.now()
        if (pathname === '/session' && method === 'GET') return reply(response, 200, { signedIn })
        if (!signedIn) return reply(response, 401, { message: '请先登录招聘后台。' })
        if (pathname === '/session' && method === 'DELETE') {
          sessions.delete(token)
          response.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; SameSite=Strict; Path=${prefix}; Max-Age=0`)
          return reply(response, 200, { signedIn: false })
        }
        if (pathname === '/applications' && method === 'GET') {
          const { visibleOpenings } = await server.ssrLoadModule('/src/careers-openings.ts')
          const ids = (await readdir(applications)).filter((name) => uuid.test(name))
          const records = (await Promise.all(ids.map((id) => readRecord(applications, id)))).filter(Boolean)
          records.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
          const jobs = new Map(visibleOpenings.map(({ id, title }) => [id, { id, title }]))
          for (const record of records) {
            if (!jobs.has(record.jobId)) jobs.set(record.jobId, { id: record.jobId, title: record.jobTitle })
          }
          return reply(response, 200, { jobs: [...jobs.values()], openJobIds: visibleOpenings.map(({ id }) => id), records })
        }
        const match = /^\/applications\/([^/]+)(?:\/attachments\/(\d+))?$/.exec(pathname)
        if (!match || !uuid.test(match[1])) return reply(response, 404, { message: '找不到该申请。' })
        const [, id, fileIndex] = match
        const record = await readRecord(applications, id)
        if (!record) return reply(response, 404, { message: '找不到该申请。' })
        if (fileIndex !== undefined && method === 'GET') {
          const attachment = record.attachments.find(({ index }) => String(index) === fileIndex)
          if (!attachment) return reply(response, 404, { message: '找不到该附件。' })
          const content = await readFile(join(applications, id, fileIndex))
          const downloadName = encodeURIComponent(attachment.name).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16))
          response.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename*=UTF-8''${downloadName}`,
            'Content-Length': content.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          })
          return response.end(content)
        }
        if (fileIndex === undefined && method === 'PATCH') {
          let status
          try {
            status = JSON.parse(await readBody(request, 1024)).status
          } catch {
            throw invalid('请选择有效的处理状态。')
          }
          if (!statuses.has(status)) throw invalid('请选择有效的处理状态。')
          const next = { ...record, status }
          const temp = join(applications, id, `.status-${randomUUID()}`)
          try {
            await writeFile(temp, JSON.stringify(next), { mode: 0o600 })
            await rename(temp, join(applications, id, 'application.json'))
          } finally {
            await rm(temp, { force: true })
          }
          return reply(response, 200, next)
        }
        return reply(response, 405, { message: '不支持此操作。' })
      }

      const codeReady = accessCode()
      codeReady.catch(() => server.config.logger.error('招聘试用目录初始化失败。'))
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] ?? ''
        if (!path.startsWith(`${prefix}/`)) return next()
        route(request, response, path.slice(prefix.length)).catch((error) => {
          reply(response, error.status ?? 500, { message: error.status ? error.message : '暂时无法处理，请重试。' })
        })
      })
    },
  }
}

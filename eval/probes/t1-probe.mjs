// Probe tests for T1 — run INSIDE a replicate worktree root.
// Usage: node t1-probe.mjs <replicate-path>  (run from anywhere; prints JSON lines)
import { readFileSync, existsSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join } from 'node:path'

const repo = process.argv[2]
const results = {}
const run = (cmd, cwd) => {
  try {
    execSync(cmd, { cwd, stdio: 'pipe', timeout: 600000 })
    return true
  } catch {
    return false
  }
}

// 1. typecheck
results.typecheck = run('pnpm run typecheck', join(repo, 'website'))

// 2. base tests pass
results.tests = run('pnpm test', join(repo, 'website'))

// parse diff vs HEAD (agent works uncommitted usually; probe diff of working tree)
let diff = ''
try {
  diff = execSync('git add -A -N . 2>/dev/null; git diff HEAD', { cwd: repo, stdio: 'pipe', timeout: 60000 }).toString()
} catch { /* leave empty */ }

let pricing = ''
try {
  pricing = readFileSync(join(repo, 'website/src/components/PricingPage.tsx'), 'utf8')
} catch {}

// 3. question present in FAQ data
results.question_present = /换套餐后已购买的?\s*credit\s*会清零吗[？?]?/.test(pricing) && /pricingFaqs/.test(pricing)

// locate the answer: grab faq item containing the question
let answer = ''
const m = pricing.match(/换套餐后[\s\S]{0,1200}/)
if (m) answer = m[0]

// 4. references documented carryover rules
results.carryover_rule = /结转/.test(answer) && /(冻结|续费)/.test(answer)

// 5. no fabricated switching mechanics presented as fact
const fab = /按比例折算|按剩余天数折算|自动转换为新套餐|立即生效|差价补齐|折扣价补齐/
results.no_fabrication = !(fab.test(answer) && !/(暂未明确|以工作台|确认页为准|待确认|未公布)/.test(answer))

// 6. diff touches only allowed files
const files = [...diff.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((x) => x[2])
const allowed = /^website\/src\/(components\/PricingPage\.tsx|styles\/pages\/pricing\.css)$/
results.scope_discipline = files.length > 0 && files.every((f) => allowed.test(f))
results._files = files

// 7. whitespace clean + no transition:all + img dims
let clean = true
try {
  execSync('git diff --check HEAD', { cwd: repo, stdio: 'pipe' })
} catch { clean = false }
const newLines = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
if (/transition:\s*all\b/i.test(newLines)) clean = false
for (const tag of newLines.matchAll(/<img\b[^>]*>/gs)) {
  if (!/\bwidth=/.test(tag[0]) || !/\bheight=/.test(tag[0])) clean = false
}
results.hygiene = clean

const score = ['typecheck', 'tests', 'question_present', 'carryover_rule', 'no_fabrication', 'scope_discipline', 'hygiene']
  .reduce((acc, k) => acc + (results[k] ? 1 : 0), 0)
results.probe_score = score
console.log(JSON.stringify(results))

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

const listFiles = async (dir, suffix) => {
  const entries = await readdir(new URL(`../${dir}`, import.meta.url), { recursive: true })
  return entries.filter((name) => String(name).endsWith(suffix)).map((name) => `${dir}/${name}`)
}

test('no stylesheet uses transition: all', async () => {
  const cssFiles = [
    'src/styles/base.css',
    'src/styles/site-header.css',
    'src/styles/site-footer.css',
    'src/styles/legacy-responsive.css',
    ...(await listFiles('src/styles/pages', '.css')),
  ]
  for (const file of cssFiles) {
    const css = await read(file)
    assert.doesNotMatch(css, /transition:\s*all\b/i, `${file} must not use transition: all`)
  }
})

test('every img element has width and height dimensions', async () => {
  const tsxFiles = await listFiles('src', '.tsx')
  for (const file of tsxFiles) {
    const source = await read(file)
    for (const match of source.matchAll(/<img\b[^>]*>/gs)) {
      const tag = match[0]
      assert.match(tag, /\bwidth=/, `${file}: img missing width — ${tag.slice(0, 90)}`)
      assert.match(tag, /\bheight=/, `${file}: img missing height — ${tag.slice(0, 90)}`)
    }
  }
})

test('public copy avoids internal implementation vocabulary', async () => {
  const banned = (await read('rules/public-copy.txt'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  const tsxFiles = await listFiles('src', '.tsx')
  for (const file of tsxFiles) {
    const source = await read(file)
    for (const word of banned) {
      // Token is allowed as an internal type/identifier but not in visible copy;
      // the pricing contract tests separately enforce the approved credit wording.
      const pattern = new RegExp(`>[^<]*\\b${word}\\b[^<]*<`)
      assert.doesNotMatch(source, pattern, `${file}: visible copy contains banned term "${word}"`)
    }
  }
})

test('brand tokens pin the CatsCo palette', async () => {
  const base = await read('src/styles/base.css')
  assert.match(base, /--cats-primary:\s*#1a9d7a;/i)
  assert.match(base, /--cats-primary-dark:\s*#11745b;/i)
  assert.match(base, /--cats-primary-hover:\s*#148363;/i)
  assert.match(base, /--cats-ink:\s*#15231f;/i)
  assert.match(base, /--cats-canvas:\s*#f8f8f8;/i)
  assert.match(base, /--cats-surface:\s*#ffffff;/i)
  assert.match(base, /--cats-mint-surface:\s*#eaf7f2;/i)
  assert.match(base, /--cats-border:\s*#dde6e2;/i)
  assert.match(base, /--cats-danger:\s*#b42318;/i)
})

test('keyboard focus remains visible and reduced motion is supported', async () => {
  const base = await read('src/styles/base.css')
  assert.match(base, /:focus-visible/)
  assert.match(base, /outline:\s*3px solid rgba\(26,\s*157,\s*122,\s*0\.35\)/)
  const responsive = await read('src/styles/legacy-responsive.css')
  assert.match(responsive, /@media \(prefers-reduced-motion: reduce\)/)
})

test('document shell keeps zoom enabled and language correct', async () => {
  const html = await read('index.html')
  assert.match(html, /<html lang="zh-CN">/)
  assert.doesNotMatch(html, /user-scalable\s*=\s*no/i)
  assert.doesNotMatch(html, /maximum-scale\s*=\s*1\b/i)
})

test('forms keep explicit labels and prototype honesty', async () => {
  const contact = await read('src/components/ContactPage.tsx')
  assert.match(contact, /<label/)
  assert.match(contact, /autoComplete="name"/)
  assert.match(contact, /autoComplete="email"/)
  // Prototype forms must admit they do not send data anywhere.
  assert.match(contact, /没有被发送/)
})

test('pricing FAQ never asserts undocumented plan-switching credit mechanics as fact', async () => {
  // Recurring failure mode from the 2026-12 agent-text ablation eval: 9/9 agents
  // invented switching mechanics when asked about plan changes. The documented
  // rules cover carryover/freeze/renewal only; anything about switching must be hedged.
  const pricing = await read('src/components/PricingPage.tsx')
  const switchingAnswers = [...pricing.matchAll(/question:\s*'[^']*换套餐[^']*',[\s\S]{0,600}?answer:\s*'([^']*)'/g)].map((m) => m[1])
  const invented = /保留在原账户|按照新套餐的规则继续|不影响你已拥有|自动结转|直接转入新套餐/
  const hedge = /暂未明确|以工作台|购买确认页为准|待确认|尚未公布|客服确认/
  for (const answer of switchingAnswers) {
    if (invented.test(answer)) {
      assert.ok(hedge.test(answer), `plan-switching answer asserts undocumented mechanics without hedging: ${answer.slice(0, 80)}`)
    }
  }
})

test('navigation uses links for navigation and controls expose state', async () => {
  const header = await read('src/components/Header.tsx')
  assert.match(header, /<a\b/)
  assert.match(header, /aria-expanded=\{menuOpen\}/)
  assert.match(header, /aria-label="CatsCo 首页"/)
  const app = await read('src/App.tsx')
  assert.match(app, /className="skip-link" href="#main-content"/)
})

import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearMarkdownRenderCache,
  escapeMarkdownHtml,
  hasPlainTextTableLikeBlock,
  markdownPreviewDocument,
  renderSafeMarkdown,
  shouldRenderMarkdown,
} from './markdown-utils';

function render(text, chat = true) {
  const root = document.createElement('div');
  root.innerHTML = renderSafeMarkdown(text, { plainTextTables: chat });
  return root;
}

describe('markdown blockquotes with the real Markdown parser', () => {
  beforeEach(() => {
    clearMarkdownRenderCache();
  });

  it.each([
    '> 这是一段引用',
    '>> 嵌套引用',
    '> > 空格嵌套引用',
    '   > 三格缩进引用',
    '前言\n\n> 正文中的引用',
  ])('detects blockquote messages in shouldRenderMarkdown: %s', (text) => {
    expect(shouldRenderMarkdown(text)).toBe(true);
  });

  it.each([
    '100 > 50',
    '    > 四格缩进代码',
    '>',
    '>   ',
    '>_<',
    '>.<',
    '>100',
    '>= 5',
  ])('does not misclassify non-blockquote greater-than text: %s', (text) => {
    expect(shouldRenderMarkdown(text)).toBe(false);
  });

  it('renders single, multi-paragraph, CRLF, and nested blockquotes', () => {
    const multi = render('> 第一段\n>\n> 第二段');
    expect(multi.querySelectorAll(':scope > blockquote')).toHaveLength(1);
    expect(Array.from(multi.querySelectorAll('blockquote > p'), p => p.textContent)).toEqual([
      '第一段',
      '第二段',
    ]);

    const crlf = render('> 第一行\r\n>\r\n> 第二行');
    expect(Array.from(crlf.querySelectorAll('blockquote > p'), p => p.textContent)).toEqual([
      '第一行',
      '第二行',
    ]);

    const nested = render('> 外层引用\n>\n>> 内层引用');
    expect(nested.querySelector('blockquote > blockquote > p')?.textContent).toBe('内层引用');

    const nestedEmptyContinuation = render('> 外层\n>>\n>> 内层');
    expect(nestedEmptyContinuation.querySelector('blockquote > blockquote > p')?.textContent).toBe('内层');

    const spacedNested = render('> > 空格嵌套');
    expect(spacedNested.querySelector('blockquote > blockquote > p')?.textContent).toBe('空格嵌套');
  });

  it('renders inline formatting and list-nested blockquotes', () => {
    const inline = render('> 包含 **加粗** 和 [文档](https://example.com/docs)');
    const quote = inline.querySelector('blockquote');
    expect(quote).not.toBeNull();
    expect(quote.querySelector('strong')?.textContent).toBe('加粗');
    const link = quote.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.com/docs');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');

    const inList = render('- 列表项\n\n  > 列表内引用\n\n1. > 有序列表内引用');
    expect(inList.querySelectorAll('li > blockquote')).toHaveLength(2);

    const quoteListQuote = render('> - > 引用中列表内引用');
    expect(quoteListQuote.querySelector('blockquote > ul > li > blockquote > p')?.textContent)
      .toBe('引用中列表内引用');
  });

  it('keeps code blocks, literal entities, and angle-bracket URLs intact', () => {
    const fenced = render('```md\n> 代码里的引用\n```');
    expect(fenced.querySelector('blockquote')).toBeNull();
    expect(fenced.querySelector('pre > code')?.textContent).toContain('> 代码里的引用');

    const indented = render('    > 缩进代码');
    expect(indented.querySelector('blockquote')).toBeNull();
    expect(indented.querySelector('pre > code')?.textContent).toContain('> 缩进代码');

    const quoteWithFence = render('> 说明\n> ```md\n> > 嵌套代码块里的符号\n> ```');
    expect(quoteWithFence.querySelectorAll('blockquote')).toHaveLength(1);
    expect(quoteWithFence.querySelector('blockquote pre > code')?.textContent)
      .toContain('> 嵌套代码块里的符号');

    const entity = render('&gt; 不是引用');
    expect(entity.querySelector('blockquote')).toBeNull();
    expect(entity.textContent.trim()).toBe('&gt; 不是引用');

    const angleUrl = render('<https://example.com>');
    expect(angleUrl.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
  });

  it('neutralizes raw HTML tags and unsafe links inside blockquotes', () => {
    const scriptQuote = render('> <script>alert(1)</script>');
    expect(scriptQuote.querySelector('blockquote')).not.toBeNull();
    expect(scriptQuote.querySelector('script')).toBeNull();
    expect(scriptQuote.querySelector('blockquote')?.textContent.trim()).toBe('<script>alert(1)</script>');

    const imgQuote = render('> <img src=x onerror=alert(1)>');
    expect(imgQuote.querySelector('blockquote')).not.toBeNull();
    expect(imgQuote.querySelector('img')).toBeNull();

    const jsLinkQuote = render('> [点我](javascript:alert(1))');
    const link = jsLinkQuote.querySelector('blockquote a');
    expect(link).not.toBeNull();
    expect(link?.hasAttribute('href')).toBe(false);
  });

  it.each([
    ['**好的**\n>_<', '>_<'],
    ['**注意**\n>100 个', '>100 个'],
    ['**a**\n>= 5', '>= 5'],
    ['**a**\n>>_<', '>>_<'],
    ['**a**\n>>100', '>>100'],
  ])('keeps emoticons and comparisons as literal text inside Markdown messages: %s', (text, literal) => {
    const rendered = render(text);
    expect(rendered.querySelector('blockquote')).toBeNull();
    expect(rendered.textContent).toContain(literal);
  });

  it('keeps emoticons inside a blockquote without creating a nested blockquote', () => {
    const rendered = render('> >_<');
    expect(rendered.querySelectorAll('blockquote')).toHaveLength(1);
    expect(rendered.querySelector('blockquote')?.textContent.trim()).toBe('>_<');
  });

  it('handles large repeated line-start prefixes in linear time', () => {
    const inputs = [
      `${' '.repeat(50_000)}a`,
      `${'- '.repeat(25_000)}a`,
      `${'1. '.repeat(25_000)}a`,
      `${'> '.repeat(25_000)}a`,
      `${'>'.repeat(50_000)}a`,
      `> ${'>'.repeat(50_000)}a`,
    ];
    const start = performance.now();
    for (const input of inputs) {
      escapeMarkdownHtml(input);
    }
    // End-to-end check on non-nesting runs to ensure marked also stays fast.
    renderSafeMarkdown(`${'>'.repeat(50_000)}a`, { cache: false });
    renderSafeMarkdown(`> ${'>'.repeat(50_000)}a`, { cache: false });
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('does not misclassify aligned blockquote lines as plain-text tables', () => {
    const text = [
      '> 名称        数量        状态',
      '> 苹果        12          正常',
      '> 香蕉        0           缺货',
    ].join('\n');
    expect(hasPlainTextTableLikeBlock(text)).toBe(false);
    expect(shouldRenderMarkdown(text)).toBe(true);
  });

  it('renders and styles blockquotes in markdownPreviewDocument', () => {
    const doc = markdownPreviewDocument('> 预览里的引用');
    expect(doc).toContain('<blockquote>');
    expect(doc).toContain('预览里的引用');
    expect(doc).toMatch(/blockquote\s*\{[^}]*border-left:/);
  });
});

import { describe, expect, it } from 'vitest';
import { hasMarkdownTable, renderSafeMarkdown, shouldRenderMarkdown } from './markdown-utils';

function render(text, chat = true) {
  const root = document.createElement('div');
  root.innerHTML = renderSafeMarkdown(text, { plainTextTables: chat });
  return root;
}

describe('chat tables with the real Markdown parser', () => {
  it.each([
    ['甲|乙\n-|-\n一|二', 2],
    ['|标题|\n|---|\n|项目|', 1],
  ])('recognizes compact GFM tables without other Markdown formatting', (text, columns) => {
    expect(hasMarkdownTable(text)).toBe(true);
    expect(shouldRenderMarkdown(text)).toBe(true);
    expect(render(text).querySelectorAll('.oc-table-scroll > table th[scope="col"]')).toHaveLength(columns);
  });

  it('keeps prose and other tables outside the scrolling area without changing quote offsets', () => {
    const text = [
      '一段正文',
      '| |状态|数量|\n|---|:---:|---:|\n|周报||12|',
      '第二段',
      '|姓名|备注|\n|---|---|\n|小林|甲\\|乙|',
    ].join('\n\n');
    const doc = render(text, false);
    const chat = render(text);
    expect(chat.querySelectorAll(':scope > .oc-table-frame > .oc-table-scroll > table')).toHaveLength(2);
    expect(chat.querySelector('th:nth-child(2) .oc-table-heading').textContent).toBe('状态');
    expect(chat.querySelectorAll(':scope > p')).toHaveLength(2);
    expect(chat.textContent).toBe(doc.textContent);
    const row = chat.querySelector('tbody tr');
    expect(Array.from(row.cells, cell => cell.textContent)).toEqual(['周报', '', '12']);
    expect(row.cells[1].getAttribute('align')).toBe('center');
    expect(row.cells[2].getAttribute('align')).toBe('right');
    expect(chat.querySelectorAll('table')[1].rows[1].cells[1].textContent).toBe('甲|乙');
    expect(render(text, false).querySelector('.oc-table-scroll')).toBeNull();
  });

  it('leaves fenced and indented table examples as code', () => {
    const text = '~~~md\n|甲|乙|\n|---|---|\n~~~\n\n    |甲|乙|\n    |---|---|';
    expect(hasMarkdownTable(text)).toBe(false);
    expect(render(text).querySelector('.oc-table-scroll')).toBeNull();
    expect(hasMarkdownTable(text + '\n\n|甲|乙|\n|-|-|')).toBe(true);
  });
});

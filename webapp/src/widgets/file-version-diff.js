import { fetchWithRequestError } from '../utils/request-error';

function shapeText(shape) {
  if (shape.children) return shape.children.flatMap(shapeText);
  if (shape.table) return shape.table.cells.map(cell => cell.text);
  return shape.text ? [shape.text] : [];
}

// Use the same parsers as the editors. Only compare the saved body text,
// including table cells, without mounting a second editable Office document.
export async function versionText({ src, file, kind }, signal) {
  const office = kind === 'docx' || kind === 'pptx';
  const limit = (office ? 60 : 5) * 1024 * 1024;
  const checkSize = size => {
    if (size > limit) throw new Error('文件过大，请下载后查看。');
  };
  checkSize(file.size);
  const response = await fetchWithRequestError(src, {
    mode: 'same-origin', redirect: 'error', timeoutMs: 15000, signal,
  });
  if (!response.ok) throw new Error('无法读取这个版本，请检查文件是否可用。');
  checkSize(Number(response.headers?.get?.('Content-Length')));
  if (!office) {
    const text = await response.text();
    checkSize(text.length);
    return text;
  }
  const bytes = await response.arrayBuffer();
  checkSize(bytes.byteLength);
  if (kind === 'docx') {
    const { parseDocx } = await import('../office/docx/parse');
    const { blocks } = await parseDocx(bytes);
    return blocks.flatMap(block => block.cells?.map(cell => cell.text) || [block.text]).join('\n');
  }
  const { parsePptx } = await import('../office/pptx/parse');
  const { slides } = await parsePptx(bytes);
  return slides.map((slide, i) => [`第 ${i + 1} 页`, ...slide.shapes.flatMap(shapeText)].join('\n')).join('\n');
}

// Trim shared context before computing the longest common subsequence.
// Bound the table for files with very few matching lines. A large replacement
// is still shown in full, grouped as one deletion and one insertion.
export function changedLines(before, after) {
  const split = text => text ? text.split(/\r\n?|\n/, 20001) : [];
  const a = split(before);
  const b = split(after);
  if (a.length > 20000 || b.length > 20000) return null;
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  if (start === endA && start === endB) return [];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

  const groups = [];
  const add = (type, lines) => {
    if (!lines.length) return;
    const last = groups.at(-1);
    if (last?.type === type) last.lines.push(...lines);
    else groups.push({ type, lines });
  };
  add('same', a.slice(0, start));
  const rows = endA - start, cols = endB - start;
  if (!rows || !cols || rows * cols > 1500000) {
    add('removed', a.slice(start, endA));
    add('added', b.slice(start, endB));
  } else {
    const width = cols + 1;
    const matches = new Uint16Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = cols - 1; j >= 0; j--) {
        const k = i * width + j;
        matches[k] = a[start + i] === b[start + j]
          ? matches[k + width + 1] + 1 : Math.max(matches[k + width], matches[k + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < rows && j < cols) {
      const k = i * width + j;
      if (a[start + i] === b[start + j]) { add('same', [a[start + i++]]); j++; }
      else if (matches[k + width] >= matches[k + 1]) add('removed', [a[start + i++]]);
      else add('added', [b[start + j++]]);
    }
    add('removed', a.slice(start + i, endA));
    add('added', b.slice(start + j, endB));
  }
  add('same', a.slice(endA));
  return groups;
}

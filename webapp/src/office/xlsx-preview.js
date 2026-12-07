import { openPackage, readRelationships } from './ooxml/zip';

const workbookPath = 'xl/workbook.xml';
const readXML = async (pkg, path) => {
  const source = await pkg.text(path);
  return source ? new DOMParser().parseFromString(source, 'application/xml') : null;
};
const children = (element, tag) => [...(element?.children || [])].filter(child => child.localName === tag);
const nodes = (element, tag) => [...(element?.getElementsByTagNameNS('*', tag) || [])];
const richText = element => nodes(element, 't').map(node => node.textContent).join('');

function cellColumn(reference) {
  let column = 0;
  for (const letter of reference?.match(/^[A-Z]+/)?.[0] || '') column = column * 26 + letter.charCodeAt(0) - 64;
  return column ? column - 1 : null;
}

export async function readXlsxPreview(bytes, { rows: rowLimit, columns: columnLimit, sheetLimit = Infinity }) {
  const pkg = await openPackage(bytes);
  const workbook = await readXML(pkg, workbookPath);
  const relationships = await readRelationships(pkg, workbookPath);
  const stringsPart = [...relationships.values()].find(rel => rel.type?.endsWith('/sharedStrings'))?.resolved;
  const strings = nodes(await readXML(pkg, stringsPart || 'xl/sharedStrings.xml'), 'si').map(richText);
  return Promise.all(nodes(workbook, 'sheet').slice(0, sheetLimit).map(async sheet => {
    const relationId = sheet.getAttribute('r:id');
    const path = relationships.get(relationId)?.resolved;
    if (!path) return null;
    const xml = await readXML(pkg, path);
    const data = [];
    let totalRows = 0;
    let totalColumns = 0;
    for (const row of nodes(xml, 'row')) {
      const index = Number(row.getAttribute('r')) || totalRows + 1;
      totalRows = Math.max(totalRows, index);
      const values = [];
      let nextColumn = 0;
      for (const cell of children(row, 'c')) {
        const column = cellColumn(cell.getAttribute('r')) ?? nextColumn;
        nextColumn = column + 1;
        totalColumns = Math.max(totalColumns, nextColumn);
        if (index > rowLimit || column >= columnLimit) continue;
        const type = cell.getAttribute('t');
        const raw = children(cell, 'v')[0]?.textContent ?? '';
        values[column] = type === 's' ? strings[Number(raw)] || ''
          : type === 'inlineStr' ? richText(children(cell, 'is')[0])
            : type === 'b' ? raw === '1' : raw;
      }
      if (index <= rowLimit) data[index - 1] = values;
    }
    return { sheet: sheet.getAttribute('name'), data: Array.from(data, row => row || []), totalRows, totalColumns };
  })).then(sheets => sheets.filter(Boolean));
}

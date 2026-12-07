import React, { memo, useEffect, useMemo, useState } from 'react';
import LoadingState from './loading-state';

export const SPREADSHEET_PREVIEW_MAX_ROWS = 200;
export const SPREADSHEET_PREVIEW_MAX_COLUMNS = 50;
export const SPREADSHEET_PREVIEW_MAX_BYTES = 12 * 1024 * 1024;

function columnLabel(index) {
  let label = '';
  let value = index + 1;
  while (value > 0) {
    value -= 1;
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26);
  }
  return label;
}

function formatCellValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().replace('T', ' ').slice(0, 16);
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

function normalizeRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => (Array.isArray(row) ? row : [row]));
}

function normalizeSheet(sheet, index) {
  const rawRows = normalizeRows(sheet?.data || sheet?.rows || []);
  const visibleColumns = rawRows.reduce((max, row) => Math.max(max, row.length), 0);
  const totalRows = Number.isFinite(sheet?.totalRows) ? sheet.totalRows : rawRows.length;
  const totalColumns = Number.isFinite(sheet?.totalColumns) ? sheet.totalColumns : visibleColumns;
  const columnCount = Math.min(Math.max(totalColumns, 1), SPREADSHEET_PREVIEW_MAX_COLUMNS);
  const rows = rawRows
    .slice(0, SPREADSHEET_PREVIEW_MAX_ROWS)
    .map((row) => row.slice(0, SPREADSHEET_PREVIEW_MAX_COLUMNS).map(formatCellValue));

  return {
    name: String(sheet?.sheet || sheet?.name || `Sheet ${index + 1}`),
    rows,
    columnCount,
    totalRows,
    totalColumns,
    truncatedRows: Boolean(sheet?.truncatedRows) || totalRows > SPREADSHEET_PREVIEW_MAX_ROWS,
    truncatedColumns: Boolean(sheet?.truncatedColumns) || totalColumns > SPREADSHEET_PREVIEW_MAX_COLUMNS,
  };
}

function normalizeWorkbook(rawSheets) {
  const sheets = Array.isArray(rawSheets) ? rawSheets : [];
  return sheets.map(normalizeSheet).filter((sheet) => sheet.totalRows > 0 || sheet.totalColumns > 0);
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let rowHasContent = false;
  let inQuotes = false;
  let currentCellCount = 0;
  let totalRows = 0;
  let totalColumns = 0;
  let truncatedRows = false;
  let truncatedColumns = false;
  let fieldStart = 0;
  let quotedChunks = null;

  const finishCell = (endIndex) => {
    const keepCol = currentCellCount < SPREADSHEET_PREVIEW_MAX_COLUMNS;
    const keepCell = rows.length < SPREADSHEET_PREVIEW_MAX_ROWS && keepCol;
    if (!keepCol) {
      truncatedColumns = true;
    }
    if (quotedChunks !== null) {
      if (endIndex > fieldStart) {
        quotedChunks.push(text.slice(fieldStart, endIndex));
      }
      const value = quotedChunks.join('');
      quotedChunks = null;
      if (keepCol && !rowHasContent && value.trim() !== '') {
        rowHasContent = true;
      }
      if (keepCell) {
        row.push(value);
      }
    } else if (keepCell || (keepCol && !rowHasContent)) {
      const value = text.slice(fieldStart, endIndex);
      if (!rowHasContent && value.trim() !== '') {
        rowHasContent = true;
      }
      if (keepCell) {
        row.push(value);
      }
    }
    currentCellCount += 1;
    fieldStart = endIndex + 1;
  };

  const pushRow = () => {
    totalColumns = Math.max(totalColumns, currentCellCount);
    if (rowHasContent || rows.length === 0) {
      totalRows += 1;
      if (rows.length < SPREADSHEET_PREVIEW_MAX_ROWS) {
        rows.push(row);
      } else {
        truncatedRows = true;
      }
    }
    row = [];
    rowHasContent = false;
    currentCellCount = 0;
  };

  const len = text.length;
  for (let index = 0; index < len; index += 1) {
    const code = text.charCodeAt(index);
    if (inQuotes) {
      if (code === 34 /* " */) {
        if (index + 1 < len && text.charCodeAt(index + 1) === 34) {
          if (quotedChunks === null) quotedChunks = [];
          quotedChunks.push(text.slice(fieldStart, index), '"');
          index += 1;
          fieldStart = index + 1;
        } else {
          if (quotedChunks === null) quotedChunks = [];
          if (index > fieldStart) {
            quotedChunks.push(text.slice(fieldStart, index));
          }
          inQuotes = false;
          fieldStart = index + 1;
        }
      }
      continue;
    }

    if (code === 34 /* " */) {
      if (quotedChunks === null) quotedChunks = [];
      if (index > fieldStart) {
        quotedChunks.push(text.slice(fieldStart, index));
      }
      inQuotes = true;
      fieldStart = index + 1;
    } else if (code === 44 /* , */) {
      finishCell(index);
    } else if (code === 13 /* \r */) {
      if (index + 1 >= len || text.charCodeAt(index + 1) !== 10) {
        if (quotedChunks === null) quotedChunks = [];
        if (index > fieldStart) {
          quotedChunks.push(text.slice(fieldStart, index));
        }
        fieldStart = index + 1;
      }
    } else if (code === 10 /* \n */) {
      finishCell(index > fieldStart && text.charCodeAt(index - 1) === 13 ? index - 1 : index);
      fieldStart = index + 1;
      pushRow();
    }
  }

  finishCell(len > fieldStart && text.charCodeAt(len - 1) === 13 ? len - 1 : len);
  pushRow();
  return {
    rows,
    totalRows,
    totalColumns,
    truncatedRows,
    truncatedColumns,
  };
}

function decodeUtf8(buffer) {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(buffer);
  }
  const bytes = Array.from(new Uint8Array(buffer || new ArrayBuffer(0)));
  try {
    return decodeURIComponent(bytes.map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join(''));
  } catch (err) {
    let text = '';
    for (let index = 0; index < bytes.length; index += 8192) {
      text += String.fromCharCode(...bytes.slice(index, index + 8192));
    }
    return text;
  }
}

function parseCsvBuffer(buffer) {
  const text = decodeUtf8(buffer);
  const result = parseCsv(text);
  return [{
    sheet: 'CSV',
    data: result.rows,
    totalRows: result.totalRows,
    totalColumns: result.totalColumns,
    truncatedRows: result.truncatedRows,
    truncatedColumns: result.truncatedColumns,
  }];
}

async function readWorkbookPreview(buffer, sheetLimit) {
  const { readXlsxPreview } = await import('../office/xlsx-preview');
  return readXlsxPreview(buffer, { rows: SPREADSHEET_PREVIEW_MAX_ROWS, columns: SPREADSHEET_PREVIEW_MAX_COLUMNS, sheetLimit });
}

async function parseSpreadsheetBuffer(buffer, kind, sheetLimit) {
  if (kind === 'csv') return parseCsvBuffer(buffer);
  if (sheetLimit === 1) return readWorkbookPreview(buffer, sheetLimit);
  const module = await import('read-excel-file/browser');
  const readExcelFile = module.default || module.readSheet;
  if (!readExcelFile) throw new Error('缺少 Excel 解析器');
  try {
    return await readExcelFile(buffer);
  } catch (error) {
    // Some reader versions return a synchronous result where their internal
    // workbook parser expects a Promise. Use the shared OOXML package reader then.
    if (!(error instanceof TypeError) || !String(error.message).includes('readFiles(...).then')) throw error;
    return readWorkbookPreview(buffer, sheetLimit);
  }
}

export async function readSpreadsheetSheets(buffer, kind, sheetLimit) {
  return normalizeWorkbook(await parseSpreadsheetBuffer(buffer, kind, sheetLimit));
}

function SpreadsheetPreviewComponent({ buffer, kind }) {
  const [sheets, setSheets] = useState([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(Boolean(buffer));
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setSheets([]);
    setActiveIndex(0);
    setError('');
    if (!buffer) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const load = async () => {
      setLoading(true);
      try {
        const normalized = await readSpreadsheetSheets(buffer, kind);
        if (cancelled) return;
        if (normalized.length === 0) {
          setError('没有可预览的表格内容。');
        } else {
          setSheets(normalized);
        }
      } catch (err) {
        if (!cancelled) setError(`表格预览失败：${err.message}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();

    return () => {
      cancelled = true;
    };
  }, [buffer, kind]);

  const activeSheet = sheets[Math.min(activeIndex, Math.max(sheets.length - 1, 0))] || null;
  const columns = useMemo(
    () => Array.from({ length: activeSheet?.columnCount || 0 }, (_, index) => columnLabel(index)),
    [activeSheet?.columnCount],
  );

  if (loading) {
    return <LoadingState kind="document" label="正在解析表格" className="v3-file-preview-state" />;
  }
  if (error) {
    return <div className="v3-file-preview-state error">{error}</div>;
  }
  if (!activeSheet) {
    return <div className="v3-file-preview-state">暂无可预览内容。</div>;
  }

  return (
    <div className="v3-spreadsheet-preview" data-file-annotation-sheet={activeSheet.name}>
      {sheets.length > 1 && (
        <div className="v3-spreadsheet-tabs" role="tablist" aria-label="工作表">
          {sheets.map((sheet, index) => (
            <button
              key={`${sheet.name}-${index}`}
              type="button"
              role="tab"
              aria-selected={index === activeIndex}
              className={index === activeIndex ? 'active' : ''}
              onClick={() => setActiveIndex(index)}
              title={sheet.name}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      )}
      <div className="v3-spreadsheet-summary">
        <strong>{activeSheet.name}</strong>
        <span>{activeSheet.totalRows || 0} 行 · {activeSheet.totalColumns || 0} 列</span>
        {(activeSheet.truncatedRows || activeSheet.truncatedColumns) && (
          <em>仅预览前 {SPREADSHEET_PREVIEW_MAX_ROWS} 行、{SPREADSHEET_PREVIEW_MAX_COLUMNS} 列</em>
        )}
      </div>
      <div className="v3-spreadsheet-grid-wrap">
        <table className="v3-spreadsheet-grid" data-file-annotation-surface="cells">
          <thead>
            <tr>
              <th className="v3-spreadsheet-corner" aria-label="行号" />
              {columns.map((column) => (
                <th key={column}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activeSheet.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <th className="v3-spreadsheet-row-number">{rowIndex + 1}</th>
                {columns.map((column, columnIndex) => {
                  const cell = row[columnIndex] || '';
                  return (
                    <td key={`${rowIndex}-${column}`} title={cell}
                      data-file-annotation-row={rowIndex + 1}
                      data-file-annotation-column={columnIndex + 1}>
                      {cell}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export const SpreadsheetPreview = memo(SpreadsheetPreviewComponent);
export default SpreadsheetPreview;

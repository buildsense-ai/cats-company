// Excluded from normal production builds. Never start a mock session.
export const tablePreviewEnabled = import.meta.env.DEV || import.meta.env.MODE === 'table-preview';

export function isTablePreview(location) {
  return tablePreviewEnabled && ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)
    && location.pathname === '/' && new URLSearchParams(location.search).get('table_preview') === '1';
}

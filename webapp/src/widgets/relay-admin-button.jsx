import React from 'react';
import { Settings2 } from 'lucide-react';

export default function RelayAdminButton({ className, onClick }) {
  return (
    <button type="button" className={className} onClick={onClick} aria-label="模型用量" title="模型用量管理">
      <Settings2 size={17} aria-hidden="true" />
    </button>
  );
}

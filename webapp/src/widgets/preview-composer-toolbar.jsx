import React, { forwardRef } from 'react';
import { MessageSquare, Minus } from 'lucide-react';

const PreviewComposerToolbar = forwardRef(function PreviewComposerToolbar({
  minimized, onMinimize, onRestore, children, ...props
}, ref) {
  return <div {...props} ref={ref} className="cc-app-composer-toolbar" tabIndex={0} role="group" aria-label="输入栏位置">
    {minimized ? <button type="button" className="cc-app-composer-restore" aria-label="展开输入栏"
      title="展开输入栏" onClick={onRestore}><MessageSquare size={16} aria-hidden="true" /></button> : <>
      <button type="button" className="cc-app-composer-minimize" aria-label="最小化输入栏"
        title="最小化输入栏" onClick={onMinimize}><Minus size={16} aria-hidden="true" /></button>
      {children}
    </>}
  </div>;
});

export default PreviewComposerToolbar;

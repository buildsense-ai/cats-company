import React from 'react';
import './artifact-v2-ui-bridge-capsule.css';

export default function ArtifactV2UiBridgeCapsule({
  visible = false,
  botDisplayName = '',
  motionMode = 'smooth',
  onToggleMotionMode,
  onTakeover,
}) {
  if (!visible) return null;

  const trimmedName = String(botDisplayName || '').trim();
  const statusLabel = trimmedName ? `${trimmedName} 正在操作` : '智能体正在操作';
  const isFast = motionMode === 'fast';
  const motionTooltip = isFast
    ? '极速执行 · 点击切换丝滑'
    : '丝滑可观测 · 点击切换极速';

  return (
    <div className="artifact-v2-ui-bridge-capsule-anchor">
      <div
        className="artifact-v2-ui-bridge-capsule"
        role="status"
        aria-live="polite"
      >
        <span className="artifact-v2-ui-bridge-dot" aria-hidden="true" />
        <span className="artifact-v2-ui-bridge-label">{statusLabel}</span>
        <button
          type="button"
          className={`artifact-v2-ui-bridge-motion-btn${isFast ? ' is-fast' : ''}`}
          aria-pressed={isFast ? 'true' : 'false'}
          aria-label={motionTooltip}
          title={motionTooltip}
          onClick={() => onToggleMotionMode?.()}
        >
          <span aria-hidden="true">⚡</span>
        </button>
        <button
          type="button"
          className="artifact-v2-ui-bridge-takeover-btn"
          onClick={() => onTakeover?.()}
        >
          点击接管
        </button>
      </div>
    </div>
  );
}

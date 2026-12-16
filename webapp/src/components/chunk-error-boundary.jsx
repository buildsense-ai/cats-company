import { Component } from 'react';
import { isWorkspaceChunkLoadError } from '../utils/chunk-reload-guard';

// A rejected lazy import can stay cached until the next navigation. Keep
// working siblings mounted and leave any document reload to the user.
export class RecoverableChunkErrorBoundary extends Component {
  state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromProps(props, state) {
    return props.resetKey === state.resetKey ? null : { resetKey: props.resetKey, failed: false };
  }

  static getDerivedStateFromError(error) {
    if (!isWorkspaceChunkLoadError(error)) throw error;
    return { failed: true };
  }

  componentDidCatch(error) {
    this.props.onRecoverableError?.(error);
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}

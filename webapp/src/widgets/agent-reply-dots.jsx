import React from 'react';
import './agent-reply-dots.css';

export default function AgentReplyDots() {
  return (
    <span className="cc-agent-reply-dots" aria-hidden="true">
      {[0, 1, 2, 3, 4].map(index => <span key={index} />)}
    </span>
  );
}

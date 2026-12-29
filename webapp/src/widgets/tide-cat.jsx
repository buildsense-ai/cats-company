import React, { memo, useEffect, useState } from 'react';
import AgentReplyDots from './agent-reply-dots';
import './tide-cat.css';

// The library mascot, with separate eyes and forelock for subtle motion.
export const TideCat = memo(function TideCat({ avatar = false, size = avatar ? 36 : 22 }) {
  return <svg aria-hidden="true" className={avatar ? 'tide-cat v3-avatar bot' : 'tide-cat'}
    width={size} height={size} viewBox="0 0 50 50">
    <path className="tide-cat-curl" d="M24 18Q25 12 20 10Q13 5 23 2" fill="none" stroke="#302724" strokeWidth="3" strokeLinecap="round"/>
    <path fill="#302724" d="M6 25Q2 4 16 15L24 19L34 15Q49 4 44 25L49 32L44 33L48 39Q25 52 2 39L6 34L1 32Z"/>
    <path className="tide-cat-eyes" fill="#ffbd55" d="M13 29h8v4a4 4 0 0 1-8 0zm16 0h8v4a4 4 0 0 1-8 0z"/>
    <path d="M15 19l12-8 8 5-13 8Z" fill="#ec6b36" stroke="#302724" strokeWidth="2"/>
    <path d="M21 16l1 5m4-8 1 5" stroke="#fff0cc" strokeWidth="1.4"/>
  </svg>;
});

// Only mounted during a quiet wait. Keep one stable status for screen readers.
export function TideWait({ label }) {
  const [thinking, setThinking] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setThinking(true), 2500);
    return () => window.clearTimeout(timer);
  }, []);
  return <>
    <span className="tide-wait-label">{label}</span>
    {thinking ? <span className="tide-aside" aria-hidden="true">嗯……</span> : <AgentReplyDots />}
  </>;
}

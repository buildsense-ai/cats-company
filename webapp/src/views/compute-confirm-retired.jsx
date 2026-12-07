import React from 'react';
import '../css/compute-confirm-retired.css';

export const COMPUTE_CONFIRM_PATH = '/compute/confirm';

// Old chat messages still carry confirmation links. The page is gone, so the
// link lands here: it says what to do now (reply in the conversation) instead of
// dropping the user on an unrelated screen.
export function readRetiredQuoteID(search) {
  const raw = new URLSearchParams(search || '').get('quote') || '';
  return /^hpc_[0-9a-f]{32}$/.test(raw.trim()) ? raw.trim() : '';
}

export default function ComputeConfirmRetired({ search }) {
  const quoteID = readRetiredQuoteID(search);
  return (
    <main className="compute-retired" aria-labelledby="compute-retired-title">
      <h1 id="compute-retired-title">算力任务确认已经改在对话里完成</h1>
      <p>
        这个确认页已经下线。回到发起报价的那个对话，回复一句「确认」就会按报价上限预占积分并开始排队。
      </p>
      <p className="compute-retired-hint">
        报价 5 分钟内有效；如果已经过期，在对话里让小猫重新报价即可。
      </p>
      {quoteID && (
        <p className="compute-retired-quote">
          报价编号：<code>{quoteID}</code>
        </p>
      )}
      <a className="compute-retired-back" href="/">返回工作台</a>
    </main>
  );
}

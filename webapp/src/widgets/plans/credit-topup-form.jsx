import React, { useId, useState } from 'react';
import './credit-commerce.css';

export function parseTopupAmount(value) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(value).trim())) return null;
  const [whole, decimal = ''] = String(value).trim().split('.');
  const fen = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return Number.isSafeInteger(fen) ? fen : null;
}

// Give common payment amounts enough travel even when the maximum is ¥10,000.
function AmountRail({ minimum, maximum, presets, fen, setAmount, disabled, helpId }) {
  if (!(minimum > 0 && maximum > minimum)) return null;
  const marks = [...new Set([minimum, ...(presets || []).filter(v =>
    Number.isSafeInteger(v) && v > minimum && v < maximum), maximum])].sort((a,b) => a-b);
  const end = (marks.length - 1) * 100;
  const amount = Math.min(maximum, Math.max(minimum, fen ?? minimum));
  const i = Math.max(0, marks.findIndex(m => m >= amount) - 1);
  const pos = 100 * (i + (amount - marks[i]) / (marks[i+1] - marks[i]));
  function drag(event) {
    const x = Number(event.target.value) / 100;
    const index = Math.min(Math.floor(x), marks.length - 2);
    const value = marks[index] + (marks[index+1] - marks[index]) * (x-index);
    const step = marks[index+1]-marks[index] < 100 ? 1 : 100;
    const next = Math.max(marks[index],Math.min(marks[index+1],Math.round(value / step) * step));
    setAmount(String(next / 100));
  }
  return <div className="q-amount">
    <input type="range" aria-label="拖动选择充值金额" min={0} max={end} step={1}
      disabled={disabled} value={Math.round(pos)} onChange={drag} aria-describedby={helpId}
      onKeyDown={event => {
        const direction = {ArrowRight:1,ArrowUp:1,ArrowDown:-1,ArrowLeft:-1}[event.key];
        if (!direction) return;
        event.preventDefault();
        setAmount(String(Math.max(minimum,Math.min(maximum, amount + direction * 100)) / 100));
      }}
      aria-valuetext={'¥' + amount/100} style={{'--paid': (pos/end*100)+'%'}}/>
    <div className="q-amount-marks">
      {marks.map((value,index) => <button key={value} type="button" disabled={disabled}
        aria-pressed={value === fen} onClick={() => setAmount(String(value / 100))}
        style={{left: (100*index/(marks.length-1))+'%'}}>¥{value/100}</button>)}
    </div>
  </div>;
}

export default function CreditTopupForm({ tide = false, config, disabled = false, onSelect }) {
  const [amount, setAmount] = useState('50');
  const helpId = useId();
  if (config?.enabled !== true) return null;
  const fen = parseTopupAmount(amount);
  const minimum = Number(config.min_amount_fen);
  const maximum = Number(config.max_amount_fen);
  const rate = Number(config.credits_per_cny);
  const valid = Number.isSafeInteger(fen) && minimum > 0 && maximum >= minimum
    && rate > 0 && fen >= minimum && fen <= maximum;
  const credits = valid ? (fen / 100 * rate).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '—';
  return (
    <form className="credit-topup-card" aria-label="充值点数" onSubmit={event => {
      event.preventDefault();
      if (valid && !disabled) onSelect({
        id: `credit_topup:${fen}`, kind: 'credit_topup', amount_fen: fen,
        price_fen: fen, name: `充值 ${credits} 点`,
      });
    }}>
      <div className="credit-topup-heading"><strong>点数充值</strong><span>支付宝支付</span></div>
      <p>充值点数可用于模型消耗和机器升配。充值不附带机器，也不改变套餐周期。</p>
      {tide ? <AmountRail minimum={minimum} maximum={maximum} presets={config.presets_fen}
        fen={fen} setAmount={setAmount} disabled={disabled} helpId={helpId}/> : <div className="credit-topup-presets" role="group" aria-label="快捷充值金额">
        {(config.presets_fen || []).filter(value => value >= minimum && value <= maximum).map(value => (
          <button key={value} type="button" className={fen === value ? 'active' : ''}
            aria-pressed={fen === value} disabled={disabled} onClick={() => setAmount(String(value / 100))}>¥{value / 100}</button>
        ))}
      </div>}
      <label className="credit-topup-amount">自定义金额（元）
        <input inputMode="decimal" autoComplete="off" value={amount} disabled={disabled}
          onChange={event => setAmount(event.target.value)} aria-invalid={!valid} aria-describedby={helpId} />
      </label>
      <div id={helpId} className="credit-topup-note">
        ¥{minimum / 100}～{maximum / 100}，最多两位小数 · ¥1＝{rate} 点
      </div>
      {!valid && <p role="status" className="credit-topup-error">请输入 ¥{minimum / 100}～{maximum / 100} 之间的金额，最多两位小数。</p>}
      <div className="credit-topup-footer"><div className="credit-topup-total"><span>到账点数</span><strong aria-live="polite">{credits} 点</strong></div>
        <button type="submit" disabled={disabled || !valid}>支付宝充值</button>
      </div>
      <small>充值进入付费余额，如有欠款会先抵扣欠款。已有月额度仍按原周期刷新。</small>
    </form>
  );
}

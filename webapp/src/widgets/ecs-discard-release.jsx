import React, { useEffect, useRef, useState } from 'react';
import { getAuthRevision, getToken, isCurrentAuthSession, isTokenExpired } from '../auth-session';

const expired = '确认已过期，请重新核对最新状态。';
const login = '登录状态已失效，请使用订单本人账号重新登录。';
const failures = {
  401: login,
  403: '当前账号无权操作，请由订单本人核对。',
  404: '找不到该订单或主机，请核对账号和订单。',
  409: '状态已变化、确认已过期或作业仍在运行，请查询最新状态后重新核对。',
};

// Keep the challenge local to this card and session. No chat event, storage or automatic retry.
export default function DiscardRelease({ order, index }) {
  const [state, setState] = useState({});
  const { review, busy, message, done } = state;
  const [checked, setChecked] = useState(false);
  const request = useRef(null);
  const button = useRef(null);
  const risk = React.useId();
  const number = index + 1;

  useEffect(() => {
    const reset = () => {
      request.current?.abort();
      request.current = null;
      setState({ message: '登录身份已变化，请重新核对订单状态。' });
    };
    window.addEventListener('cc:auth-changed', reset);
    return () => {
      window.removeEventListener('cc:auth-changed', reset);
      request.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!review) return;
    button.current?.focus();
    const timer = setTimeout(() => setState({ message: expired }), review.until - Date.now());
    return () => clearTimeout(timer);
  }, [review]);

  async function submit() {
    if (request.current || done || busy || (review && !checked)) return;
    const token = getToken();
    const revision = getAuthRevision();
    if (!token || isTokenExpired(token) || (review && review.revision !== revision)) return setState({ message: login });
    if (review && Date.now() >= review.until) return setState({ message: expired });
    const controller = new AbortController();
    request.current = controller;
    const failed = review ? '无法核实退机申请结果，请先查询最新状态，避免重复申请。' : '无法核实最新状态，请稍后重新核对。';
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      request.current = null;
      setState({ message: failed });
    }, 15000);
    setState({ busy: true, message: review ? '正在提交退机申请…' : '正在核对最新状态…' });
    setChecked(false);
    try {
      const response = await fetch('/api/ecs-rentals/discard-release', {
        method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
        referrerPolicy: 'no-referrer', signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ quote_id: order, machine_index: index, ...(review
          ? { action: 'confirm', confirmation: review.confirmation, discard_unarchived: true }
          : { action: 'preview' }) }),
      });
      const data = response.status === 200 ? await response.json() : null;
      if (controller.signal.aborted || !isCurrentAuthSession(token, revision)) return;
      if (isTokenExpired(token)) return setState({ message: login });
      if (response.status !== 200) return setState({ message: failures[response.status] || failed });
      if (data?.quote_id !== order || data.machine_index !== index) return setState({ message: failed });
      if (review) {
        return setState(data.release_requested === true
          ? { done: true, message: `已申请 ${number} 号机退机，请查询回收和结算状态。` }
          : { message: failed });
      }
      const { pending_jobs: jobs, expires_at: expires, confirmation } = data;
      const until = typeof expires === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(expires)
        ? Date.parse(expires) : NaN;
      if (!Number.isFinite(until) || !Number.isSafeInteger(jobs) || jobs < 1
        || typeof confirmation !== 'string' || !confirmation.trim()) return setState({ message: failed });
      if (until <= Date.now()) return setState({ message: expired });
      setState({ review: { revision, confirmation, jobs, until: Math.min(until, Date.now() + 60000) } });
    } catch {
      if (!controller.signal.aborted) setState({ message: failed });
    } finally {
      clearTimeout(timer);
      if (request.current === controller) request.current = null;
    }
  }

  return <div className="cc-ecs-discard" role="group" aria-label={`${number} 号机退机申请`} onClick={event => event.stopPropagation()}>
    <div role="status" aria-atomic="true">{message}
      {review && <>
        <strong>订单 {order} · {number} 号机</strong>
        <div id={risk}>该机有 {review.jobs} 个作业存在未归档结果。主机仍在计费。退机后无法补收，这些结果将永久丢失。仅申请退还本机，其他主机不受影响。</div>
        <div>请在本地时间 {new Date(review.until).toLocaleTimeString('zh-CN')} 前确认。</div>
      </>}
    </div>
    {!done && !review && <button ref={button} type="button" disabled={busy} onClick={submit}>
      核对 {number} 号机状态，考虑放弃未归档结果并退机
    </button>}
    {review && <>
      <label><input ref={button} type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} aria-describedby={risk} />
        我是订单本人，确认放弃该机全部未归档结果并承担丢失风险</label>
      <div className="cc-ecs-actions">
        <button type="button" onClick={() => { setState({}); requestAnimationFrame(() => button.current?.focus()); }}>取消</button>
        <button type="button" disabled={!checked} onClick={submit}>确认放弃并申请 {number} 号机退机</button>
      </div>
    </>}
  </div>;
}

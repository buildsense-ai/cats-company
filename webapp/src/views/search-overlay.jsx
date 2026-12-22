import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import SlidingSegments from '../widgets/sliding-segments';
import { FileText, LoaderCircle, MessageSquareText } from 'lucide-react';
import { Search, X } from '../widgets/desktop-icons';
import { api } from '../api';

const SEARCH_DEBOUNCE_MS = 300;
const CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'message', label: '消息' },
  { id: 'artifact', label: '文件与产物' },
];

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled])',
  '[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function normalizeSearchResult(item, index = 0) {
  const messageId = Number(item?.message_id) || 0;
  const topicId = String(item?.topic_id || '');
  const attachmentName = String(item?.artifact_name || '');
  const category = item?.content_type === 'artifact' ? 'artifact' : 'message';
  return {
    key: `${topicId}:${messageId}:${index}`,
    raw: item,
    topicId,
    messageId,
    category,
    source: String(item?.topic_name || topicId || '未知会话'),
    time: item?.created_at || '',
    snippet: String(item?.snippet || item?.content || ''),
    attachmentName,
    isGroup: topicId.startsWith('grp_'),
    groupId: topicId.startsWith('grp_') ? Number(topicId.slice(4)) || undefined : undefined,
    avatarUrl: '',
  };
}

export function splitSearchHighlight(text, query) {
  const source = String(text || '');
  const needle = String(query || '').trim();
  if (!source || !needle) return [{ text: source, match: false }];
  const sourceLower = source.toLocaleLowerCase();
  const needleLower = needle.toLocaleLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < source.length) {
    const matchIndex = sourceLower.indexOf(needleLower, cursor);
    if (matchIndex < 0) {
      parts.push({ text: source.slice(cursor), match: false });
      break;
    }
    if (matchIndex > cursor) {
      parts.push({ text: source.slice(cursor, matchIndex), match: false });
    }
    const matchEnd = matchIndex + needle.length;
    parts.push({ text: source.slice(matchIndex, matchEnd), match: true });
    cursor = matchEnd;
  }
  return parts.length ? parts : [{ text: source, match: false }];
}

export function compactSearchSnippet(text, query, maxRunes = 64) {
  const source = String(text || '').trim();
  const needle = String(query || '').trim();
  const sourceRunes = Array.from(source);
  if (!source || sourceRunes.length <= maxRunes) return source;

  const matchOffset = needle
    ? source.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase())
    : -1;
  if (matchOffset < 0) {
    return `${sourceRunes.slice(0, maxRunes).join('')}…`;
  }

  const matchStart = Array.from(source.slice(0, matchOffset)).length;
  const matchLength = Math.max(1, Array.from(source.slice(matchOffset, matchOffset + needle.length)).length);
  const contextBefore = Math.max(8, Math.floor((maxRunes - matchLength) * 0.34));
  let start = Math.max(0, matchStart - contextBefore);
  let end = Math.min(sourceRunes.length, start + maxRunes);
  if (end - start < maxRunes) {
    start = Math.max(0, end - maxRunes);
  }

  const excerpt = sourceRunes.slice(start, end).join('');
  return `${start > 0 ? '…' : ''}${excerpt}${end < sourceRunes.length ? '…' : ''}`;
}

function HighlightedSearchText({ text, query }) {
  return splitSearchHighlight(text, query).map((part, index) => (
    part.match
      ? <mark key={`${index}-${part.text}`}>{part.text}</mark>
      : <React.Fragment key={`${index}-${part.text}`}>{part.text}</React.Fragment>
  ));
}

function resultArray(response) {
  return Array.isArray(response?.results) ? response.results : [];
}

const SEARCH_TIME_FORMATTER = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
  ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  : null;

function formatSearchTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return SEARCH_TIME_FORMATTER
    ? SEARCH_TIME_FORMATTER.format(date)
    : date.toLocaleString();
}

const SearchResultRow = memo(function SearchResultRow({
  result,
  index,
  keyword,
  active,
  onRegisterRef,
  onFocusIndex,
  onSelectResult,
}) {
  const formattedTime = formatSearchTime(result.time);
  const snippetText = compactSearchSnippet(result.snippet || '查看命中消息', keyword);
  return (
    <button
      ref={(node) => onRegisterRef(index, node)}
      type="button"
      className={`cc-global-search-result${active ? ' is-active' : ''}`}
      disabled={!result.topicId || !result.messageId}
      aria-current={active ? 'true' : undefined}
      onFocus={() => onFocusIndex(index)}
      onClick={() => onSelectResult(result)}
    >
      <span className="cc-global-search-result-icon" aria-hidden="true">{result.category === 'artifact' ? <FileText size={18} /> : <MessageSquareText size={18} />}</span>
      <span className="cc-global-search-result-body">
        <span className="cc-global-search-result-meta"><strong>{result.source}</strong><time>{formattedTime}</time></span>
        <span className="cc-global-search-result-snippet">
          <HighlightedSearchText text={snippetText} query={keyword} />
        </span>
        {result.attachmentName && <span className="cc-global-search-result-file"><FileText size={13} aria-hidden="true" /><HighlightedSearchText text={result.attachmentName} query={keyword} /></span>}
      </span>
    </button>
  );
});

export default function SearchOverlay({ open, onClose, onSelectResult, shortcuts }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [results, setResults] = useState([]);
  const [activeResultIndex, setActiveResultIndex] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (open && !wasOpen.current && error) setAttempt(n => n + 1);
    wasOpen.current = open;
  }, [open, error]);
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const openerRef = useRef(null);
  const savedScrollRef = useRef(0);
  const requestRef = useRef(0);
  const resultRefs = useRef([]);
  const activeResultIndexRef = useRef(-1);

  const updateActiveResult = useCallback((index, shouldFocus = false) => {
    activeResultIndexRef.current = index;
    setActiveResultIndex(index);
    if (shouldFocus && index >= 0) {
      resultRefs.current[index]?.focus();
    }
  }, []);

  const registerResultRef = useCallback((index, node) => {
    resultRefs.current[index] = node;
  }, []);

  const handleFocusResult = useCallback((index) => {
    updateActiveResult(index);
  }, [updateActiveResult]);

  useEffect(() => {
    if (!open) return undefined;
    document.documentElement.classList.add('cc-global-search-open');
    openerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusFrame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      if (listRef.current) listRef.current.scrollTop = savedScrollRef.current;
    });
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.documentElement.classList.remove('cc-global-search-open');
      const opener = openerRef.current;
      window.requestAnimationFrame(() => {
        if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true });
      });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === 'Tab') {
        const focusable = [...(dialogRef.current?.querySelectorAll(FOCUSABLE_SELECTOR) || [])];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const quick = [...listRef.current.querySelectorAll('.cc-quick-result')];
        if (quick.length) {
          event.preventDefault();
          const current = quick.indexOf(document.activeElement);
          const index = current < 0 && direction < 0 ? 0 : current;
          quick[(index + direction + quick.length) % quick.length].focus();
          return;
        }
        let nextIndex = activeResultIndexRef.current < 0 && direction < 0
          ? 0
          : activeResultIndexRef.current;
        for (let checked = 0; checked < results.length; checked += 1) {
          nextIndex = (nextIndex + direction + results.length) % results.length;
          if (!resultRefs.current[nextIndex]?.disabled) {
            event.preventDefault();
            updateActiveResult(nextIndex, true);
            return;
          }
        }
      }
      if (event.key === 'Enter' && activeResultIndexRef.current >= 0) {
        const result = results[activeResultIndexRef.current];
        const resultButton = resultRefs.current[activeResultIndexRef.current];
        if (result && resultButton && !resultButton.disabled && document.activeElement === resultButton) {
          event.preventDefault();
          onSelectResult(result);
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, onSelectResult, open, results, updateActiveResult]);

  useLayoutEffect(() => {
    const keyword = query.trim();
    setResults([]);
    updateActiveResult(-1);
    resultRefs.current = [];
    if (keyword.length < 2) {
      requestRef.current += 1;
      setResults([]);
      setLoading(false);
      setError('');
      return undefined;
    }
    const requestId = ++requestRef.current;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timer = window.setTimeout(async () => {
      try {
        const response = await api.getMessageSearch(keyword, category, { signal: controller.signal });
        if (requestRef.current !== requestId) return;
        setResults(resultArray(response).map(normalizeSearchResult));
      } catch (searchError) {
        if (requestRef.current !== requestId || searchError?.code === 'REQUEST_ABORTED') return;
        setResults([]);
        setError(searchError?.message || '搜索失败，请稍后重试');
      } finally {
        if (requestRef.current === requestId) setLoading(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [category, query, attempt, updateActiveResult]);

  if (!open) return null;
  const keyword = query.trim();
  const liveMessage = keyword.length < 2
    ? '输入至少 2 个字开始搜索'
    : loading
      ? '正在搜索'
      : error || (results.length ? `找到 ${results.length} 条结果` : '没有找到相关结果');
  return (
    <div className="cc-global-search-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section ref={dialogRef} className="cc-global-search" role="dialog" aria-modal="true" aria-label="全局搜索">
        <header className="cc-global-search-header">
          <div className="cc-global-search-field">
            <Search className="cc-global-search-leading-icon" size={19} aria-hidden="true" />
            <input
              ref={inputRef}
              data-cc-focus-group="true"
              name="global-search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onFocus={() => updateActiveResult(-1)}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter' || !error || event.nativeEvent.isComposing || event.repeat) return;
                event.preventDefault();
                setAttempt(n => n + 1);
              }}
              placeholder="搜索消息、文件与产物…"
              aria-label="搜索消息、文件与产物"
            />
          </div>
          <button type="button" className="cc-global-search-close" onClick={onClose} aria-label="关闭搜索">
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <SlidingSegments value={category} className="cc-global-search-tabs" role="group" aria-label="搜索范围">
          {CATEGORIES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={category === item.id}
              className={category === item.id ? 'active' : ''}
              onClick={() => setCategory(item.id)}
            >
              {item.label}
            </button>
          ))}
        </SlidingSegments>
        <span className="oc-visually-hidden" role="status" aria-live="polite">{liveMessage}</span>
        <div
          ref={listRef}
          className="cc-global-search-results"
          aria-label="搜索结果"
          aria-busy={loading}
          onScroll={(event) => { savedScrollRef.current = event.currentTarget.scrollTop; }}
        >
          {!keyword && category === 'all' && shortcuts?.length ? (
            <div className="cc-quick-start">
              {shortcuts.map(({ group, label, icon: Icon, run }, i) => (
                <React.Fragment key={group + ':' + i}>
                  {shortcuts[i - 1]?.group !== group && <strong>{group}</strong>}
                  <button type="button" className="cc-quick-result" data-action={group === '快捷操作' || undefined} onClick={() => {
                    onClose();
                    run();
                  }}>
                    <Icon size={16} aria-hidden="true" /><span>{label}</span>
                  </button>
                </React.Fragment>
              ))}
            </div>
          ) : keyword.length < 2 && (
            <div className="cc-global-search-state is-idle">
              <span>输入至少 2 个字开始搜索</span>
            </div>
          )}
          {keyword.length >= 2 && loading && (
            <div className="cc-global-search-state">
              <LoaderCircle className="cc-spin" size={18} aria-hidden="true" />
              <span>正在搜索…</span>
            </div>
          )}
          {keyword.length >= 2 && !loading && error && (
            <div className="cc-global-search-state error">
              <span>{error}</span>
              <button type="button" className="oc-btn oc-btn-default" onClick={() => {
                inputRef.current?.focus();
                setAttempt(n => n + 1);
              }}>重试</button>
            </div>
          )}
          {keyword.length >= 2 && !loading && !error && results.length === 0 && (
            <div className="cc-global-search-state">
              <strong>没有找到相关结果</strong>
              <span>试试更短的关键词，或切换搜索范围</span>
            </div>
          )}
          {!loading && results.map((result, index) => (
            <SearchResultRow
              key={result.key}
              result={result}
              index={index}
              keyword={keyword}
              active={activeResultIndex === index}
              onRegisterRef={registerResultRef}
              onFocusIndex={handleFocusResult}
              onSelectResult={onSelectResult}
            />
          ))}
        </div>
      </section>
    </div>
  );
}

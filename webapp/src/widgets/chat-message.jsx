import { TideCat, TideWait } from './tide-cat';
import { shortChatParagraphs } from '../utils/tide-conversation';
import { TideFold } from './tide-fold';
import { MessageTime } from './message-time';
import React, { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openWithoutSavedAccounts } from '../utils/account-sessions';
import { fullReplyExcerpt, selectedReplyExcerpt } from './reply-excerpt';
import { ArrowLeft, Bookmark, ChevronLeft, ChevronRight, Terminal, Brain, BookOpen, FilePen, FolderSearch, Globe, KeyRound, Send, Sparkles, GitFork, MessageSquareText, FileCode2, Maximize2, Minimize2, Pencil, Eye, RotateCcw, Check, CheckCircle2, CircleDot, Circle, Play, Volume2, ImageDown, Image as ImageIcon, Share2 } from 'lucide-react';
import { Copy, CornerUpLeft, Download, ExternalLink, FileText, MoreHorizontal, Search, X } from './desktop-icons';
import t from '../i18n';
import { EXECUTION_LABELS, isConversationProcessMessage, useLiquidConversation } from '../utils/liquid-conversation';
import { FadingMarkdown, FadingText, LiquidReplySurface, useReplyReveal } from './liquid-reply-motion';
import AgentReplyDots from './agent-reply-dots';
import useFileThumbnail from './use-file-thumbnail';
import Avatar from './avatar';
import { resolveMediaURL } from '../api';
import { findArtifactV2AuthLinksInText, findArtifactV2LinksInText } from '../utils/artifact-v2';
import { responseErrorMessage } from '../auth-session';
import { fetchWithRequestError } from '../utils/request-error';
import { canDragChatAttachment, clearChatAttachmentDrag, writeChatAttachmentDrag } from '../chat-attachment-drag';
import {
  hasPlainTextTableLikeBlock,
  hasRenderableTable,
  markdownPreviewDocument,
  renderSafeMarkdown,
  shouldRenderMarkdown,
} from './markdown-utils';
import { SpreadsheetPreview, SPREADSHEET_PREVIEW_MAX_BYTES } from './spreadsheet-preview';
import MobilePdfPreview from './mobile-pdf-preview';
import OfficePreview from '../office/ui/OfficePreview';
import WordPreview from '../office/ui/WordPreview';
import HTMLFilePreview from './html-file-preview';
import FileVersionCompare from './file-version-compare';
import { fileComparison, galleryComparison } from './file-version-sources';
import FileAnnotationEditor from './file-annotation-editor';
import VideoFilePreview from './video-file-preview';
import ImageViewport from './image-viewport';
import LoadingState from './loading-state';
import FileAnnotationCard, { AnnotationHeading, AnnotationSelections } from './file-annotation-card';
import { fileAnnotationPreviewFile, normalizeFileAnnotations } from '../utils/file-annotations';
import '../styles/file-annotations.css';
import {
  HTML_PREVIEW_SANDBOX,
  REMOTE_ARTIFACT_PREVIEW_SANDBOX,
} from './controlled-artifact-preview';
import {
  ARTIFACT_FRAME_BRIDGE_CONTRACT,
  artifactFrameBridgeNonce,
  artifactFrameURLWithBridgeNonce,
  artifactRefFromPreviewFile,
  artifactURLForVersion,
  requestArtifactPageContext,
} from '../artifact-context';
import PwaDownloadLink from './pwa-download-link';
import { downloadableMediaURL } from '../utils/media-download';
export { downloadableMediaURL } from '../utils/media-download';
import { previewPageURL, sharePreviewLink } from './preview-share';
import { normalizeGatewayAnnotations } from '../gateway-annotations';
import { gatewayApplicationShareURL } from '../artifact-preview-coordinator';
import MemorySources from './memory-sources';
import { latestMemoryBranches } from './memory-branch';
import { wikiInjectionBatches } from './wiki-injection-panel';
import { ecsToolPairs, hasEcsCard } from './ecs-compute';
import EcsTaskCards from './ecs-task-card';
import './chat-activity.css';
import './chat-activity-motion.css';
import { diaryAgentUID, diaryToolView } from './diary-sources';

const WORKING_TEXT_PREFIX = 'AI文本:';
const HIDDEN_TOOL_PROGRESS_NAMES = new Set([
  'send_text',
  'send_file',
]);
const HTML_FILE_EXTENSIONS = new Set(['HTML', 'HTM', 'XHTML']);
const TEXT_FILE_EXTENSIONS = new Set(['TXT', 'JSON', 'MD', 'CSV', 'JS', 'JSX', 'TS', 'TSX', 'PY', 'GO', 'RS', 'JAVA', 'C', 'CPP', 'H', 'SQL', 'YAML', 'YML', 'SH', 'HTML', 'HTM', 'CSS', 'XML']);
const PREVIEW_FILE_EXTENSIONS = new Set(['PDF', ...TEXT_FILE_EXTENSIONS]);
const IMAGE_FILE_EXTENSIONS = new Set(['AVIF', 'BMP', 'GIF', 'HEIC', 'JPEG', 'JPG', 'PNG', 'SVG', 'WEBP']);
const SPREADSHEET_FILE_EXTENSIONS = new Set(['CSV', 'XLS', 'XLSX']);
// Office documents get a canvas preview through the office module instead of a
// download-only card. Only the XML formats qualify: the legacy binary .doc/.ppt
// cannot be parsed in the browser, so they keep falling back to download.
const OFFICE_SLIDE_EXTENSIONS = new Set(['PPTX']);
const OFFICE_DOCUMENT_EXTENSIONS = new Set(['DOCX']);
const SPREADSHEET_MIME_TYPES = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Gateway annotation metadata is never rendered from the raw payload: the
// shared contract normalizer is the single accept/drop gate, so an invalid
// or hostile metadata value collapses into "no annotations" instead of an
// unbounded card.
function gatewayAnnotationsOf(message) {
  const normalized = normalizeGatewayAnnotations(message?.metadata?.gateway_annotations);
  if (!normalized || !Array.isArray(normalized.annotations) || normalized.annotations.length === 0) return null;
  return normalized;
}

// A single comment may also be embedded in the legacy display text. Keep
// unrelated text untouched, including a message that merely starts the same.
function appAnnotationSupplement(text, body) {
  if (!body || typeof text !== 'string') return null;
  const comment = text.replace(/^批注 \d+（本批共 \d+ 条）\n/, '');
  if (comment === body) return '';
  const prefix = body + '\n\n共同要求：';
  return comment.startsWith(prefix) ? comment.slice(prefix.length) : null;
}

function appAnnotationDisplayText(text, body, selections) {
  const supplement = appAnnotationSupplement(text, body);
  if (supplement === null) return text;
  // A linked screenshot already shows the comment next to its thumbnail.
  if (selections) return supplement;
  return supplement ? body + '\n\n' + supplement : text;
}

function gatewayAnnotationTargetSummary(target) {
  if (target?.element_id) return `#${target.element_id}`;
  if (target?.selector) return String(target.selector);
  if (target?.text) return typeof target.text === 'string' ? target.text : String(target.text);
  return '';
}
const REMOTE_ARTIFACT_REFRESH_TIMEOUT_MS = 4000;
const REMOTE_ARTIFACT_REFRESH_HANDSHAKE_TIMEOUT_MS = 1200;
const FILE_PREVIEW_TIMEOUT_MS = 15_000;
const trustedArtifactPreviewPayloads = new WeakSet();

function imageGalleryItemId(message, blockIndex, payload) {
  const src = payload?.url || payload?.thumbnail || '';
  if (!src) return '';
  return `${message?.id || message?.seq_id || 'message'}:${blockIndex}:${src}`;
}

function remoteArtifactPreviewKey(file, descriptor) {
  if (!descriptor?.isRemoteArtifact || !file?.artifact_id || !descriptor.url) return '';
  return [
    Number(file.artifact_agent_uid || 0),
    String(file.artifact_id),
    Number(file.publish_version || 0),
    descriptor.url,
  ].join('|');
}

function shouldHideToolProgressName(name) {
  return HIDDEN_TOOL_PROGRESS_NAMES.has(String(name || '').trim());
}

/* Extract concise summary from tool input */
function toolInputSummary(name, input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (input.command) return input.command;
  if (input.file_path) return input.file_path;
  if (input.pattern) return input.pattern;
  if (input.content && typeof input.content === 'string') return input.content.slice(0, 120) + (input.content.length > 120 ? '...' : '');
  const vals = Object.values(input);
  const first = vals.find(v => typeof v === 'string');
  if (first) return first.slice(0, 120) + (first.length > 120 ? '...' : '');
  return JSON.stringify(input).slice(0, 120);
}

// Name what happened in product language; unknown tools keep their real name.
const TOOL_ACTIONS = {
  execute_shell: ['运行命令', Terminal],
  read_file: ['读取文件', FileText],
  write_file: ['写入文件', FilePen],
  edit_file: ['编辑文件', FilePen],
  import_file: ['导入文件', FileText],
  send_file: ['发送文件', Send],
  send_text: ['发送消息', Send],
  glob: ['查找文件', FolderSearch],
  grep: ['搜索内容', Search],
  ripgrep: ['搜索内容', Search],
  web_search: ['搜索网页', Globe],
  web_fetch: ['读取网页', Globe],
  memory_search: ['搜索记忆', Brain],
  memory_remote_search: ['搜索记忆', Brain],
  spawn_subagent: ['启动子任务', GitFork],
  skill: ['使用技能', Sparkles],
};
const DIARY_ACTIONS = { search: '搜索日记', read: '阅读日记', graph: '查看日记关联' };

function parseToolInput(input) {
  if (typeof input !== 'string') return input;
  try { return JSON.parse(input); } catch { return input; }
}

// The agent's own one-line purpose wins; otherwise the action's target.
function toolPresentation(name, input) {
  const parsed = parseToolInput(input);
  const own = ['description', 'task', 'task_description'].map(key => parsed?.[key]).find(value => typeof value === 'string' && value.trim());
  if (name === 'catslog_knowledge_recall') {
    return { label: DIARY_ACTIONS[parsed?.action] || '查阅日记', Icon: BookOpen, detail: own || (typeof parsed?.query === 'string' ? parsed.query : '') };
  }
  const [label, Icon] = TOOL_ACTIONS[name] || [name || 'Tool', Terminal];
  return { label, Icon, detail: own ? own.trim() : toolInputSummary(name, parsed) };
}

// Expanded steps show values as fields. Each level is capped and deep values
// are summarized, so a large result cannot stall the message.
const FIELD_LIMIT = 50, FIELD_DEPTH = 3;

function parseToolResult(value) {
  if (value == null || typeof value === 'object') return value;
  const text = String(value).trim();
  if (!/^[[{]/.test(text)) return undefined;
  try { const parsed = JSON.parse(text); return parsed && typeof parsed === 'object' ? parsed : undefined; } catch { return undefined; }
}

function FieldValue({ value, depth }) {
  if (value === null) return <span className="v3-wpi-field-scalar">null</span>;
  if (typeof value === 'string') return <span className="v3-wpi-field-text">{value}</span>;
  if (typeof value !== 'object') return <span className="v3-wpi-field-scalar">{String(value)}</span>;
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item]) : Object.entries(value);
  if (!entries.length) return <span className="v3-wpi-field-scalar">{Array.isArray(value) ? '[]' : '{}'}</span>;
  if (Array.isArray(value) && value.every(item => item === null || typeof item !== 'object')) {
    const inline = value.map(item => String(item)).join(', ');
    if (inline.length <= 120) return <span className="v3-wpi-field-scalar">{inline}</span>;
  }
  if (depth >= FIELD_DEPTH) return <span className="v3-wpi-field-scalar">{Array.isArray(value) ? `[${entries.length} 项]` : `{${entries.length} 个字段}`}</span>;
  if (Array.isArray(value)) return <Items items={value} depth={depth + 1} />;
  return <Fields entries={entries} depth={depth + 1} />;
}

// Array items stack as blocks; an index column would only cost width.
function Items({ items, depth }) {
  const shown = items.slice(0, FIELD_LIMIT);
  return (
    <ol className="v3-wpi-items">
      {shown.map((item, index) => (
        <li key={index}>
          {item && typeof item === 'object' && !Array.isArray(item)
            ? <Fields entries={Object.entries(item)} depth={depth} />
            : <FieldValue value={item} depth={depth} />}
        </li>
      ))}
      {items.length > shown.length && <li className="v3-wpi-field-rest">还有 {items.length - shown.length} 项</li>}
    </ol>
  );
}

function Fields({ entries, depth = 0 }) {
  const shown = entries.slice(0, FIELD_LIMIT);
  return (
    <dl className="v3-wpi-fields">
      {shown.map(([key, value]) => (
        <div className="v3-wpi-field" key={key}>
          <dt className="v3-wpi-field-key" title={key}>{key}</dt>
          <dd className="v3-wpi-field-value"><FieldValue value={value} depth={depth} /></dd>
        </div>
      ))}
      {entries.length > shown.length && <div className="v3-wpi-field-rest">还有 {entries.length - shown.length} 项</div>}
    </dl>
  );
}

function StructuredValue({ value }) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return <Fields entries={Object.entries(value)} />;
  if (Array.isArray(value)) return <Items items={value} depth={0} />;
  return <pre className="v3-wpi-plain"><code>{String(value ?? '')}</code></pre>;
}

function ToolReturn({ result, hasResult, isError }) {
  const [raw, setRaw] = useState(false);
  const structured = hasResult ? parseToolResult(result) : undefined;
  const size = hasResult ? toolResultSizeLabel(result) : '';
  return (
    <section className={`v3-wpi-return${isError ? ' is-error' : ''}`} aria-label="返回">
      <h5 className="v3-wpi-section-title">
        <span>{isError ? '返回 · 失败' : '返回'}</span>
        {size && <span className="v3-wpi-section-meta">{size}</span>}
        {structured !== undefined && (
          <button type="button" className="v3-wpi-raw-toggle" aria-pressed={raw} onClick={() => setRaw(value => !value)}>
            {raw ? '字段视图' : '原始内容'}
          </button>
        )}
      </h5>
      {!hasResult && <p className="v3-wpi-pending">等待结果…</p>}
      {hasResult && structured !== undefined && !raw && <StructuredValue value={structured} />}
      {hasResult && (structured === undefined || raw) && (
        <div className="v3-wpi-code-block result">
          <pre><code>{structured !== undefined ? serializeToolResult(structured) : serializeToolResult(result)}</code></pre>
        </div>
      )}
    </section>
  );
}

function truncateResult(text, max = 300) {
  if (!text) return '';
  if (typeof text !== 'string') text = JSON.stringify(text);
  if (text.length <= max) return text;
  return text.slice(0, max) + '...';
}

function normalizePlanStatus(status) {
  const value = String(status || '').trim().toLowerCase();
  if (value === 'completed' || value === 'complete' || value === 'done' || value.includes('已完成') || value === '完成') {
    return 'completed';
  }
  if (value === 'in_progress' || value === 'in-progress' || value === 'running' || value.includes('进行中')) {
    return 'in_progress';
  }
  return 'pending';
}

function planStepText(step) {
  if (!step) return '';
  if (typeof step === 'string') return step.trim();
  return String(step.text || step.step || step.title || step.name || '').trim();
}

function planFromUpdatePlanInput(input) {
  const rawSteps = Array.isArray(input?.steps)
    ? input.steps
    : Array.isArray(input?.plan)
      ? input.plan
      : [];
  const steps = rawSteps
    .map((step) => ({
      status: normalizePlanStatus(typeof step === 'object' ? step.status : ''),
      text: planStepText(step),
    }))
    .filter((step) => step.text);
  return steps.length > 0 ? { steps } : null;
}

function planFromUpdatePlanResult(result) {
  if (!result) return null;
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  const steps = [];
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const numbered = line.match(/^\d+[.)、]?\s*(已完成|完成|进行中|待处理|pending|in_progress|completed|done)\s*[-:：]\s*(.+)$/i);
    if (numbered) {
      steps.push({
        status: normalizePlanStatus(numbered[1]),
        text: numbered[2].trim(),
      });
      continue;
    }
    const current = line.match(/^进行中[:：]\s*(.+)$/);
    if (current && !steps.some((step) => step.status === 'in_progress')) {
      steps.push({
        status: 'in_progress',
        text: current[1].trim(),
      });
    }
  }
  return steps.length > 0 ? { steps } : null;
}

function planFromUpdatePlanTool(item) {
  if (String(item?.name || '').trim() !== 'update_plan') return null;
  return planFromUpdatePlanInput(item.input) || planFromUpdatePlanResult(item.result);
}

function collapsePlanUpdates(items) {
  const collapsed = [];
  let planIndex = -1;

  for (const originalItem of items || []) {
    const item = originalItem?.type === 'subagent_group'
      ? { ...originalItem, steps: collapsePlanUpdates(originalItem.steps || []) }
      : originalItem;
    const isPlan = item?.type === 'tool_pair' && planFromUpdatePlanTool(item);

    if (!isPlan) {
      collapsed.push(item);
      continue;
    }

    if (planIndex === -1) {
      planIndex = collapsed.length;
      collapsed.push(item);
    } else {
      collapsed[planIndex] = item;
    }
  }

  return collapsed;
}

function attachNarrativesToFollowingTools(items) {
  const grouped = [];
  let pendingNarratives = [];

  const flushNarratives = () => {
    if (pendingNarratives.length === 0) return;
    grouped.push(...pendingNarratives);
    pendingNarratives = [];
  };

  for (const item of items || []) {
    if (item?.type === 'thinking' || item?.type === 'assistant_text') {
      pendingNarratives.push(item);
      continue;
    }
    if (item?.type === 'tool_pair' && !planFromUpdatePlanTool(item)) {
      grouped.push({
        ...item,
        narratives: pendingNarratives,
      });
      pendingNarratives = [];
      continue;
    }
    flushNarratives();
    grouped.push(item);
  }

  flushNarratives();
  return grouped;
}

function latestWorkingPlan(items) {
  const item = latestWorkingPlanItem(items);
  return item ? planFromUpdatePlanTool(item) : null;
}

function latestWorkingPlanItem(items) {
  for (let index = (items?.length || 0) - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.type === 'tool_pair' && planFromUpdatePlanTool(item)) {
      return item;
    }
  }
  return null;
}

function isPlanComplete(plan) {
  return Boolean(
    plan?.steps?.length > 0
    && plan.steps.every((step) => step.status === 'completed'),
  );
}

function contentBlockCopyText(block) {
  if (!block || typeof block !== 'object') return '';
  if (block.type === 'text') return block.text || block.content || '';
  const payload = block.payload || block;
  if (block.type === 'file') {
    return `[文件] ${payload.name || payload.url || '文件'}`;
  }
  if (block.type === 'image') {
    return `[图片] ${payload.name || payload.url || '图片'}`;
  }
  if (block.type === 'audio' || block.type === 'voice') {
    return `[语音] ${payload.name || payload.url || '语音消息'}`;
  }
  return '';
}

function buildMessageCopyText(content, renderedTextContent, richBlocks, parsed) {
  const parts = [];
  if (typeof renderedTextContent === 'string' && renderedTextContent.trim()) {
    parts.push(renderedTextContent.trim());
  } else if (!parsed && renderedTextContent != null && typeof renderedTextContent !== 'string') {
    parts.push(JSON.stringify(renderedTextContent));
  }

  if (parsed && parsed.type) {
    const parsedText = contentBlockCopyText(parsed);
    if (parsedText) parts.push(parsedText);
  }

  richBlocks.forEach((block) => {
    const text = contentBlockCopyText(block);
    if (text) parts.push(text);
  });

  if (parts.length === 0) {
    if (typeof content === 'string') return content;
    if (content != null) return JSON.stringify(content);
  }
  return parts.join('\n\n');
}

function fileAnnotationEvidenceLabel(block) {
  if (block.type !== 'image') return '';
  const { name, screenshot_role: role } = block.payload || {};
  if (name === 'file-full.jpg' && (!role || role === 'full')) return '完整截图';
  if (name === 'file-crop.jpg' && (!role || role === 'crop')) return '选区截图';
  return '';
}

async function copyTextToClipboard(text) {
  if (!text) return;
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    if (!document.execCommand('copy')) throw new Error('复制失败');
  } finally {
    textarea.remove();
  }
}

async function clipboardImagePNG(src) {
  const url = /^(?:blob:|data:image\/)/i.test(src) ? src : resolveMediaURL(src);
  const response = await fetch(url);
  if (!response.ok) throw new Error('图片读取失败');
  const blob = await response.blob();
  if (blob.type === 'image/png') return blob;

  const objectURL = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectURL;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return await new Promise((resolve, reject) => canvas.toBlob(png =>
      png ? resolve(png) : reject(new Error('图片转换失败')), 'image/png'));
  } finally {
    URL.revokeObjectURL(objectURL);
  }
}

function copyMessageImage(src, caption) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前浏览器不支持复制图片');
  }
  // Start the write during the click. The image can finish loading afterwards.
  const png = clipboardImagePNG(src);
  const formats = { 'image/png': png };
  if (caption) formats['text/plain'] = new Blob([caption], { type: 'text/plain' });
  return Promise.all([png, navigator.clipboard.write([new ClipboardItem(formats)])]);
}

function groupBlocks(messages) {
  const items = [];
  const pendingTools = {};
  const hiddenToolIds = new Set();
  let hiddenToolWithoutId = false;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.type === 'memory_branch') {
      items.push({ type: 'memory_branch', payload: msg.content });
    } else if (msg.type === 'thinking') {
      items.push({ type: 'thinking', text: msg.content });
    } else if (msg.type === 'tool_use') {
      const toolId = msg.metadata?.id || msg.metadata?.tool_call_id || msg.metadata?.tool_use_id;
      if (shouldHideToolProgressName(msg.content)) {
        if (toolId) hiddenToolIds.add(toolId);
        else hiddenToolWithoutId = true;
        continue;
      }
      const pair = {
        type: 'tool_pair',
        name: msg.content,
        input: msg.metadata?.input,
        result: null,
        isError: false,
        id: toolId
      };
      if (toolId) pendingTools[toolId] = pair;
      items.push(pair);
    } else if (msg.type === 'tool_result') {
      const toolId = msg.metadata?.tool_use_id || msg.metadata?.id || msg.metadata?.tool_call_id;
      if ((toolId && hiddenToolIds.has(toolId)) || (!toolId && hiddenToolWithoutId)) {
        if (!toolId) hiddenToolWithoutId = false;
        continue;
      }
      let matched = false;
      if (toolId && pendingTools[toolId]) {
        pendingTools[toolId].result = msg.content;
        pendingTools[toolId].isError = msg.metadata?.is_error || false;
        matched = true;
      } else {
        // Fallback: match with first unfulfilled tool_pair
        for (const item of items) {
          if (item.type === 'tool_pair' && item.result === null && !(toolId && item.name === 'catslog_knowledge_recall')) {
            item.result = msg.content;
            item.isError = msg.metadata?.is_error || false;
            matched = true;
            break;
          }
        }
      }
      if (!matched) {
        items.push({ type: 'tool_result_orphan', content: msg.content, isError: msg.metadata?.is_error || false });
      }
    }
  }
  return attachNarrativesToFollowingTools(collapsePlanUpdates(items));
}

function groupContentBlocks(blocks) {
  const items = [];
  const pendingTools = Object.create(null);
  const ecsPairs = ecsToolPairs(blocks);
  const hiddenToolIds = new Set();
  let hiddenToolWithoutId = false;

  const subAgentGroups = {};

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (ecsPairs.has(block)) {
      const pair = ecsPairs.get(block);
      if (pair) items.push(pair);
      continue;
    }
    if (block.type === 'memory_branch' || block.type === 'wiki_injection') {
      items.push({ type: block.type, payload: block.payload });
      continue;
    }
    if (block.type === 'thinking') {
      const text = block.thinking || block.text || block.content || '';
      const subAgentEvent = subAgentEventFromBlock(block, text);
      if (subAgentEvent) {
        const group = upsertSubAgentGroup(items, subAgentGroups, subAgentEvent);
        group.steps.push({ type: 'thinking', text: subAgentEvent.text });
      } else {
        items.push({ type: 'thinking', text });
      }
      continue;
    }
    if (block.type === 'assistant_text') {
      items.push({ type: 'assistant_text', text: block.text || block.content || '', streaming: block._streaming, arrival: block._replyArrival });
      continue;
    }
    if (block.type === 'text' && block.presentation_role === 'process') {
      items.push({ type: 'assistant_text', text: block.text || block.content || '', streaming: block._streaming, arrival: block._replyArrival });
      continue;
    }
    if (block.type === 'tool_use') {
      const toolId = block.id || block.tool_use_id;
      const subAgentInfo = subAgentInfoFromToolUse(block, toolId);
      if (subAgentInfo) {
        const group = upsertSubAgentGroup(items, subAgentGroups, subAgentInfo);
        group.steps.push({
          type: 'thinking',
          text: subAgentInfo.task ? `已派出：${subAgentInfo.task}` : '已派出，正在后台执行',
        });
        if (toolId) pendingTools[toolId] = group;
        continue;
      }
      if (shouldHideToolProgressName(block.name)) {
        if (toolId) hiddenToolIds.add(toolId);
        else hiddenToolWithoutId = true;
        continue;
      }

      const pair = {
        type: 'tool_pair',
        name: block.name || 'Tool',
        input: block.input,
        result: null,
        isError: false,
        id: toolId,
      };
      if (toolId) pendingTools[toolId] = pair;
      items.push(pair);
      continue;
    }
    if (block.type === 'tool_result') {
      const toolId = block.tool_use_id || block.id;
      const resultText = block.content || block.text || '';
      if ((toolId && hiddenToolIds.has(toolId)) || (!toolId && hiddenToolWithoutId)) {
        if (!toolId) hiddenToolWithoutId = false;
        continue;
      }
      let matched = false;
      if (toolId && pendingTools[toolId]) {
        if (pendingTools[toolId].type === 'subagent_group') {
          const group = pendingTools[toolId];
          const subAgentEvent = subAgentEventFromBlock(block, resultText) || {};
          upsertSubAgentGroup(items, subAgentGroups, {
            id: group.id,
            name: group.name,
            toolId,
            status: subAgentEvent.status || (block.is_error ? 'failed' : 'completed'),
          });
          group.result = resultText;
          group.isError = !!block.is_error;
          group.steps.push({ type: 'tool_result_orphan', content: resultText, isError: !!block.is_error });
        } else {
          pendingTools[toolId].result = resultText;
          pendingTools[toolId].isError = !!block.is_error;
        }
        matched = true;
      } else if (isSubAgentToolId(toolId)) {
        const subAgentEvent = subAgentEventFromBlock(block, resultText) || {};
        const group = upsertSubAgentGroup(items, subAgentGroups, {
          ...subAgentEvent,
          id: subAgentEvent.id || subAgentIdFromToolId(toolId),
          toolId,
          status: subAgentEvent.status || (block.is_error ? 'failed' : 'completed'),
        });
        group.result = resultText;
        group.isError = !!block.is_error;
        group.steps.push({ type: 'tool_result_orphan', content: resultText, isError: !!block.is_error });
        matched = true;
      } else {
        for (const item of items) {
          if (item.type === 'tool_pair' && !item.ecs && item.result === null && !(toolId && item.name === 'catslog_knowledge_recall')) {
            item.result = resultText;
            item.isError = !!block.is_error;
            matched = true;
            break;
          }
        }
      }
      if (!matched) {
        items.push({ type: 'tool_result_orphan', content: resultText, isError: !!block.is_error });
      }
    }
  }

  return attachNarrativesToFollowingTools(collapsePlanUpdates(items));
}

function upsertSubAgentGroup(items, groups, info) {
  const keys = [
    info.id ? `id:${info.id}` : '',
    info.toolId ? `tool:${info.toolId}` : '',
    info.name ? `name:${info.name}` : '',
  ].filter(Boolean);
  let group = keys.map((key) => groups[key]).find(Boolean);

  if (!group) {
    group = {
      type: 'subagent_group',
      id: info.id || subAgentIdFromToolId(info.toolId) || info.name || `subagent-${items.length + 1}`,
      name: info.name || '子agent',
      task: '',
      agentType: '',
      status: 'running',
      steps: [],
      result: null,
      isError: false,
    };
    items.push(group);
  }

  if (info.name) group.name = info.name;
  if (info.task) group.task = info.task;
  if (info.agentType) group.agentType = info.agentType;
  if (info.status) group.status = info.status;

  const nextKeys = [
    group.id ? `id:${group.id}` : '',
    info.id ? `id:${info.id}` : '',
    info.toolId ? `tool:${info.toolId}` : '',
    group.name ? `name:${group.name}` : '',
    info.name ? `name:${info.name}` : '',
  ].filter(Boolean);
  for (const key of nextKeys) {
    groups[key] = group;
  }

  return group;
}

function subAgentInfoFromToolUse(block, toolId) {
  const input = block.input || {};
  if (input.kind !== 'subagent' && !isSubAgentToolId(toolId)) return null;
  return {
    id: input.subagent_id || subAgentIdFromToolId(toolId),
    toolId,
    name: input.subagent_name || input.display_name || block.name,
    task: input.task,
    agentType: input.agent_type,
    status: input.status || 'running',
  };
}

function subAgentEventFromBlock(block, text) {
  const metadata = block.metadata || block.payload || {};
  const hasMetadata = metadata.kind === 'subagent_event' || metadata.subagent_id || metadata.subagent_event_type;
  if (hasMetadata) {
    const name = metadata.subagent_name || metadata.display_name || parseSubAgentPrefix(text)?.name;
    return {
      id: metadata.subagent_id,
      toolId: metadata.subagent_id ? `subagent:${metadata.subagent_id}` : undefined,
      name,
      task: metadata.subagent_task || metadata.task,
      agentType: metadata.agent_type || metadata.skill_name,
      status: metadata.subagent_status || metadata.status,
      eventType: metadata.subagent_event_type,
      text: stripSubAgentPrefix(text, name),
    };
  }

  const prefixed = parseSubAgentPrefix(text);
  if (!prefixed) return null;
  return {
    name: prefixed.name,
    text: prefixed.text,
  };
}

function parseSubAgentPrefix(text) {
  const match = String(text || '').trim().match(/^\[(子agent\d+|sub-[^\]\s]+)\]\s*(.*)$/);
  if (!match) return null;
  return {
    name: match[1],
    text: match[2] || '',
  };
}

function stripSubAgentPrefix(text, name) {
  const value = String(text || '').trim();
  if (name && value.startsWith(`[${name}]`)) {
    return value.slice(name.length + 2).trim();
  }
  const parsed = parseSubAgentPrefix(value);
  return parsed ? parsed.text : value;
}

function isSubAgentToolId(toolId) {
  return typeof toolId === 'string' && toolId.startsWith('subagent:');
}

function subAgentIdFromToolId(toolId) {
  return isSubAgentToolId(toolId) ? toolId.slice('subagent:'.length) : '';
}

function workingTextContent(text) {
  const value = messageContentText(text).trim();
  return value.startsWith(WORKING_TEXT_PREFIX)
    ? value.slice(WORKING_TEXT_PREFIX.length).trim()
    : value;
}

function messageContentText(content, fallback = '') {
  if (typeof content === 'string') return content;
  if (content == null) return fallback;
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  try {
    return JSON.stringify(content);
  } catch (e) {
    return fallback;
  }
}

const ARTIFACT_DELIVERY_ANNOUNCEMENTS = new Set([
  '已发出',
  '已发出。',
  '已发送',
  '已发送。',
  '已生成',
  '已生成。',
  '已交付',
  '已交付。',
]);

function removeRedundantArtifactAnnouncement(text, artifactBlocks) {
  const artifactNames = (artifactBlocks || [])
    .map((block) => String(block?.payload?.name || '').trim())
    .filter(Boolean);
  if (artifactNames.length === 0 || typeof text !== 'string') return text;

  return text
    .split('\n')
    .filter((line) => {
      const trimmedLine = line.trim();
      if (!trimmedLine) return true;
      return !artifactNames.some((name) => {
        if (!trimmedLine.startsWith(name)) return false;
        const announcement = trimmedLine.slice(name.length).trim();
        return ARTIFACT_DELIVERY_ANNOUNCEMENTS.has(announcement);
      });
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function contentBlocksFromMessage(msg) {
  const storedBlocks = Array.isArray(msg?.content_blocks) ? msg.content_blocks : [];
  if (storedBlocks.length > 0) {
    return storedBlocks.map((block) => ({
      ...block,
      metadata: block.metadata || msg?.metadata || null,
      _streaming: block._streaming ?? msg?._streaming,
      _replyArrival: block._replyArrival || msg?._replyArrival,
    }));
  }

  if (msg?.type === 'memory_branch' || msg?.type === 'wiki_injection') return [{ type: msg.type, payload: msg.content }];
  if (msg?.type === 'thinking') {
    return [{ type: 'thinking', thinking: messageContentText(msg.content), metadata: msg.metadata || null }];
  }
  if (msg?.type === 'tool_use') {
    return [{
      type: 'tool_use',
      id: msg.metadata?.id || msg.metadata?.tool_call_id || msg.metadata?.tool_use_id,
      name: messageContentText(msg.content, 'Tool'),
      input: msg.metadata?.input,
      metadata: msg.metadata || null,
    }];
  }
  if (msg?.type === 'tool_result') {
    return [{
      type: 'tool_result',
      tool_use_id: msg.metadata?.tool_use_id || msg.metadata?.id || msg.metadata?.tool_call_id,
      content: messageContentText(msg.content),
      is_error: !!msg.metadata?.is_error,
      metadata: msg.metadata || null,
    }];
  }
  if (
    msg?.type === 'text'
    && typeof msg.content === 'string'
    && (
      msg.content.trim().startsWith(WORKING_TEXT_PREFIX)
      || msg._display_text_role === 'process'
      || msg.metadata?.presentation_role === 'process'
    )
  ) {
    return [{
      type: 'assistant_text',
      text: workingTextContent(msg.content),
      _streaming: msg._streaming,
      _replyArrival: msg._replyArrival,
    }];
  }

  return [];
}

function groupWorkingMessages(messages) {
  const blocks = [];
  const injections = [];
  for (const msg of messages || []) {
    const messageBlocks = contentBlocksFromMessage(msg);
    if (messageBlocks[0]?.type === 'wiki_injection' && Number.isFinite(Date.parse(messageBlocks[0].payload?.timestamp))) {
      injections.push(...messageBlocks);
    } else {
      const timestamp = Date.parse(msg.created_at);
      for (const block of messageBlocks) blocks.push({ block, timestamp });
    }
  }
  const ordered = blocks;
  for (const block of injections.sort((a, b) => Date.parse(a.payload?.timestamp) - Date.parse(b.payload?.timestamp))) {
    const timestamp = Date.parse(block.payload?.timestamp);
    const next = ordered.findIndex(item => item.timestamp > timestamp);
    if (next < 0) ordered.push({ block, timestamp });
    else ordered.splice(next, 0, { block, timestamp });
  }
  return groupContentBlocks(ordered.map(item => item.block));
}

export function workingWikiInjections(messages) {
  return wikiInjectionBatches((messages || []).flatMap(contentBlocksFromMessage));
}

// Keep the timeline visibility decision aligned with the source renderer,
// including saved content blocks and tool-result pairing/validation.
export function hasWorkingSources(messages) {
  const blocks = groupWorkingMessages(messages);
  return latestMemoryBranches(blocks).length > 0
    || blocks.some(hasEcsCard)
    || blocks.some((item) => item.type === 'wiki_injection')
    || blocks.some((item) => item.type === 'tool_pair' && diaryToolView(item));
}

function subAgentStatusText(status, isError) {
  if (isError) return '失败';
  switch (status) {
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'stopped':
      return '已停止';
    case 'waiting_for_input':
      return '等待输入';
    default:
      return '运行中';
  }
}

function serializeToolResult(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    return String(value ?? '');
  }
}

function toolResultSizeLabel(value) {
  if (typeof value !== 'string') return '结构化结果';
  if (!value) return '';
  if (value.length < 1000) return `${value.length} 字符`;
  return `${(value.length / 1000).toFixed(value.length >= 10000 ? 0 : 1)}k 字符`;
}

function WorkingToolStep({ item, orphan = false, showNarratives = true, current = false }) {
  const [open, setOpen] = useState(false);
  const result = orphan ? item.content : item.result;
  const hasResult = result != null && (typeof result !== 'string' || result.length > 0);
  const name = orphan ? '工具结果' : (item.name || 'Tool');
  const input = orphan ? undefined : parseToolInput(item.input);
  const hasInput = input != null && (typeof input !== 'object' || Object.keys(input).length > 0) && input !== '';
  const { label, Icon, detail } = orphan ? { label: name, Icon: Terminal, detail: '' } : toolPresentation(item.name, item.input);
  const detailsID = `tool-result-${useId().replace(/:/g, '')}`;
  const narratives = showNarratives ? item.narratives || [] : [];
  const expandable = hasResult || hasInput;
  const heading = (
    <>
      <Icon size={14} className="v3-wpi-icon" aria-hidden="true" />
      <span className={`v3-wpi-tool-name${detail ? '' : ' is-primary'}`} title={orphan ? undefined : name}>{label}</span>
      {detail && <span className="v3-wpi-tool-desc">{detail}</span>}
      {item.isError && <span className="v3-wpi-tool-status is-error">失败</span>}
    </>
  );

  return (
    <div className="v3-wpi-tool-step" data-tool-state={item.isError ? 'error' : current ? 'active' : result != null ? 'returned' : undefined} aria-current={current ? 'step' : undefined}>
      {narratives.map((narrative, index) => (
        <WorkingNarrative key={`${narrative.type}-${index}`} item={narrative} />
      ))}
      <div className="v3-wpi-tool">
        {expandable ? (
          <button
            type="button"
            className="v3-wpi-tool-header is-toggle"
            aria-expanded={open}
            aria-controls={open ? detailsID : undefined}
            onClick={() => setOpen((current) => !current)}
          >
            <ChevronRight size={14} className="cc-disclosure-chevron" aria-hidden="true" />
            {heading}
          </button>
        ) : <div className="v3-wpi-tool-header">{heading}</div>}
        {open && expandable && (
          <div id={detailsID} className="v3-wpi-tool-result v3-wpi-tool-details">
            {!orphan && (
              <section className="v3-wpi-call" aria-label="调用">
                <h5 className="v3-wpi-section-title"><span>调用</span><code className="v3-wpi-raw-tool">{name}</code></h5>
                {hasInput && (typeof input === 'object' ? <StructuredValue value={input} /> : <pre className="v3-wpi-plain"><code>{String(input)}</code></pre>)}
              </section>
            )}
            <ToolReturn result={result} hasResult={hasResult} isError={item.isError} />
          </div>
        )}
      </div>
    </div>
  );
}

function WorkingNarrative({ item }) {
  const NarrativeIcon = item.type === 'thinking' ? Brain : MessageSquareText;
  return (
    <div className={`v3-wpi-thinking v3-wpi-narrative is-${item.type}`}>
      <NarrativeIcon size={14} className="v3-wpi-icon" aria-hidden="true" />
      <span className="v3-wpi-text">{item.text}</span>
    </div>
  );
}

function NestedWorkingStep({ item }) {
  if (item.type === 'thinking' || item.type === 'assistant_text') {
    return <WorkingNarrative item={item} />;
  }

  if (item.type === 'tool_pair') {
    const plan = planFromUpdatePlanTool(item);
    return plan ? <WorkingPlanCard item={item} /> : <WorkingToolStep item={item} />;
  }

  if (item.type === 'tool_result_orphan') {
    return <WorkingToolStep item={item} orphan />;
  }

  return null;
}

function SubAgentWorkingGroup({ item, current = false }) {
  const [open, setOpen] = useState(false);
  const stepsID = `subagent-steps-${useId().replace(/:/g, '')}`;
  const steps = item.steps || [];
  const status = subAgentStatusText(item.status, item.isError);

  return (
    <div className="v3-wpi-subagent" aria-current={current ? 'step' : undefined}>
      <button
        className="v3-wpi-subagent-toggle"
        type="button"
        aria-expanded={open}
        aria-controls={stepsID}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight size={13} className="cc-disclosure-chevron" aria-hidden="true" />
        <span className="v3-wpi-subagent-name">{item.name}</span>
        {item.agentType && <span className="v3-wpi-subagent-type">{item.agentType}</span>}
        <span className={`v3-wpi-subagent-status ${item.status || 'running'}`}>{status}</span>
        {!open && steps.length > 0 && <span className="v3-wpi-subagent-count">{steps.length} 步</span>}
      </button>
      {item.task && <div className="v3-wpi-subagent-task">{item.task}</div>}
      {open && (
        <div
          id={stepsID}
          className="v3-wpi-subagent-steps"
          role="region"
          aria-label={`${item.name} 的执行步骤`}
        >
          {steps.map((step, index) => (
            <NestedWorkingStep key={index} item={step} />
          ))}
        </div>
      )}
    </div>
  );
}

function WorkingPlanStep({ step }) {
  const previousStatus = useRef(step.status);
  const [justCompleted, setJustCompleted] = useState(false);

  useEffect(() => {
    const transitioned = previousStatus.current !== 'completed' && step.status === 'completed';
    previousStatus.current = step.status;
    setJustCompleted(transitioned);
    if (!transitioned) return;
    const timer = window.setTimeout(() => setJustCompleted(false), 320);
    return () => window.clearTimeout(timer);
  }, [step.status]);

  return (
    <div className={`v3-wpi-plan-step ${step.status}${justCompleted ? ' is-just-completed' : ''}`}>
      {step.status === 'completed'
        ? <CheckCircle2 size={14} />
        : step.status === 'in_progress'
          ? <CircleDot size={14} />
          : <Circle size={14} />}
      <span>{step.text}</span>
    </div>
  );
}

function WorkingPlanCard({ item }) {
  const plan = planFromUpdatePlanTool(item);
  if (!plan) return null;
  const completed = plan.steps.filter((step) => step.status === 'completed').length;

  return (
    <div className="v3-wpi-plan" role="status">
      <div className="v3-wpi-plan-header">
        <FileText size={14} className="v3-wpi-icon" aria-hidden="true" />
        <span className="v3-wpi-plan-title">计划记录</span>
        <span className="v3-wpi-plan-count">
          {completed ? `${completed}/${plan.steps.length} 已勾选` : `${plan.steps.length} 项 · 暂无完成记录`}
        </span>
      </div>
      <div className="v3-wpi-plan-steps">
        {plan.steps.map((step, index) => (
          <WorkingPlanStep step={step} key={`${index}-${step.text}`} />
        ))}
      </div>
    </div>
  );
}

function ExecutionIdentity({ avatar, name, status, active, hasDetails = false }) {
  return (
    <div className={`cc-execution-identity${hasDetails ? ' has-details' : ''}`} data-active={active || undefined} role="group" aria-label={name}>
      {avatar}
      <div className="cc-execution-identity-labels">
        <span className="v3-msg-name">{name}</span>
        {status && <div className="cc-chat-activity">{status}</div>}
      </div>
    </div>
  );
}

function revealActivity(node) {
  if (!node?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  node.animate([{ opacity: .72 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
}

function WorkingProcess({ tide, personalTide, blocks, agentUid, agentName, identityAvatar, complete: completeOverride = false, stopped = false, executionState, executionNote, replyPending, directReply, reserveReplyStatus, replyStreaming, memoryBranchActive, showDetails = true, onWikiInjection, activeInjection, renderDeliverables = null }) {
  const liquidConversation = useLiquidConversation();
  const [revealingNarratives, setRevealingNarratives] = useState({});
  const [open, setOpen] = useState(false);
  const [showAllSteps, setShowAllSteps] = useState(false);
  const triggerRef = useRef(null);
  const detailsRef = useRef(null);
  const stepsID = `working-steps-${useId().replace(/:/g, '')}`;
  const safeBlocks = blocks || [];
  const planItem = latestWorkingPlanItem(safeBlocks);
  const plan = planItem ? planFromUpdatePlanTool(planItem) : null;
  const diaryItems = useMemo(() => safeBlocks.flatMap((item) => {
    if (item.type !== 'tool_pair') return [];
    const view = diaryToolView(item);
    return view ? [{ item, view }] : [];
  }), [safeBlocks]);
  const memoryEvents = useMemo(() => latestMemoryBranches(safeBlocks), [safeBlocks]);
  const injections = useMemo(() => wikiInjectionBatches(safeBlocks), [safeBlocks]);
  const injectionsById = new Map(injections.map(batch => [batch.event_id, batch]));
  const injectionOpen = injectionsById.has(activeInjection);
  const diaryViews = useMemo(() => diaryItems.map((diary) => diary.view), [diaryItems]);
  // Memory sources live in their own disclosure, so hidden process details
  // hide every step, including the Diary calls behind those sources.
  const detailBlocks = safeBlocks.filter(item => item.type === 'wiki_injection'
    ? Boolean(onWikiInjection)
    : showDetails && item.type !== 'memory_branch' && item !== planItem);
  const detailEntries = detailBlocks.flatMap((item, index) => {
    if (item.type === 'wiki_injection') {
      const batch = injectionsById.get(item.payload?.event_id);
      return batch && onWikiInjection ? [{ item, index, batch }] : [];
    }
    return ['thinking', 'assistant_text', 'subagent_group', 'tool_pair', 'tool_result_orphan'].includes(item.type)
      ? [{ item, index }] : [];
  });
  const earlierStepCount = Math.max(0, detailEntries.length - 1);
  const expandedSteps = open && showAllSteps && earlierStepCount > 0;
  const shownDetailEntries = earlierStepCount > 0 && !expandedSteps
    ? detailEntries.slice(-1)
    : detailEntries;
  // Only explicit user-facing progress messages become conversation bubbles.
  // Keep reasoning blocks, raw tool outputs and subagent logs in the details.
  const hasCompute = safeBlocks.some(hasEcsCard);
  // Narratives belong to the following tool. A plan flushes them into standalone
  // messages; keep those and unrelated tool progress in mixed turns.
  const computeTurn = hasCompute && !safeBlocks.some(item => !item.ecs
    && (item.type === 'tool_pair' || item.type === 'subagent_group'));
  const progressMessages = computeTurn ? [] : safeBlocks.filter(item => item !== planItem && !(hasCompute && item.ecs)).flatMap((item) => (
    item.type === 'assistant_text' ? [item] : (item.narratives || [])
  )).filter((item) => item.type === 'assistant_text' && item.text?.trim());
  const hasDetails = detailEntries.length > 0;
  const complete = executionState ? ['replied', 'completed'].includes(executionState) : completeOverride || isPlanComplete(plan);
  const finished = complete || stopped || ['failed', 'cancelled', 'stale'].includes(executionState);
  const statusLabel = replyPending === 'waiting' ? '正在思考'
    : EXECUTION_LABELS[replyPending || executionState] || (stopped ? '已停止' : complete ? '已完成' : '正在执行');
  const running = !replyPending && !reserveReplyStatus
    && (executionState ? executionState === 'running' : !complete && !stopped);
  const streamingNarrative = replyStreaming || progressMessages.some((item, index) => item.streaming || revealingNarratives[index]);
  const sourceOnly = safeBlocks.length > 0 && !hasDetails
    && safeBlocks.every(item => item.type === 'memory_branch' || diaryItems.some(diary => diary.item === item));
  const toolCount = detailBlocks.filter(item => ['tool_pair', 'tool_result_orphan', 'subagent_group'].includes(item.type)).length;
  const failedSteps = tide ? detailBlocks.filter(item => item.isError || item.status === 'failed').length : 0;
  const previousComplete = useRef(complete);
  useEffect(() => {
    if (tide && complete && !previousComplete.current && !failedSteps &&
        !detailsRef.current?.contains(document.activeElement)) { setOpen(false); setShowAllSteps(false); }
    previousComplete.current = complete;
  }, [tide, complete, failedSteps]);
  // Data refreshes, reconnects, or task completion can leave the disclosure
  // closed or with only one step; never carry an expanded list into that state.
  useEffect(() => {
    if (!hasDetails) {
      setOpen(false);
      setShowAllSteps(false);
    } else if (!open || earlierStepCount === 0) {
      setShowAllSteps(false);
    }
  }, [earlierStepCount, hasDetails, open]);
  useEffect(() => {
    if (!expandedSteps && detailsRef.current) detailsRef.current.scrollTop = 0;
  }, [expandedSteps]);
  const summary = toolCount ? `${toolCount} 项` : '';
  const branchActive = (memoryBranchActive ?? running) && !finished && !replyStreaming;
  const branchActiveWithSnapshot = branchActive && memoryEvents.some(event => event.status === 'running');
  const active = !finished && !streamingNarrative && (running || replyPending === 'waiting');
  const showDots = active && !branchActiveWithSnapshot;
  const currentStep = running && !finished && (open || tide) && detailBlocks.findLast(item =>
    (item.type === 'tool_pair' && item.result === null && !item.isError && !item.ecs)
    || (item.type === 'subagent_group' && item.status === 'running'));
  // Brief acknowledgements shouldn't compete with the actual answer. Show
  // finishing only if it persists, without delaying failures or the answer.
  const finishing = executionState === 'finishing' && !hasDetails;
  const [showFinishing, setShowFinishing] = useState(false);
  useEffect(() => {
    if (!finishing) return;
    const timer = window.setTimeout(() => setShowFinishing(true), 1200);
    return () => {
      window.clearTimeout(timer);
      setShowFinishing(false);
    };
  }, [finishing]);
  const reserveStatus = reserveReplyStatus || (finishing && !showFinishing);
  const activity = useRef(null);
  React.useLayoutEffect(() => {
    // Initial mount and reopening details establish a baseline. Only additions
    // to a running, already visible list get an entrance.
    const before = activity.current;
    const count = detailBlocks.length;
    // The first tool replaces a passive status with a native button. Continue
    // the same animation clock across that change, including on slow replies.
    const dotStart = showDots ? before?.dotStart ?? document.timeline?.currentTime : null;
    if (showDots && before?.dotStart != null && before.hasDetails !== hasDetails) {
      const dots = triggerRef.current?.querySelector('.cc-agent-reply-dots');
      for (const animation of dots?.getAnimations?.({ subtree: true }) || []) {
        animation.startTime = dotStart;
      }
    }
    activity.current = { active, statusLabel, open, count, dotStart, hasDetails, reserveStatus };
    if (!before) return;
    if (!reserveStatus && (before.reserveStatus || (before.active && before.statusLabel !== statusLabel))) {
      revealActivity(triggerRef.current?.querySelector('.v3-working-label:not([hidden]), .cc-working-details-label'));
    }
    if (!before.active || !active || !running) return;
    if (open && before.open && count > before.count) {
      const rows = detailsRef.current?.querySelector('.v3-working-steps')?.children;
      if (rows) Array.from(rows).slice(before.count - count).forEach(revealActivity);
    }
  }, [active, detailBlocks.length, hasDetails, open, reserveStatus, running, showDots, statusLabel]);

  const liveTool = tide && !open && currentStep?.type === 'tool_pair'
    ? toolPresentation(currentStep.name, currentStep.input) : null;
  const quietWait = personalTide && showDots && !hasDetails && !progressMessages.length
    && !safeBlocks.length && replyPending === 'waiting';
  const statusContent = (
    <>
      {tide && hasDetails && <span className="qw-signal" aria-hidden="true">
        {failedSteps || executionState === 'failed' ? '!' : complete ? <Check size={13}/> : <CircleDot size={13}/>}
      </span>}
      {!reserveStatus && <span className="v3-working-label" hidden={hasDetails && complete && !stopped}>
        {quietWait ? <TideWait label={statusLabel} /> : statusLabel}
      </span>}
      {hasDetails && <span className="cc-working-details-label">{liveTool?.label || (tide && complete ? '执行记录' : '执行详情')}</span>}
      {failedSteps > 0 && <span className="qw-failed">{failedSteps} 项出错</span>}
      {hasDetails
        ? <span className="cc-working-dot-slot" aria-hidden="true">{showDots && <AgentReplyDots />}</span>
        : showDots && !quietWait && <AgentReplyDots />}
      {hasDetails && summary && <span className="v3-working-summary">{tide ? toolCount + ' 个步骤' : summary}</span>}
      {hasDetails && <ChevronRight size={14} className="cc-disclosure-chevron" aria-hidden="true" />}
    </>
  );
  const planContent = planItem && showDetails ? (
    <div className={`v3-working-plan${open && hasDetails ? ' is-after-details' : ''}`}>
      <WorkingPlanCard item={planItem} />
    </div>
  ) : null;

  const handleDetailsToggle = (event) => {
    event.stopPropagation();
    setOpen(current => !current);
  };

  const handleStepsToggle = () => {
    setShowAllSteps(current => !current);
  };

  useEffect(() => {
    const details = detailsRef.current;
    const timeline = details?.closest('.v3-timeline');
    if (!timeline) return undefined;

    const handleBoundaryWheel = (event) => {
      if (!event.cancelable || event.defaultPrevented || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const maxScroll = details.scrollHeight - details.clientHeight;
      if (maxScroll <= 1) return;
      const remaining = event.deltaY > 0 ? maxScroll - details.scrollTop : details.scrollTop;
      if (remaining > 1) return;

      // Fractional scroll bounds can prevent native wheel chaining.
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? timeline.clientHeight : 1;
      event.preventDefault();
      timeline.scrollBy({ top: event.deltaY * scale, behavior: 'instant' });
    };

    details.addEventListener('wheel', handleBoundaryWheel, { passive: false });
    return () => details.removeEventListener('wheel', handleBoundaryWheel);
  }, [hasDetails, open]);

  useEffect(() => {
    if (!open || !hasDetails) return undefined;

    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!triggerRef.current?.closest('.v3-working-process')?.contains(document.activeElement)) return;
      if (document.activeElement?.closest('.cc-memory-disclosure')) return;
      event.preventDefault();
      setOpen(false);
      setShowAllSteps(false);
      triggerRef.current?.focus({ preventScroll: true });
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [hasDetails, open]);

  if (safeBlocks.length === 0 && !complete && !replyPending && !reserveReplyStatus && executionState !== 'finishing') return null;

  const quietAnswer = personalTide && directReply && complete && !hasDetails && !stopped && !executionNote;
  const showStatus = !sourceOnly && !quietAnswer && (!liquidConversation || !streamingNarrative || !running || hasDetails);
  const statusControl = showStatus ? (hasDetails ? (
    <button
      ref={triggerRef}
      type="button"
      className="v3-working-toggle"
      aria-expanded={open}
      aria-controls={stepsID}
      aria-label={`执行详情${summary ? ` ${summary}` : ''}，${failedSteps ? failedSteps + ' 项出错，' : ''}${statusLabel}，${open ? '收起任务步骤' : '展开任务步骤'}`}
      onClick={handleDetailsToggle}
    >
      {statusContent}
    </button>
  ) : (
    <div ref={triggerRef} className="v3-working-status" role={reserveStatus ? undefined : 'status'}
      aria-hidden={reserveStatus || undefined}>{statusContent}</div>
  )) : null;

  return (
    <div data-execution-state={executionState} className={`v3-working-process${directReply ? ' is-direct-reply' : ''}${planItem ? ' has-persistent-plan' : ''}${finished ? ' is-finished' : running ? ' is-running' : ' is-paused'}`}>
      <div className="cc-execution-disclosure">
        {identityAvatar && <ExecutionIdentity avatar={identityAvatar} name={agentName} active={active} status={statusControl} hasDetails={hasDetails} />}
        <div className="cc-chat-activity">
          {!identityAvatar && statusControl}
          {(memoryEvents.length > 0 || diaryViews.length > 0) && <MemorySources diaryViews={diaryViews} events={memoryEvents} active={branchActive} finished={finished} agentUid={agentUid} agentName={agentName} />}
          {onWikiInjection && injections.length > 0 && <button type="button" className="v3-working-toggle cc-wiki-injection-toggle"
            aria-expanded={injectionOpen} onClick={event => onWikiInjection(null, event.currentTarget)}>
            <BookOpen size={14} aria-hidden="true" />记忆注入
            {injections.length > 1 && <span className="v3-working-summary">{injections.length} 次</span>}
          </button>}
        </div>
        <TideFold enabled={tide} open={open && hasDetails} className="qw-fold">{() => (
          <div
            ref={detailsRef}
            id={stepsID}
            className="v3-working-details-inline"
            role="region"
            aria-label="过程详情"
            tabIndex={0}
          >
            <div className="v3-working-steps">
              {planContent && summary && <h4 className="v3-wpi-section-title">工具调用 · {summary}</h4>}
              {earlierStepCount > 0 && (
                <button
                  type="button"
                  className="v3-working-steps-toggle"
                  aria-expanded={expandedSteps}
                  onClick={handleStepsToggle}
                >
                  <ChevronRight size={14} aria-hidden="true" />
                  {expandedSteps ? `收起更早的 ${earlierStepCount} 项` : `展开更早的 ${earlierStepCount} 项`}
                </button>
              )}
              {shownDetailEntries.map(({ item, index: i, batch }) => {
                if (item.type === 'wiki_injection') {
                  if (!batch) return null;
                  return <button key={batch.event_id} type="button" className="cc-wiki-injection-step"
                    aria-current={activeInjection === batch.event_id ? 'true' : undefined}
                    onClick={event => onWikiInjection(batch.event_id, event.currentTarget)}>
                    <time dateTime={batch.timestamp}>{batch.time}</time><BookOpen size={14} aria-hidden="true" />{batch.title}
                  </button>;
                }
                if (item.type === 'thinking') {
                  return <WorkingNarrative key={i} item={item} />;
                }
                if (item.type === 'assistant_text') {
                  return <WorkingNarrative key={i} item={item} />;
                }
                if (item.type === 'subagent_group') {
                  return <SubAgentWorkingGroup key={i} item={item} current={item === currentStep} />;
                }
                if (item.type === 'tool_pair') {
                  return <WorkingToolStep key={i} item={item} current={item === currentStep} showNarratives={showDetails} />;
                }
                if (item.type === 'tool_result_orphan') {
                  return <WorkingToolStep key={i} item={item} orphan />;
                }
                return null;
              })}
            </div>
          </div>
        )}</TideFold>
        {(!open || hasDetails) && planContent}
      </div>
      {hasCompute && <EcsTaskCards blocks={safeBlocks} finished={finished} renderDeliverables={renderDeliverables} />}
      {progressMessages.length > 0 && (
        <div className="cc-working-conversation">
          {progressMessages.map((item, index) => (
            <LiquidReplySurface className="cc-process-message" key={index} enabled={liquidConversation}
              streaming={item.streaming} contentKey={item.text}>
              <TextContent content={item.text} softStream={liquidConversation && item.streaming && !finished}
                replyArrival={liquidConversation ? item.arrival : undefined}
                onRevealChange={active => setRevealingNarratives(previous => previous[index] === active ? previous : { ...previous, [index]: active })}
                immediateReveal={!liquidConversation || stopped || ['failed', 'cancelled', 'stale'].includes(executionState)} />
            </LiquidReplySurface>
          ))}
        </div>
      )}
      {executionNote && <div className="v3-message-text cc-execution-note" role="status">{executionNote}</div>}
    </div>
  );
}

// Match the server's filtered attachment order, which omits text/tool blocks.
export function fileAnnotationSourceForPreview(message, payload, topicId = '') {
  // A displayed assistant reply can contain files delivered by earlier
  // messages. Resolve against persisted originals, never the merged reply ID
  // or the reordered attachment positions used only for presentation.
  const originals = message?._display_source_messages;
  if (Array.isArray(originals) && originals.length > 0) {
    const candidates = originals.filter(original => original !== message);
    const exact = candidates.filter(original => (
      original?.content_blocks?.some(block => ['file', 'image'].includes(block?.type) && block.payload === payload)
      || original?.content?.payload === payload
    ));
    const matches = (exact.length > 0 ? exact : candidates)
      .map(original => fileAnnotationSourceForPreview(original, payload, topicId))
      .filter(Boolean);
    const unique = new Map(matches.map(source => [
      JSON.stringify([source.topic_id, source.message_id, source.attachment_index]), source,
    ]));
    // A cloned payload shared by several records cannot establish one source.
    return unique.size === 1 ? unique.values().next().value : null;
  }
  const messageId = Number(message?.seq_id || message?.id || 0);
  const topic = String(message?.topic_id || topicId || '');
  if (!Number.isSafeInteger(messageId) || messageId <= 0 || !topic
    || message?._pending || message?._streaming || !payload) return null;
  const firstString = (value, keys) => keys.map(key => value?.[key])
    .find(item => typeof item === 'string' && item.trim())?.trim() || '';
  const identity = value => ({
    url: firstString(value, ['url', 'download_url', 'file_url', 'image_url']),
    key: firstString(value, ['file_key', 'fileKey']),
    name: firstString(value, ['name', 'file_name', 'filename', 'title']),
  });
  let attachments = (Array.isArray(message.content_blocks) ? message.content_blocks : [])
    .filter(block => ['file', 'image'].includes(String(block?.type || '').trim().toLowerCase()))
    .map(block => block.payload)
    .filter(value => { const item = identity(value); return item.url || item.key || item.name; });
  if (!attachments.length && ['file', 'image'].includes(String(message.msg_type || '').toLowerCase())) {
    try {
      let legacy = message.content;
      if (typeof legacy === 'string') legacy = JSON.parse(legacy);
      if (typeof legacy === 'string') legacy = JSON.parse(legacy);
      const value = legacy?.payload || legacy;
      const item = identity(value);
      if (item.url || item.key || item.name) attachments = [value];
    } catch { /* Unparseable legacy messages cannot establish a source. */ }
  }
  const wanted = identity(payload);
  let index = attachments.indexOf(payload);
  if (index < 0) index = attachments.findIndex(value => {
    const item = identity(value);
    return Boolean((wanted.url && item.url === wanted.url) || (wanted.key && item.key === wanted.key))
      && (!wanted.name || item.name === wanted.name);
  });
  return index < 0 ? null : { topic_id: topic, message_id: messageId, attachment_index: index };
}

export function messagePreviewPayload(message, payload, annotationTopicId, attachmentType, startAnnotation = false) {
  if (trustedArtifactPreviewPayloads.has(payload)) return payload;
  // The kind belongs to the enclosing content block (including legacy rich
  // content), not its payload. Preserve it without weakening source checks.
  const opened = fileAnnotationPreviewFile(payload, attachmentType);
  // Only the authenticated save/lookup path may attach an Office revision.
  for (const key of ['office_revision', 'office_version_source', 'office_latest', 'office_version_unsynced']) {
    delete opened[key];
  }
  return { ...opened,
    ...(startAnnotation ? { start_annotation: true } : {}),
    annotation_source: fileAnnotationSourceForPreview(message, payload, annotationTopicId) };
}

function ChatMessageComponent({ tide = false, personalTide = tide, message, workingMessages = null, workingOnly = false, workingComplete = false, executionState, executionNote, replyPending, replyArriving, replyStreaming, memoryBranchActive, artifactsFirst = false, isSelf, isGroup, senderName, senderAvatarUrl, senderIsBot, mentionDisplayNames = {}, replyMessage, onLocateReply, questionAnchorKey, onReply, onEdit, onRegenerate, onResend, onRememberBriefReplies, onCreateConversationShare, onCreateConversationFork, conversationForkDisabled = false, conversationForkAnchorId = 0, conversationForkMidTurn = false, showThinking = true, isConsecutive, onPreviewFile: onPreviewFileCallback, annotationTopicId = '', activePreviewFile, knownArtifacts = [], imageGallery = null, onOpenImage, onOpenArtifactApp, artifactV2 = null, onWikiInjection, activeInjection, computeDeliverablesMessage = null, suppressDeliveryArtifacts = false }) {
  const selectedQuote = message.metadata?.reply_excerpt;
  const { quotedText, quoteSource } = useMemo(() => {
    const validRange = Number.isSafeInteger(selectedQuote?.start) && selectedQuote.start >= 0
      && typeof selectedQuote.match === 'string' && selectedQuote.match.trim()
      && selectedQuote.end === selectedQuote.start + selectedQuote.match.length;
    // The sender supplies offsets, not the text we attribute to the original.
    // For paged-out replies the jump handler verifies the range after loading.
    const source = validRange ? { start: selectedQuote.start, end: selectedQuote.end, match: selectedQuote.match } : null;
    if (!replyMessage) return { quotedText: '查看引用的原消息', quoteSource: source };
    const blocks = replyMessage.content_blocks || [];
    const fromBlocks = Array.isArray(blocks) && blocks.filter(block => block?.presentation_role !== 'process')
      .map(contentBlockCopyText).filter(Boolean).join('\n\n');
    const content = replyMessage.content;
    const parsedContent = typeof content === 'string' && content.trimStart().startsWith('{') ? parseToolInput(content) : content;
    const raw = fromBlocks || messageContentText(contentBlockCopyText(parsedContent)) || (typeof content === 'string' && content) || '附件';
    let rendered = raw;
    let fallback = raw;
    const plainTable = !hasRenderableTable(raw) && hasPlainTextTableLikeBlock(raw);
    if (!plainTable && shouldRenderMarkdown(raw, { plainTextTables: true })) {
      const template = document.createElement('template');
      template.innerHTML = renderSafeMarkdown(raw, { plainTextTables: true });
      rendered = template.content.textContent;
      fallback = rendered.trim() || raw;
    } else if (source && !plainTable) {
      // DOM Range offsets count text nodes without the gaps between paragraphs.
      rendered = splitPlainTextParagraphs(raw).join('');
      if (isGroup) rendered = rendered.replace(/@usr(\d+)/g, (token, uid) =>
        mentionDisplayNames[uid] ? '@' + mentionDisplayNames[uid] : token);
    }
    const excerpt = source && rendered.slice(source.start, source.end);
    return excerpt && excerpt === source.match
      ? { quotedText: excerpt.trim(), quoteSource: source }
      : { quotedText: fallback, quoteSource: null };
  }, [replyMessage, selectedQuote, isGroup, mentionDisplayNames]);
  const liquidConversation = useLiquidConversation();
  const [replyRevealing, setReplyRevealing] = useState(false);
  const animateReply = liquidConversation || (tide && senderIsBot);
  const softStream = animateReply && !isSelf && Boolean(message._streaming) && !message._stopped
    && !['completed', 'replied', 'cancelled', 'failed', 'stale'].includes(executionState);
  const previewMessageFile = useCallback((payload, attachmentType = payload?.type, startAnnotation = false) => {
    onPreviewFileCallback?.(messagePreviewPayload(message, payload, annotationTopicId, attachmentType, startAnnotation));
  }, [annotationTopicId, message, onPreviewFileCallback]);
  const previewDeliverableFile = useCallback((payload, attachmentType = payload?.type, startAnnotation = false) => {
    if (!computeDeliverablesMessage) return;
    onPreviewFileCallback?.(messagePreviewPayload(computeDeliverablesMessage, payload, annotationTopicId, attachmentType, startAnnotation));
  }, [annotationTopicId, computeDeliverablesMessage, onPreviewFileCallback]);
  const onPreviewFile = onPreviewFileCallback ? previewMessageFile : undefined;
  const [copyState, setCopyState] = useState('');
  useEffect(() => {
    if (!copyState || copyState === 'copying') return undefined;
    const timer = window.setTimeout(() => setCopyState(''), 1500);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  const [regenerateState, setRegenerateState] = useState('');
  const [messageActionsOpen, setMessageActionsOpen] = useState(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState(false);
  const moreActionsTriggerRef = useRef(null);
  const replyContentRef = useRef(null);
  const awaitingReply = useRef(false);
  React.useLayoutEffect(() => {
    // The arrival prop can outlive the transition when a timeline row remounts.
    // Liquid replies already reveal text through the streaming queue.
    if (awaitingReply.current && !replyPending && !liquidConversation) {
      replyContentRef.current?.classList.add('cc-reply-content-arrive');
    }
    awaitingReply.current = replyPending === 'waiting' || (workingOnly && executionState === 'running');
  }, [replyPending, liquidConversation, workingOnly, executionState]);
  const pointerQuoteRef = useRef(null);
  const moreActionsMenuRef = useRef(null);
  const moreActionsMenuId = `message-more-actions-${useId().replace(/:/g, '')}`;
  const content = message.content;
  const effectiveWorkingMessages = workingMessages || message._working || [];
  const storedBlocks = useMemo(() => Array.isArray(message.content_blocks) ? message.content_blocks : [], [message.content_blocks]);
  const workingBlocks = useMemo(() => {
    if (effectiveWorkingMessages.length > 0) {
      return groupWorkingMessages(effectiveWorkingMessages);
    }
    if (storedBlocks.length > 0) {
      return groupContentBlocks(storedBlocks);
    }
    return [];
  }, [effectiveWorkingMessages, storedBlocks]);
  const computeOnly = workingOnly && workingBlocks.some(item => item.ecs);
  const workingPlanComplete = isPlanComplete(latestWorkingPlan(workingBlocks));
  const fileAnnotationDoc = useMemo(
    () => {
      const doc = normalizeFileAnnotations(message.metadata?.file_annotations);
      return doc?.annotations.length ? doc : null;
    },
    [message.metadata?.file_annotations],
  );
  const richBlocks = useMemo(() => (
    storedBlocks
      .map((block, index) => ({ ...block, __imageBlockIndex: index }))
      .filter((block) => ['image', 'file', 'audio', 'voice', 'card'].includes(block.type))
  ), [storedBlocks]);
  const workingAnnotationDoc = useMemo(() => gatewayAnnotationsOf(message), [message]);
  const appSelections = useMemo(() => {
    if (fileAnnotationDoc || !workingAnnotationDoc) return null;
    const single = workingAnnotationDoc.annotations.length === 1;
    // Single selections predate annotation_id. Only claim their canonical
    // screenshot blocks, never an unrelated image or a different ID.
    const linked = new Set();
    const rows = workingAnnotationDoc.annotations.map(note => {
      const images = richBlocks.filter(block => {
        const payload = block.payload;
        if (block.type !== 'image' || !payload?.url || !['crop', 'full'].includes(payload.screenshot_role)) return false;
        if (payload.annotation_id != null) return payload.annotation_id === note.id;
        return single && payload.name === `gateway-${payload.screenshot_role}.jpg`;
      });
      images.forEach(image => linked.add(image));
      const preview = images.find(image => image.payload.screenshot_role === 'crop') || images[0];
      return { note, preview, others: images.filter(image => image !== preview) };
    });
    if (single && !linked.size) return null;
    return { rows, linked, summary: single ? null : `应用标注 · ${rows.length} 处` };
  }, [fileAnnotationDoc, workingAnnotationDoc, richBlocks]);
  const regularRichBlocks = fileAnnotationDoc ? richBlocks.filter(block => !fileAnnotationEvidenceLabel(block))
    : appSelections ? richBlocks.filter(block => !appSelections.linked.has(block)) : richBlocks;
  const deliveredBlocks = useMemo(() => {
    const blocks = Array.isArray(computeDeliverablesMessage?.content_blocks)
      ? computeDeliverablesMessage.content_blocks : [];
    return blocks
      .map((block, index) => ({ ...block, __imageBlockIndex: index }))
      .filter(block => ['file', 'image', 'audio', 'voice'].includes(block.type));
  }, [computeDeliverablesMessage]);
  const displayRichBlocks = suppressDeliveryArtifacts
    ? regularRichBlocks.filter(block => !block._compute_deliverable)
    : regularRichBlocks;
  const renderDeliverables = useMemo(() => {
    if (!deliveredBlocks.length) return null;
    return () => deliveredBlocks.map((block, index) => (
      <RichContent
        key={`compute-${block.type}-${block.__imageBlockIndex ?? index}`}
        content={block}
        agentReply={senderIsBot && !isSelf}
        onPreviewFile={onPreviewFileCallback ? previewDeliverableFile : undefined}
        activePreviewFile={activePreviewFile}
        imageGallery={imageGallery}
        onOpenImage={onOpenImage}
        imageId={imageGalleryItemId(computeDeliverablesMessage, block.__imageBlockIndex ?? index, block?.payload)}
      />
    ));
  }, [
    activePreviewFile,
    computeDeliverablesMessage,
    deliveredBlocks,
    imageGallery,
    isSelf,
    onOpenImage,
    onPreviewFileCallback,
    previewDeliverableFile,
    senderIsBot,
  ]);
  const renderEvidence = (block, prefix, alternates, rows) => {
    const idOf = image => imageGalleryItemId(message, image.__imageBlockIndex, image.payload);
    // Use the card's validated pairs, including text-only rows in the numbering.
    // Build the navigation list only when a thumbnail is opened.
    const open = rows && onOpenImage ? (id, trigger, payload) => {
      const groups = rows.map(({ preview, others }) => preview ? [preview, ...others].map(idOf) : []);
      onOpenImage(id, trigger, payload, groups);
    } : onOpenImage;
    return <ImageContent key={block.__imageBlockIndex} payload={block.payload}
      evidenceLabel={fileAnnotationDoc ? fileAnnotationEvidenceLabel(block)
        : block.payload.screenshot_role === 'full' ? '完整截图' : '标注的截图'}
      evidencePrefix={prefix} alternates={alternates} imageGallery={imageGallery}
      onOpenImage={open} imageId={idOf(block)} />;
  };
  const annotationSummaryPrefix = fileAnnotationDoc
    ? `对文件「${fileAnnotationDoc.source.name}」做了 ${fileAnnotationDoc.annotations.length} 处批注：` : '';
  const storedTextBlocks = useMemo(() => (
    storedBlocks.filter(
      (block) => block.type === 'text'
        && block.text
        && block.presentation_role !== 'process',
    )
  ), [storedBlocks]);
  const singleAppBody = !fileAnnotationDoc && workingAnnotationDoc?.annotations.length === 1
    ? workingAnnotationDoc.annotations[0].body : '';
  const displayTextBlocks = useMemo(() => (
    storedTextBlocks
      .map((block) => {
        const text = appAnnotationDisplayText(block.text, singleAppBody, appSelections);
        return { ...block, text: artifactsFirst ? removeRedundantArtifactAnnouncement(text, richBlocks) : text };
      })
      .filter((block) => block.text?.trim() && block.text !== appSelections?.summary
        && (!annotationSummaryPrefix || !block.text.startsWith(annotationSummaryPrefix)))
  ), [annotationSummaryPrefix, appSelections, artifactsFirst, richBlocks, storedTextBlocks, singleAppBody]);
  const renderedTextContent = useMemo(() => {
    if (singleAppBody && !storedTextBlocks.length) return appAnnotationDisplayText(content, singleAppBody, appSelections);
    if (storedBlocks.length === 0) {
      if (appSelections && content === appSelections.summary) return '';
      return annotationSummaryPrefix && typeof content === 'string' && content.startsWith(annotationSummaryPrefix) ? '' : content;
    }
    return displayTextBlocks
      .map((block) => block.text)
      .join('\n\n');
  }, [annotationSummaryPrefix, appSelections, storedBlocks, storedTextBlocks, displayTextBlocks, content, singleAppBody]);
  const hasText = useMemo(() => (
    workingOnly ? false : typeof renderedTextContent === 'string'
      ? renderedTextContent.trim().length > 0
      : renderedTextContent != null
  ), [renderedTextContent, workingOnly]);
  const workingProcessComplete = executionState ? ['replied', 'completed'].includes(executionState) : workingComplete || workingPlanComplete || (
    workingBlocks.length > 0
    && !workingOnly
    && !message._streaming
  );
  const hasFileOnly = !fileAnnotationDoc && !hasText && displayRichBlocks.length > 0 && displayRichBlocks.every(
    (block) => (block.type === 'file' || block.type === 'audio' || block.type === 'voice')
      && !isInlineVideoFile(block.payload)
      && !isInlineAudioFile(block.payload),
  );

  const parsed = useMemo(() => {
    if (computeOnly || storedBlocks.length > 0) return null;
    if (typeof content === 'object' && content !== null && content.type) {
      return content;
    }
    // Only an object can carry `type`; skip the throwing parse for plain text.
    if (typeof content === 'string' && /^[\t\n\r ]*\{/.test(content)) {
      try {
        const obj = JSON.parse(content);
        if (obj && obj.type) return obj;
      } catch (e) {
        // plain text
      }
    }
    return null;
  }, [computeOnly, storedBlocks, content]);

  const displayName = senderName || message.from_name || `User ${message.from_uid || ''}`;
  const originalText = useMemo(() => (
    annotationSummaryPrefix || singleAppBody ? storedTextBlocks.map(block => block.text).join('\n\n') || content : renderedTextContent
  ), [annotationSummaryPrefix, content, renderedTextContent, storedTextBlocks, singleAppBody]);
  const copyText = useMemo(() => (
    buildMessageCopyText(content, originalText, richBlocks, parsed)
  ), [content, originalText, richBlocks, parsed]);
  const singleAttachment = parsed || (displayRichBlocks.length === 1 ? displayRichBlocks[0] : null);
  const imagePayload = singleAttachment?.payload || singleAttachment;
  const copyImage = singleAttachment?.type === 'image'
    || (singleAttachment?.type === 'file' && isImageFile(imagePayload));
  const hasDeliverables = artifactsFirst && displayRichBlocks.length > 0;
  const hasArtifactFirstSummary = hasDeliverables && hasText;
  const artifactFollowupSections = useMemo(() => {
    // Liquid replies share one presentation queue, including text delivered with files.
    if (liquidConversation) return null;
    if (!hasArtifactFirstSummary || displayTextBlocks.length === 0) return null;
    return displayTextBlocks.map((block, index) => {
      const role = block.presentation_role || 'body';
      return (
        <div
          key={`${role}-${index}`}
          className={`v3-message-followup-section is-${role}`}
          data-message-part={role}
        >
          <TextContent
            content={block.text}
            isGroup={isGroup}
            mentionDisplayNames={mentionDisplayNames}
            knownArtifacts={knownArtifacts}
            onPreviewFile={onPreviewFile}
            activePreviewFile={activePreviewFile}
            imageGallery={imageGallery}
            onOpenImage={onOpenImage}
            onOpenArtifactApp={onOpenArtifactApp}
            artifactV2={artifactV2}
          />
        </div>
      );
    });
  }, [
    activePreviewFile,
    liquidConversation,
    hasArtifactFirstSummary,
    isGroup,
    knownArtifacts,
    mentionDisplayNames,
    onPreviewFile,
    onOpenArtifactApp,
    artifactV2,
    displayTextBlocks,
  ]);
  const renderedMessageText = hasText && (parsed ? (
    <RichContent
      content={parsed}
      agentReply={senderIsBot && !isSelf}
      onPreviewFile={onPreviewFile}
      activePreviewFile={activePreviewFile}
      imageGallery={imageGallery}
      onOpenImage={onOpenImage}
      imageId={imageGalleryItemId(message, 0, parsed?.payload)}
    />
  ) : (
    <TextContent
      content={renderedTextContent}
      chatParts={personalTide && senderIsBot && !isSelf && !richBlocks.length && !workingAnnotationDoc
        && !fileAnnotationDoc && !message._stopped && !['failed', 'cancelled', 'stale'].includes(executionState)}
      isGroup={isGroup}
      mentionDisplayNames={mentionDisplayNames}
      knownArtifacts={knownArtifacts}
      onPreviewFile={onPreviewFile}
      activePreviewFile={activePreviewFile}
      onOpenArtifactApp={onOpenArtifactApp}
      artifactV2={artifactV2}
      softStream={softStream}
      replyArrival={liquidConversation && !isSelf ? message._replyArrival : undefined}
      immediateReveal={!animateReply || isSelf || message._stopped || ['failed', 'cancelled', 'stale'].includes(executionState)}
      onRevealChange={setReplyRevealing}
    />
  ));

  const handleReplyClick = (event) => {
    event.stopPropagation();
    setMoreActionsOpen(false);
    const body = replyContentRef.current;
    const selected = pointerQuoteRef.current || selectedReplyExcerpt(body);
    const excerpt = selected || fullReplyExcerpt(body);
    const attachmentText = !fileAnnotationDoc && (!hasText || parsed) ? contentBlockCopyText(parsed) || richBlocks.map(contentBlockCopyText).filter(Boolean).join('\n') : '';
    pointerQuoteRef.current = null;
    onReply?.(selected?.text || attachmentText || excerpt?.text || copyText, displayName, excerpt);
  };

  const handleEditClick = (event) => {
    event.stopPropagation();
    setMoreActionsOpen(false);
    if (Number(message.reply_to) > 0) {
      onEdit?.(message, {
        id: message.reply_to,
        anchorId: replyMessage?.seq_id || replyMessage?.id || message.reply_to,
        author: replyMessage?.from_name || '',
        excerpt: quotedText,
        ...(quoteSource ? { source: quoteSource } : {}),
      });
    } else onEdit?.(message);
  };

  const handleCopyClick = async (event) => {
    event.stopPropagation();
    setMoreActionsOpen(false);
    try {
      if (copyImage) {
        const src = imagePayload.url || imagePayload.thumbnail;
        if (!src) throw new Error('缺少图片地址');
        setCopyState('copying');
        await copyMessageImage(src, parsed ? '' : renderedTextContent.trim());
      } else {
        await copyTextToClipboard(copyText);
      }
      setCopyState('copied');
    } catch (e) {
      setCopyState('failed');
    }
  };

  const canRememberBrief = onRememberBriefReplies && onRegenerate && !isSelf && !parsed && !message._streaming && !replyStreaming
    && !message._pending && typeof renderedTextContent === 'string' && Boolean(renderedTextContent.trim());
  const canResend = onResend && isSelf && !parsed && !message._pending && !message._streaming
    && typeof renderedTextContent === 'string' && Boolean(renderedTextContent.trim());
  const repeatLabel = canResend ? '重新发送' : '重新生成';
  const handleRepeatClick = async (event) => {
    event.stopPropagation();
    if (regenerateState === 'pending') return;
    setMoreActionsOpen(false);
    setRegenerateState('pending');
    try {
      if (canResend) await onResend(message, renderedTextContent);
      else await onRegenerate(message);
      setRegenerateState('done');
    } catch (error) {
      setRegenerateState('failed');
    }
  };

  const handleMoreActionsToggle = (event) => {
    event.stopPropagation();
    setMessageActionsOpen(true);
    setMoreActionsOpen((current) => !current);
  };

  const handleCreateConversationShareClick = (event) => {
    event.stopPropagation();
    setMoreActionsOpen(false);
    onCreateConversationShare?.();
  };

  const handleCreateConversationForkClick = (event) => {
    event.stopPropagation();
    if (conversationForkDisabled) return;
    setMoreActionsOpen(false);
    moreActionsTriggerRef.current?.focus({ preventScroll: true });
    onCreateConversationFork?.(conversationForkAnchorId);
  };

  useEffect(() => {
    if (moreActionsOpen) moreActionsMenuRef.current?.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
  }, [moreActionsOpen]);

  const handleMessageClick = () => {
    if (!window.matchMedia?.('(max-width: 768px)').matches) return;
    setMessageActionsOpen(true);
    setMoreActionsOpen(false);
  };

  const handleMessageContextMenu = (event) => {
    if (window.matchMedia?.('(max-width: 768px)').matches) event.preventDefault();
  };

  useEffect(() => {
    if (!messageActionsOpen && !moreActionsOpen) return undefined;

    const closeOnOutsidePointer = (event) => {
      const target = event.target;
      if (
        target instanceof Node
        && (moreActionsMenuRef.current?.contains(target)
          || moreActionsTriggerRef.current?.contains(target)
          || target.closest?.('.v3-message-actions'))
      ) {
        return;
      }
      setMessageActionsOpen(false);
      setMoreActionsOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMessageActionsOpen(false);
      setMoreActionsOpen(false);
      moreActionsTriggerRef.current?.focus({ preventScroll: true });
    };

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [messageActionsOpen, moreActionsOpen]);

  if (!replyPending && !hasText && displayRichBlocks.length === 0 && workingBlocks.length === 0 && !workingAnnotationDoc && !fileAnnotationDoc) return null;

  const hasQuote = Boolean(replyMessage || Number(message.reply_to) > 0);
  const hasImageLayout = isSelf && !fileAnnotationDoc && !workingAnnotationDoc
    && (parsed?.type === 'image' || (displayRichBlocks.length > 0 && displayRichBlocks.every(block => block.type === 'image')));
  const isAgentReplyStreaming = senderIsBot && !isSelf && !workingOnly && Boolean(message._streaming) && !message._stopped;
  const reserveReplyStatus = isAgentReplyStreaming && !isConsecutive && !hasQuote
    && workingBlocks.length === 0 && !isConversationProcessMessage(message);
  const hasReplyContent = (hasText && !parsed) || (replyArriving && (parsed || displayRichBlocks.length > 0));
  const showsCompletedReply = senderIsBot && !isSelf && !isConsecutive
    && workingBlocks.length === 0 && hasReplyContent && !workingOnly && !replyPending && !replyStreaming
    && !message._pending && !message._streaming && !message._stopped && !isConversationProcessMessage(message)
    && (!executionState || workingProcessComplete || executionState === 'finishing');
  const showsWorkingProcess = replyPending || reserveReplyStatus || showsCompletedReply || (!isSelf && workingBlocks.length > 0 && (showThinking || executionState
    || workingBlocks.some(hasEcsCard)
    || latestMemoryBranches(workingBlocks).length > 0 || workingBlocks.some((item) => item.type === 'wiki_injection'
      || (item.type === 'tool_pair' && diaryToolView(item)))));
  const groupsExecutionIdentity = showsWorkingProcess && senderIsBot && !isConsecutive
    && (!hasQuote || (replyArriving && showsCompletedReply));
  const directReply = groupsExecutionIdentity && !hasQuote && hasText && !parsed && !fileAnnotationDoc
    && (reserveReplyStatus || showsCompletedReply);
  const senderAvatar = !isSelf && !isConsecutive && (
    personalTide && senderIsBot && !senderAvatarUrl ? <TideCat avatar /> :
      <Avatar name={displayName} src={senderAvatarUrl} size={36} isBot={senderIsBot}
        className={`v3-avatar ${senderIsBot ? 'bot' : ''}`} style={{ borderRadius: 6 }} />
  );
  const showStreamingCursor = message._streaming && !liquidConversation && !isAgentReplyStreaming;
  const isWorking = !isAgentReplyStreaming && (executionState ? executionState === 'running'
    : (workingOnly || message._streaming) && !workingProcessComplete && !message._stopped);
  const hideReplyFooter = workingOnly || replyPending || isAgentReplyStreaming || softStream || replyRevealing;
  // Reserve the first line below the status and the actions so a
  // bottom-following transcript stays anchored when the reply arrives.
  const reserveFirstLine = groupsExecutionIdentity && (replyPending === 'waiting'
    || (workingOnly && replyArriving && isWorking && !workingPlanComplete));
  const reserveReplySpace = reserveFirstLine || reserveReplyStatus
    || (!workingOnly && senderIsBot && !isSelf && (isAgentReplyStreaming || replyRevealing));
  const quote = hasQuote && (
    <button type="button"
      className="v3-inline-reply"
      title={quotedText}
      disabled={!onLocateReply}
      aria-label={replyMessage ? `查看引用的原消息：${quotedText}` : quotedText}
      onClick={event => {
        event.stopPropagation();
        onLocateReply?.(replyMessage?.seq_id || replyMessage?.id || message.reply_to, quoteSource, message.reply_to);
      }}
    >
      {quotedText}
    </button>
  );

  return (
    <div
      className={`v3-message ${isSelf ? 'is-self' : 'is-peer'} ${senderIsBot ? 'is-agent' : ''} ${isConsecutive ? 'grouped' : ''}${hasFileOnly ? ' has-file-only' : ''}${hasImageLayout ? ' has-image-layout' : ''}${artifactsFirst ? ' artifacts-first' : ''}${isWorking ? ' is-working' : ''}${workingProcessComplete && !message._stopped ? ' is-complete' : ''}`}
      data-conversation-question={questionAnchorKey || undefined}
    >
      {!isSelf && (
        <div className="v3-avatar-col">
          {!groupsExecutionIdentity && senderAvatar}
        </div>
      )}

      <div className="v3-msg-body">
          <div
            className="v3-message-bubble"
            onClick={handleMessageClick}
            onContextMenu={handleMessageContextMenu}
          >
          {!isConsecutive && !groupsExecutionIdentity && (
            <div className="v3-msg-header">
              <span className="v3-msg-name">{displayName}</span>
            </div>
          )}

          {!groupsExecutionIdentity && quote}

          {showsWorkingProcess && (
            <WorkingProcess tide={tide} personalTide={personalTide} blocks={workingBlocks} agentUid={diaryAgentUID(message.from_uid)} agentName={senderIsBot ? displayName : undefined}
              identityAvatar={groupsExecutionIdentity ? senderAvatar : null}
              complete={workingProcessComplete || showsCompletedReply} stopped={message._stopped} executionState={executionState} executionNote={executionNote}
              replyPending={replyPending} reserveReplyStatus={reserveReplyStatus || (directReply && replyRevealing)}
              directReply={directReply}
              replyStreaming={replyStreaming} memoryBranchActive={memoryBranchActive} showDetails={showThinking}
              onWikiInjection={onWikiInjection} activeInjection={activeInjection}
              renderDeliverables={renderDeliverables} />
          )}
          {groupsExecutionIdentity && quote}

          {reserveFirstLine && (
            <div className="v3-message-content cc-reply-layout-spacer" aria-hidden="true">
              <span className="v3-message-text">{'\u00a0'}</span>
            </div>
          )}
          {workingAnnotationDoc && <GatewayAnnotationCard key={message.id || message.seq_id}
            doc={workingAnnotationDoc} messageText={originalText}
            selections={appSelections}
            renderEvidence={renderEvidence} />}
          {(fileAnnotationDoc || hasText || displayRichBlocks.length > 0) && (
            <div className="v3-message-content" ref={replyContentRef}>
              {fileAnnotationDoc && (
                <FileAnnotationCard key={message.id || message.seq_id} doc={fileAnnotationDoc} evidence={richBlocks.filter(fileAnnotationEvidenceLabel)}
                  renderEvidence={renderEvidence} />
              )}
              {hasDeliverables && !hasImageLayout ? (
                <>
                  <div className="v3-message-deliverables" data-message-part="artifacts">
                    {displayRichBlocks.map((block, index) => (
                      <RichContent
                        key={`${block.type}-${index}`}
                        content={block}
                        agentReply={senderIsBot && !isSelf}
                        onPreviewFile={onPreviewFile}
                        activePreviewFile={activePreviewFile}
                        imageGallery={imageGallery}
                        onOpenImage={onOpenImage}
                        imageId={imageGalleryItemId(message, block.__imageBlockIndex ?? index, block?.payload)}
                      />
                    ))}
                  </div>
                  {hasText && <LiquidReplySurface enabled={liquidConversation} className="v3-message-followup-text" data-message-part="summary">
                    {artifactFollowupSections || renderedMessageText}
                    {showStreamingCursor && <span className="oc-streaming-cursor" aria-hidden="true">|</span>}
                  </LiquidReplySurface>}
                </>
              ) : (
                <>
                  {hasImageLayout && displayRichBlocks.map((block, index) => (
                    <RichContent
                      key={`${block.type}-${index}`}
                      content={block}
                      onPreviewFile={onPreviewFile}
                      activePreviewFile={activePreviewFile}
                      imageGallery={imageGallery}
                      onOpenImage={onOpenImage}
                      imageId={imageGalleryItemId(message, block.__imageBlockIndex ?? index, block?.payload)}
                    />
                  ))}
                  {hasImageLayout && hasText && !parsed ? (
                    <div className="v3-image-caption">{renderedMessageText}</div>
                  ) : hasText && !parsed ? (
                    <LiquidReplySurface enabled={liquidConversation} streaming={softStream} contentKey={renderedTextContent}>
                      {renderedMessageText}
                      {showStreamingCursor && <span className="oc-streaming-cursor" aria-hidden="true">|</span>}
                    </LiquidReplySurface>
                  ) : (
                    <>
                      {renderedMessageText}
                      {showStreamingCursor && <span className="oc-streaming-cursor" aria-hidden="true">|</span>}
                    </>
                  )}
                  {!artifactsFirst && !hasImageLayout && displayRichBlocks.map((block, index) => (
                    <RichContent
                      key={`${block.type}-${index}`}
                      content={block}
                      agentReply={senderIsBot && !isSelf}
                      onPreviewFile={onPreviewFile}
                      activePreviewFile={activePreviewFile}
                      imageGallery={imageGallery}
                      onOpenImage={onOpenImage}
                      imageId={imageGalleryItemId(message, block.__imageBlockIndex ?? index, block?.payload)}
                    />
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        {reserveReplySpace && hideReplyFooter && <div className="v3-message-footer cc-reply-footer-spacer" aria-hidden="true" />}
        {!hideReplyFooter && <div className="v3-message-footer">
          <div
            className={`v3-message-actions${messageActionsOpen ? ' open' : ''}`}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              className={`v3-action-btn${copyState === 'copied' ? ' is-active' : ''}`}
              onClick={handleCopyClick}
              aria-label={copyState === 'copied' ? '已复制' : copyImage ? '复制图片' : t('chat_copy')}
              title={copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : copyImage ? '复制图片' : t('chat_copy')}
              aria-busy={copyState === 'copying' || undefined}
              disabled={(!copyText && !copyImage) || copyState === 'copying'}
              type="button"
            >
              {copyState === 'copied'
                ? <Check size={15} className="cc-copy-success-icon" aria-hidden="true" />
                : <Copy size={15} />}
            </button>
            {copyImage && copyState === 'failed' && <span role="status">图片复制失败</span>}
            {(onRegenerate || canResend) && (
              <button
                className={`v3-action-btn v3-regenerate-action${regenerateState === 'pending' ? ' is-pending' : ''}${regenerateState === 'done' ? ' is-active' : ''}`}
                onClick={handleRepeatClick}
                aria-label={regenerateState === 'pending' ? '正在' + repeatLabel : repeatLabel}
                title={regenerateState === 'failed' ? repeatLabel + '失败，请重试' : regenerateState === 'pending' ? '正在' + repeatLabel : repeatLabel}
                disabled={regenerateState === 'pending'}
                type="button"
              >
                <RotateCcw size={18} />
              </button>
            )}
            {!onEdit && onReply && (
              <button
                className="v3-action-btn v3-reply-action"
                onPointerDown={() => { pointerQuoteRef.current = selectedReplyExcerpt(replyContentRef.current); }}
                onPointerCancel={() => { pointerQuoteRef.current = null; }}
                onKeyDown={() => { pointerQuoteRef.current = null; }}
                onClick={handleReplyClick}
                aria-label={t('chat_reply')}
                title={t('chat_reply')}
                type="button"
              >
                <CornerUpLeft size={14} />
              </button>
            )}
            {onEdit && (
              <button
                className="v3-action-btn"
                onClick={handleEditClick}
                aria-label="修改后重新发送（原消息保留）"
                title="修改后重新发送（原消息保留）"
                type="button"
              >
                <Pencil size={14} />
              </button>
            )}
            {(canRememberBrief || onCreateConversationShare || onCreateConversationFork) && (
              <div className="v3-message-more-actions">
                <button
                  ref={moreActionsTriggerRef}
                  className="v3-action-btn"
                  onClick={handleMoreActionsToggle}
                  aria-label="更多操作"
                  aria-haspopup="menu"
                  aria-expanded={moreActionsOpen}
                  aria-controls={moreActionsOpen ? moreActionsMenuId : undefined}
                  title="更多操作"
                  type="button"
                >
                  <MoreHorizontal size={18} />
                </button>
                {moreActionsOpen && (
                  <div
                    ref={moreActionsMenuRef}
                    id={moreActionsMenuId}
                    className="v3-message-action-menu"
                    role="menu"
                    aria-label="消息更多操作"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      if (event.key === 'Tab') { setMoreActionsOpen(false); return; }
                      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                      event.preventDefault();
                      const items = Array.from(event.currentTarget.querySelectorAll('button:not([disabled])'));
                      const index = items.indexOf(document.activeElement);
                      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                      items[next]?.focus();
                    }}
                  >
                    {canRememberBrief && <button type="button" role="menuitem" onClick={() => {
                      setMoreActionsOpen(false);
                      moreActionsTriggerRef.current?.focus();
                      onRememberBriefReplies(message);
                    }}><Bookmark size={15} aria-hidden="true" />以后默认简短回复…</button>}
                    {onCreateConversationShare && <button
                      type="button"
                      role="menuitem"
                      onClick={handleCreateConversationShareClick}
                    >
                      <ImageDown size={15} aria-hidden="true" />
                      <span>制作分享图</span>
                    </button>}
                    {onCreateConversationFork && <>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={conversationForkDisabled || conversationForkAnchorId <= 0 || conversationForkMidTurn}
                        title={conversationForkMidTurn ? '这一轮回复还在进行，等结束后就能从这里复制' : undefined}
                        onClick={handleCreateConversationForkClick}
                      >
                        <Copy size={15} aria-hidden="true" />
                        <span>复制对话</span>
                      </button>
                      {/* Saying why beats a greyed-out row: the entry is not
                          broken, it is waiting for the reply to finish. The
                          sentence gives the one action that works — come back. */}
                      {conversationForkMidTurn && <p className="cc-fork-help" role="note">
                        这一轮回复还在进行，等它结束后就能从这里复制。
                      </p>}
                    </>}
                  </div>
                )}
              </div>
            )}
          </div>
          <MessageTime value={message.created_at} />
        </div>}
      </div>
    </div>
  );
}

// Exported so the timeline's render-budget test exercises the real comparator.
export function chatMessagePropsEqual(prevProps, nextProps) {
  return prevProps.message === nextProps.message &&
    prevProps.workingMessages === nextProps.workingMessages &&
    prevProps.tide === nextProps.tide &&
    prevProps.personalTide === nextProps.personalTide &&
    prevProps.workingOnly === nextProps.workingOnly &&
    prevProps.workingComplete === nextProps.workingComplete &&
    prevProps.artifactsFirst === nextProps.artifactsFirst &&
    prevProps.isSelf === nextProps.isSelf &&
    prevProps.isGroup === nextProps.isGroup &&
    prevProps.senderName === nextProps.senderName &&
    prevProps.senderAvatarUrl === nextProps.senderAvatarUrl &&
    prevProps.senderIsBot === nextProps.senderIsBot &&
    prevProps.mentionDisplayNames === nextProps.mentionDisplayNames &&
    prevProps.replyMessage === nextProps.replyMessage &&
    prevProps.onLocateReply === nextProps.onLocateReply &&
    prevProps.questionAnchorKey === nextProps.questionAnchorKey &&
    prevProps.onEdit === nextProps.onEdit &&
    prevProps.onRegenerate === nextProps.onRegenerate &&
    prevProps.onResend === nextProps.onResend &&
    prevProps.onRememberBriefReplies === nextProps.onRememberBriefReplies &&
    prevProps.onCreateConversationShare === nextProps.onCreateConversationShare &&
    prevProps.onCreateConversationFork === nextProps.onCreateConversationFork &&
    prevProps.conversationForkDisabled === nextProps.conversationForkDisabled &&
    prevProps.conversationForkMidTurn === nextProps.conversationForkMidTurn &&
    prevProps.showThinking === nextProps.showThinking &&
    prevProps.executionState === nextProps.executionState &&
    prevProps.executionNote === nextProps.executionNote &&
    prevProps.replyPending === nextProps.replyPending &&
    prevProps.replyArriving === nextProps.replyArriving &&
    prevProps.replyStreaming === nextProps.replyStreaming &&
    prevProps.memoryBranchActive === nextProps.memoryBranchActive &&
    prevProps.onWikiInjection === nextProps.onWikiInjection &&
    prevProps.activeInjection === nextProps.activeInjection &&
    prevProps.isConsecutive === nextProps.isConsecutive &&
    prevProps.onPreviewFile === nextProps.onPreviewFile &&
    prevProps.annotationTopicId === nextProps.annotationTopicId &&
    prevProps.onOpenArtifactApp === nextProps.onOpenArtifactApp &&
    (prevProps.artifactV2 === nextProps.artifactV2 || (
      Boolean(prevProps.artifactV2?.enabled) === Boolean(nextProps.artifactV2?.enabled) &&
      prevProps.artifactV2?.appDomain === nextProps.artifactV2?.appDomain &&
      prevProps.artifactV2?.onOpen === nextProps.artifactV2?.onOpen &&
      (prevProps.artifactV2?.apps === nextProps.artifactV2?.apps || !messageMayContainHTTPURL(nextProps.message))
    )) &&
    prevProps.activePreviewFile === nextProps.activePreviewFile &&
    (prevProps.knownArtifacts === nextProps.knownArtifacts || !messageMayContainHTTPURL(nextProps.message)) &&
    (prevProps.imageGallery === nextProps.imageGallery || !messageMayContainImage(nextProps.message)) &&
    prevProps.onOpenImage === nextProps.onOpenImage;
}

function messageMayContainImage(message) {
  if (!message) return false;
  if (message.type === 'image') return true;
  if (Array.isArray(message.content_blocks) && message.content_blocks.length > 0) {
    return message.content_blocks.some((block) => (
      block?.type === 'image'
      || block?.payload?.type === 'image'
      || block?.type === 'file_annotations'
      || Boolean(block?.screenshots?.length)
    ));
  }
  const content = message.content;
  if (content && typeof content === 'object') {
    if (content.type === 'image') return true;
    if (Array.isArray(content.blocks)) return content.blocks.some((block) => block?.type === 'image');
    return false;
  }
  if (typeof content === 'string') {
    return content.includes('"image"') || content.includes('"type":"image"');
  }
  return false;
}

function stringHasHTTPURL(value) {
  return typeof value === 'string' && (value.includes('http://') || value.includes('https://'));
}

function messageMayContainHTTPURL(message) {
  if (!message) return false;
  const content = message.content;
  if (typeof content === 'string' && stringHasHTTPURL(content)) return true;
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') {
      if (stringHasHTTPURL(content.text)) return true;
    } else {
      return true;
    }
  }
  if (Array.isArray(message.content_blocks) && message.content_blocks.length > 0) {
    return message.content_blocks.some((block) => (
      stringHasHTTPURL(block?.text)
      || stringHasHTTPURL(block?.content)
      || stringHasHTTPURL(block?.url)
      || stringHasHTTPURL(block?.payload?.url)
      || stringHasHTTPURL(block?.payload?.text)
    ));
  }
  return false;
}

const ChatMessage = memo(ChatMessageComponent, chatMessagePropsEqual);

export default ChatMessage;

function splitPlainTextParagraphs(text) {
  return text.split(/\r?\n(?:[\t \u3000]*\r?\n)+/)
    .map((paragraph) => paragraph.replace(/^[\t \u3000]+/, ''));
}

function TextContent({ content, chatParts = false, softStream = false, replyArrival, immediateReveal = false, onRevealChange, isGroup, mentionDisplayNames = {}, knownArtifacts = [], onPreviewFile, activePreviewFile, onOpenArtifactApp, artifactV2 = null }) {
  const receivedText = useMemo(() => messageContentText(content), [content]);
  const reveal = useReplyReveal(receivedText, softStream, { arrival: replyArrival, immediate: immediateReveal });
  React.useLayoutEffect(() => { onRevealChange?.(reveal.animate); }, [onRevealChange, reveal.animate]);
  const text = reveal.animate ? reveal.parts.slice(0, reveal.count).join('') : receivedText;
  // Every structural decision below is taken from the whole reply, never from the
  // characters revealed so far.
  //
  // A decision that flips while the reply is still arriving does not adjust the
  // bubble: it swaps one render branch for another, so React unmounts the body and
  // builds a new one — and everything inside starts over. That is the flicker. Two
  // decisions flipped that way: whether the reply is Markdown at all, and whether a
  // published link turns into a card. The card is now matched against the complete
  // text, so it appears once and stays; the Markdown decision likewise no longer
  // depends on how much text has been revealed.
  const matchedArtifacts = useMemo(
    () => findKnownArtifactsInText(receivedText, knownArtifacts),
    [receivedText, knownArtifacts],
  );
  const artifactV2Enabled = Boolean(artifactV2?.enabled);
  const artifactV2AppDomain = artifactV2?.appDomain || '';
  const artifactV2Apps = artifactV2?.apps;
  const onOpenArtifactV2 = artifactV2?.onOpen;
  const matchedArtifactV2Links = useMemo(() => {
    if (!artifactV2Enabled || typeof onOpenArtifactV2 !== 'function') return [];
    const legacyURLs = new Set(matchedArtifacts.map((item) => normalizeArtifactURL(item?.url)).filter(Boolean));
    return findArtifactV2LinksInText(receivedText, {
      appDomain: artifactV2AppDomain,
      apps: artifactV2Apps,
    }).filter((link) => !legacyURLs.has(normalizeArtifactURL(link.url)));
  }, [artifactV2AppDomain, artifactV2Apps, artifactV2Enabled, matchedArtifacts, onOpenArtifactV2, receivedText]);
  const matchedArtifactV2AuthLinks = useMemo(() => {
    if (!artifactV2Enabled) return [];
    return findArtifactV2AuthLinksInText(receivedText);
  }, [artifactV2Enabled, receivedText]);
  // The link is hidden from its first character rather than once it is complete.
  // Waiting for completion made the paragraph shrink by an entire URL in a single
  // tick, which read as the message jumping between "has a link" and "has a card".
  const plainText = useMemo(
    () => removeKnownArtifactURLs(text, matchedArtifacts, { includePartial: reveal.animate }),
    [matchedArtifacts, reveal.animate, text],
  );
  const renderableTable = useMemo(() => hasRenderableTable(receivedText), [receivedText]);
  const plainTextTableLike = useMemo(() => (
    !renderableTable && hasPlainTextTableLikeBlock(receivedText)
  ), [renderableTable, receivedText]);
  const plainTextParagraphs = useMemo(() => (
    // Presentation-only normalization: plain-text paragraphs start flush left.
    // Preserve line breaks and whitespace within each paragraph.
    splitPlainTextParagraphs(plainText)
  ), [plainText]);

  const markdownHtml = useMemo(() => {
    if (plainTextTableLike) return null;
    if (!shouldRenderMarkdown(receivedText, { plainTextTables: true })) return null;
    try {
      // Built from the whole reply so the HTML only changes when the reply itself
      // does, instead of on every revealed character.
      return decorateArtifactMarkdown(
        renderSafeMarkdown(receivedText, { plainTextTables: true, cache: !softStream }),
        matchedArtifacts,
      );
    } catch (e) {
      console.error('Markdown parse error:', e);
      return null;
    }
  }, [matchedArtifacts, plainTextTableLike, receivedText, softStream]);
  const markdownClassName = useMemo(() => (
    renderableTable ? 'oc-markdown oc-markdown-table' : 'oc-markdown'
  ), [renderableTable]);

  if (markdownHtml) {
    return (
      <>
        {/* The markup comes from the whole reply, so it stays the same while the
            reply arrives; only the number of drawn characters grows. Building the
            markup from the revealed prefix instead re-parsed the Markdown on every
            new character, and a half-typed "**" or "[" parses differently from the
            finished text — so the body was replaced, not extended. */}
        <FadingMarkdown html={markdownHtml} enabled={reveal.animate}
          visibleCount={reveal.animate ? reveal.count : null} className={markdownClassName} />
        <ArtifactMessageCards
          artifacts={matchedArtifacts}
          onPreviewFile={onPreviewFile}
          activePreviewFile={activePreviewFile}
          onOpenArtifactApp={onOpenArtifactApp}
        />
        <ArtifactV2MessageLinks links={matchedArtifactV2Links} onOpenArtifactV2={onOpenArtifactV2} />
        <ArtifactV2AuthLinks links={matchedArtifactV2AuthLinks} />
      </>
    );
  }

  if (plainTextTableLike) {
    return (
      <>
        <pre className="oc-plain-text-table">{plainText}</pre>
        <ArtifactMessageCards artifacts={matchedArtifacts} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} onOpenArtifactApp={onOpenArtifactApp} />
        <ArtifactV2MessageLinks links={matchedArtifactV2Links} onOpenArtifactV2={onOpenArtifactV2} />
        <ArtifactV2AuthLinks links={matchedArtifactV2AuthLinks} />
      </>
    );
  }

  const paragraphsClass = chatParts && shortChatParagraphs(receivedText)
    ? 'oc-plain-text-paragraphs tide-chat-parts' : 'oc-plain-text-paragraphs';
  if (isGroup) {
    const renderGroupText = (value, keyPrefix = 'group-text') => (
      value.split(/(@usr\d+)/g).map((part, i) => {
        const uidMatch = part.match(/^@usr(\d+)$/);
        if (!uidMatch) return <FadingText key={`${keyPrefix}-${i}`} text={part} enabled={false} tail={reveal.animate && value.endsWith(part) && plainText.endsWith(value)} />;
        const displayName = mentionDisplayNames[uidMatch[1]];
        return (
          <span key={`${keyPrefix}-${i}`} className="oc-mention" data-mention-uid={uidMatch[1]}>
            @{displayName || `usr${uidMatch[1]}`}
          </span>
        );
      })
    );

    if (plainTextParagraphs.length > 1) {
      return (
        <>
          <div className={paragraphsClass}>
            {plainTextParagraphs.map((paragraph, index) => (
              <p className={`oc-plain-text-paragraph${index === 0 ? ' is-first' : ''}`} key={index}>
                {renderGroupText(paragraph, `group-paragraph-${index}`)}
              </p>
            ))}
          </div>
          <ArtifactMessageCards artifacts={matchedArtifacts} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} onOpenArtifactApp={onOpenArtifactApp} />
          <ArtifactV2MessageLinks links={matchedArtifactV2Links} onOpenArtifactV2={onOpenArtifactV2} />
        <ArtifactV2AuthLinks links={matchedArtifactV2AuthLinks} />
        </>
      );
    }

    return (
      <>
        <span className="oc-plain-text-paragraph is-first" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {renderGroupText(plainTextParagraphs[0])}
        </span>
        <ArtifactMessageCards artifacts={matchedArtifacts} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} onOpenArtifactApp={onOpenArtifactApp} />
        <ArtifactV2MessageLinks links={matchedArtifactV2Links} onOpenArtifactV2={onOpenArtifactV2} />
        <ArtifactV2AuthLinks links={matchedArtifactV2AuthLinks} />
      </>
    );
  }

  if (plainTextParagraphs.length > 1) {
    return (
      <>
        <div className={paragraphsClass}>
          {plainTextParagraphs.map((paragraph, index) => (
            <p className={`oc-plain-text-paragraph${index === 0 ? ' is-first' : ''}`} key={index}><FadingText text={paragraph} enabled={false} tail={reveal.animate && index === plainTextParagraphs.length - 1} /></p>
          ))}
        </div>
        <ArtifactMessageCards artifacts={matchedArtifacts} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} onOpenArtifactApp={onOpenArtifactApp} />
        <ArtifactV2MessageLinks links={matchedArtifactV2Links} onOpenArtifactV2={onOpenArtifactV2} />
        <ArtifactV2AuthLinks links={matchedArtifactV2AuthLinks} />
      </>
    );
  }

  return (
    <>
      <span className="oc-plain-text-paragraph is-first" style={{ whiteSpace: 'pre-wrap' }}><FadingText text={plainTextParagraphs[0]} enabled={false} tail={reveal.animate} /></span>
      <ArtifactMessageCards artifacts={matchedArtifacts} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} onOpenArtifactApp={onOpenArtifactApp} />
      <ArtifactV2MessageLinks links={matchedArtifactV2Links} onOpenArtifactV2={onOpenArtifactV2} />
      <ArtifactV2AuthLinks links={matchedArtifactV2AuthLinks} />
    </>
  );
}

function normalizeArtifactURL(value) {
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'https://app.catsco.cc';
    const parsed = new URL(String(value || ''), base);
    if (!['http:', 'https:'].includes(parsed.protocol)) return '';
    return parsed.toString();
  } catch (e) {
    return '';
  }
}

function extractHTTPURLTokens(text) {
  const value = String(text || '');
  const tokens = [];
  for (const match of value.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const previousCharacter = match.index > 0 ? value[match.index - 1] : '';
    if (/[A-Za-z0-9_]/.test(previousCharacter)) continue;
    const raw = trimURLToken(match[0]);
    const normalizedURL = normalizeArtifactURL(raw);
    if (!raw || !normalizedURL) continue;
    tokens.push({
      raw,
      normalizedURL,
      start: match.index,
      end: match.index + raw.length,
    });
  }
  return tokens;
}

function trimURLToken(value) {
  let token = String(value || '');
  while (/[.,;:!?，。；：！？]$/.test(token)) {
    token = token.slice(0, -1);
  }
  const pairs = { ')': '(', ']': '[', '}': '{' };
  while (pairs[token.at(-1)]) {
    const closing = token.at(-1);
    const opening = pairs[closing];
    const openingCount = token.split(opening).length - 1;
    const closingCount = token.split(closing).length - 1;
    if (closingCount <= openingCount) break;
    token = token.slice(0, -1);
  }
  return token;
}

export function findKnownArtifactsInText(text, knownArtifacts) {
  if (!Array.isArray(knownArtifacts) || !knownArtifacts.length) return [];
  const presentURLs = new Set(extractHTTPURLTokens(text).map((token) => token.normalizedURL));
  if (!presentURLs.size) return [];
  const seen = new Set();
  return knownArtifacts.filter((artifact) => {
    const normalizedURL = normalizeArtifactURL(artifact?.url);
    if (!normalizedURL || seen.has(normalizedURL) || !presentURLs.has(normalizedURL)) return false;
    seen.add(normalizedURL);
    return true;
  });
}

function decorateArtifactMarkdown(html, artifacts) {
  if (!html || !Array.isArray(artifacts) || artifacts.length === 0 || typeof document === 'undefined') return html;
  const knownURLs = new Set(artifacts.map((artifact) => normalizeArtifactURL(artifact.url)).filter(Boolean));
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('a[href]').forEach((anchor) => {
    if (!knownURLs.has(normalizeArtifactURL(anchor.getAttribute('href')))) return;
    anchor.classList.add('oc-artifact-source-link');
    anchor.setAttribute('aria-hidden', 'true');
    anchor.setAttribute('tabindex', '-1');
  });
  const output = template.innerHTML;
  template.innerHTML = '';
  return output;
}

function removeKnownArtifactURLs(text, artifacts, { includePartial = false } = {}) {
  const value = String(text || '');
  const knownURLs = new Set(
    (artifacts || []).map((artifact) => normalizeArtifactURL(artifact?.url)).filter(Boolean),
  );
  // A reply that is still arriving exposes the artifact link one character at a
  // time. Hiding it only once it is complete makes the paragraph shrink by the
  // whole link in a single tick, which is a visible jump and the reason the card
  // seemed to appear and disappear. Hiding the link from its first character
  // keeps the paragraph growing monotonically, which is also what the finished
  // message shows.
  const matches = extractHTTPURLTokens(value).filter((token) => (
    knownURLs.has(token.normalizedURL)
    || (includePartial && [...knownURLs].some((known) => known.startsWith(token.normalizedURL)))
  ));
  if (matches.length === 0) {
    const trimmed = includePartial ? value.replace(/https?:\/\/?$/i, '') : value;
    return trimmed.replace(/[ \t]+(?=\r?$)/gm, '').trimEnd();
  }

  let cursor = 0;
  let result = '';
  for (const match of matches) {
    result += value.slice(cursor, match.start);
    cursor = match.end;
  }
  result += value.slice(cursor);
  return result.replace(/[ \t]+(?=\r?$)/gm, '').trimEnd();
}

export function createCloudArtifactPreviewFile(artifact) {
  const versionedURL = artifactURLForVersion(artifact.url, artifact.publish_version);
  const payload = {
    name: artifact.title || artifact.id || 'Cloud artifact',
    url: versionedURL || artifact.url,
    mime_type: 'text/html',
    artifact_id: artifact.id || artifact.artifact_id || '',
    publish_version: artifact.publish_version || null,
  };
  const agentUID = Number(artifact.agent_uid || artifact.agentUid || artifact.artifact_agent_uid || 0);
  if (Number.isSafeInteger(agentUID) && agentUID > 0) payload.artifact_agent_uid = agentUID;
  trustedArtifactPreviewPayloads.add(payload);
  return payload;
}

// The card subtitle has to describe two kinds of thing. A cloud artifact is a
// stored page; a gateway application is a running service reachable through the
// tunnel, so calling it HTML would be wrong even though its entry point is one.
export function artifactSubtitle(artifact, version = Number(artifact?.publish_version || 0)) {
  const label = artifact?.kind === 'mini_app' ? '小应用' : 'HTML';
  return [label, '云端生成物', version > 0 ? `v${version}` : ''].filter(Boolean).join(' · ');
}

function ArtifactMessageCards({ artifacts, onPreviewFile, activePreviewFile, onOpenArtifactApp }) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) return null;
  return (
    <div className="v3-message-artifact-list">
      {artifacts.map((artifact) => (
        <ArtifactMessageCard
          key={`${artifact.id || artifact.artifact_id || ''}|${artifact.url}`}
          artifact={artifact}
          onPreviewFile={onPreviewFile}
          activePreviewFile={activePreviewFile}
          onOpenArtifactApp={onOpenArtifactApp}
        />
      ))}
    </div>
  );
}

function ArtifactV2MessageLinks({ links, onOpenArtifactV2 }) {
  if (!Array.isArray(links) || links.length === 0 || typeof onOpenArtifactV2 !== 'function') return null;
  return (
    <div className="v3-message-artifact-list v3-message-artifact-v2-list">
      {links.map((link) => (
        <div className="v3-attachment-card v3-artifact-card v3-artifact-v2-card" key={link.url}>
          <button
            className="v3-artifact-main"
            onClick={() => onOpenArtifactV2(link)}
            title={`在侧栏打开: ${link.title}`}
            type="button"
          >
            <div className="v3-attachment-icon"><Globe size={18} strokeWidth={1.5} /></div>
            <div className="v3-attachment-info">
              <span className="v3-attachment-name" title={link.title}>{link.title}</span>
              <span className="v3-attachment-size">{link.hostname}</span>
            </div>
          </button>
          <div className="v3-artifact-actions">
            <button
              className="v3-artifact-action"
              onClick={() => onOpenArtifactV2(link)}
              title="在侧栏打开"
              aria-label={`在侧栏打开 ${link.title}`}
              type="button"
            >
              <Eye size={15} /><span>在侧栏打开</span>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function ArtifactV2AuthLinks({ links }) {
  if (!Array.isArray(links) || links.length === 0) return null;
  return (
    <div className="v3-message-artifact-list v3-message-artifact-v2-auth-list">
      {links.map((link) => (
        <div className="v3-attachment-card v3-artifact-card v3-artifact-v2-card v3-artifact-v2-auth-card" key={link.url}>
          <a
            className="v3-artifact-main"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            title={`前往授权（核对码 ${link.code}）`}
          >
            <div className="v3-attachment-icon"><KeyRound size={18} strokeWidth={1.5} /></div>
            <div className="v3-attachment-info">
              <span className="v3-attachment-name">Artifact 平台设备授权</span>
              <span className="v3-attachment-size">{`核对码 ${link.code} · ${link.hostname}`}</span>
            </div>
          </a>
          <div className="v3-artifact-actions">
            <a
              className="v3-artifact-action"
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              title="前往授权"
              aria-label={`前往授权 核对码 ${link.code}`}
            >
              <ExternalLink size={15} /><span>前往授权</span>
            </a>
          </div>
        </div>
      ))}
    </div>
  );
}

function ArtifactMessageCard({ artifact, onPreviewFile, activePreviewFile, onOpenArtifactApp }) {
  const payload = createCloudArtifactPreviewFile(artifact);
  const descriptor = previewFileDescriptor(payload);
  const activeKey = activePreviewFile ? previewFileDescriptor(activePreviewFile)?.key : '';
  const isActive = descriptor?.canPreview && descriptor.key === activeKey;
  const version = Number(artifact.publish_version || 0);
  const subtitle = artifactSubtitle(artifact, version);
  // A gateway application is opened the same way here as from the sidebar's
  // application list: through the hosted viewer, which carries the conversation
  // and the visitor's identity. Falling back to the generic file preview would
  // drop both, and is also what made "open in a new page" fail.
  //
  // The viewer addresses an application by its owning bot, so an entry without
  // one cannot be opened that way. Such an entry keeps the preview path rather
  // than offering a button that silently does nothing.
  const isGatewayApp = artifact?.kind === 'mini_app'
    && typeof onOpenArtifactApp === 'function'
    && Number(artifact?.agent_uid || artifact?.agentUid || 0) > 0;
  const openArtifact = () => {
    if (isGatewayApp) {
      onOpenArtifactApp(artifact);
      return;
    }
    if (descriptor?.canPreview) onPreviewFile?.(payload);
  };
  // The handoff carries this conversation's topic and the application's owner, so
  // the tab it opens joins the same session rather than starting as a guest.
  const openArtifactInNewPage = () => {
    if (isGatewayApp) {
      onOpenArtifactApp(artifact, { newPage: true });
      return;
    }
    if (descriptor?.canPreview) onPreviewFile?.(payload);
  };
  const canOpen = isGatewayApp || Boolean(descriptor?.canPreview);
  return (
    <div className={`v3-attachment-card v3-artifact-card cloud-static${isActive ? ' active' : ''}`}>
      <button className="v3-artifact-main" disabled={!canOpen} onClick={openArtifact} title="预览生成物" type="button">
        <div className="v3-attachment-icon"><FileCode2 size={18} strokeWidth={1.5} /></div>
        <div className="v3-attachment-info">
          <span className="v3-attachment-name" title={payload.name}>{payload.name}</span>
          <span className="v3-attachment-size">{subtitle}</span>
        </div>
      </button>
      <div className="v3-artifact-actions">
        <button className="v3-artifact-action" disabled={!canOpen} onClick={openArtifact} title="预览" type="button">
          <Eye size={15} /><span>预览</span>
        </button>
        {isGatewayApp && (
          <button
            className="v3-artifact-action"
            onClick={openArtifactInNewPage}
            title="在新页面打开"
            aria-label={`在新页面打开 ${payload.name}`}
            type="button"
          >
            <ExternalLink size={15} /><span>新页面</span>
          </button>
        )}
        {isGatewayApp && (
          <button
            className="v3-artifact-action"
            onClick={() => {
              // Share the gateway's public address, not the viewer URL: the
              // viewer URL carries this conversation, so a recipient cannot
              // open it. The gateway address needs no identity, unless the
              // application is private - then the gateway asks for its owner
              // and the copied link only works for the sender.
              const shareURL = gatewayApplicationShareURL(artifact);
              if (shareURL) void sharePreviewLink({ url: shareURL, name: payload.name || '应用' });
            }}
            title={artifact?.visibility === 'private'
              ? '复制分享链接（私有应用，只有你自己能打开）'
              : '复制分享链接（对方无需账号即可打开）'}
            aria-label={`复制 ${payload.name} 的分享链接`}
            type="button"
          >
            <Share2 size={15} /><span>分享</span>
          </button>
        )}
      </div>
    </div>
  );
}

function RichContent({ content, agentReply, onPreviewFile, activePreviewFile, imageGallery = null, onOpenImage, imageId = '' }) {
  switch (content.type) {
    case 'image':
      return (
        <ImageContent
          payload={content.payload}
          imageGallery={imageGallery}
          onOpenImage={onOpenImage}
          imageId={imageId}
          onPreviewFile={onPreviewFile}
        />
      );
    case 'file':
    case 'audio':
    case 'voice':
      return <FileContent payload={content.payload} agentReply={agentReply && content.type === 'file'}
        onPreviewFile={onPreviewFile ? (payload, _type, startAnnotation) => onPreviewFile(payload, content.type, startAnnotation) : undefined}
        activePreviewFile={activePreviewFile} />;
    case 'link_preview':
      return <LinkPreviewContent payload={content.payload} />;
    case 'card':
      return <CardContent payload={content.payload} />;
    default:
      return <TextContent content={content.payload?.text || JSON.stringify(content)} />;
  }
}

function ChatImageThumbnail({ src, payload, evidenceLabel }) {
  const image = useRef(null);
  const [state, setState] = useState('pending');
  React.useLayoutEffect(() => {
    if (image.current?.complete && image.current.naturalWidth) setState('cached');
  }, []);
  if (state === 'error') return <span className="cc-chat-image-error">图片加载失败</span>;
  const { width, height } = payload;
  const ratio = Number.isFinite(width / height) && width > 0 && height > 0 ? width / height : 1.5;
  return (
    <img ref={image} src={src} alt={evidenceLabel ? '' : payload.name || 'image'} decoding="async" loading="lazy"
      className="oc-rich-image-thumb" data-load={state}
      style={!evidenceLabel && state === 'pending' ? { aspectRatio: ratio, width: `min(${Math.min(240, 240 * ratio)}px, 70vw)` } : undefined}
      onLoad={() => setState(previous => previous === 'cached' ? previous : 'ready')}
      onError={() => setState('error')}
      draggable={canDragChatAttachment({ type: 'image', payload })}
      onDragStart={event => writeChatAttachmentDrag(event.dataTransfer, { type: 'image', payload })}
      onDragEnd={clearChatAttachmentDrag} />
  );
}

function ImageContent({ payload, imageGallery = null, onOpenImage, imageId = '', onPreviewFile, evidenceLabel, evidencePrefix = '', alternates = [] }) {
  // The conversation gallery already includes both shots. Standalone previews
  // only receive the thumbnail, so let them open its paired screenshot too.
  const [previewIndex, setPreviewIndex] = useState(-1);
  const expanded = previewIndex >= 0;
  const active = previewIndex > 0 ? alternates[previewIndex - 1]?.payload || payload : payload;
  const previewRef = useRef(null);
  const triggerRef = useRef(null);
  const closeButtonRef = useRef(null);
  const src = payload?.url || payload?.thumbnail;
  const resolvedSrc = resolveMediaURL(payload?.url || src);
  const thumbnail = evidenceLabel ? resolveMediaURL(payload.thumbnail || src) : resolvedSrc;
  const previewSrc = active === payload ? resolvedSrc : resolveMediaURL(active.url || active.thumbnail);
  const downloadURL = downloadableMediaURL(previewSrc);

  useEffect(() => {
    if (!expanded) return undefined;

    closeButtonRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPreviewIndex(-1);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(previewRef.current?.querySelectorAll(FOCUSABLE_SELECTOR) || []);
      const firstFocusable = focusable[0];
      const lastFocusable = focusable[focusable.length - 1];
      if (!firstFocusable || !lastFocusable) {
        event.preventDefault();
        return;
      }
      const focusIsOutsidePreview = !previewRef.current?.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === firstFocusable || focusIsOutsidePreview)) {
        event.preventDefault();
        lastFocusable.focus();
      } else if (!event.shiftKey && (document.activeElement === lastFocusable || focusIsOutsidePreview)) {
        event.preventDefault();
        firstFocusable.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (triggerRef.current?.isConnected) triggerRef.current.focus({ preventScroll: true });
    };
  }, [expanded]);

  if (!payload) return null;

  const galleryMode = Array.isArray(imageGallery) && imageGallery.length > 0 && typeof onOpenImage === 'function';
  const openPreview = () => {
    if (galleryMode) {
      const matchingItem = imageGallery.find((item) => item?.id === imageId)
        || imageGallery.find((item) => payload?.url && item?.payload?.url === payload.url)
        || imageGallery.find((item) => (
          payload?.thumbnail && item?.payload?.thumbnail === payload.thumbnail
        ));
      onOpenImage(matchingItem?.id || imageId || '', triggerRef.current, payload);
      return;
    }
    setPreviewIndex(0);
  };
  const annotateAction = onPreviewFile && payload.url ? (
    <button className="v3-file-annotate-action oc-rich-image-annotate" type="button"
      aria-label={`批注图片 ${payload.name || ''}`.trim()}
      onClick={(event) => { event.stopPropagation(); onPreviewFile(payload, 'image', true); }}>
      <Pencil size={14} aria-hidden="true" /><span>批注</span>
    </button>
  ) : null;

  const preview = expanded ? createPortal(
    <div
      aria-label={`图片预览 ${active.name || ''}`.trim()}
      aria-modal="true"
      className="oc-modal-overlay oc-rich-image-preview"
      onClick={() => setPreviewIndex(-1)}
      ref={previewRef}
      role="dialog"
    >
      <button
        aria-label="关闭图片预览"
        className="oc-rich-media-preview-close oc-rich-image-preview-close"
        onClick={() => setPreviewIndex(-1)}
        ref={closeButtonRef}
        type="button"
      >
        <X size={20} />
      </button>
      <PwaDownloadLink
        aria-label={`下载图片 ${active.name || ''}`.trim()}
        className="oc-rich-media-preview-download"
        download={active.name || true}
        href={downloadURL || undefined}
        onClick={(event) => event.stopPropagation()}
        rel="noopener noreferrer"
        target="_blank"
        title="下载图片"
      >
        <Download size={20} />
      </PwaDownloadLink>
      {alternates.length > 0 && (
        <button type="button" className="v3-annotation-preview-switch" onClick={event => {
          event.stopPropagation();
          setPreviewIndex(index => (index + 1) % (alternates.length + 1));
        }}>
          {previewIndex < alternates.length ? '查看完整截图' : '返回选区截图'}
        </button>
      )}
      <img
        src={previewSrc}
        alt={active.name ? `${active.name} preview` : 'image preview'}
        className="oc-rich-image-preview-media"
        onClick={(event) => event.stopPropagation()}
      />
    </div>,
    document.body,
  ) : null;
  return (
    <div className={evidenceLabel ? 'v3-file-annotation-evidence-item' : 'oc-rich-image oc-rich-image-attachment'}>
      <button
        aria-label={evidenceLabel ? `预览${evidencePrefix}${evidenceLabel}` : `预览图片 ${payload.name || ''}`.trim()}
        className={evidenceLabel ? 'v3-file-annotation-evidence-button' : 'oc-rich-image-trigger'}
        data-gallery-item-id={galleryMode ? imageId : undefined}
        onClick={openPreview}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          openPreview();
        }}
        ref={triggerRef}
        type="button"
      >
        <ChatImageThumbnail key={thumbnail} src={thumbnail} payload={payload} evidenceLabel={evidenceLabel} />
        {evidenceLabel && <span>{evidenceLabel}</span>}
      </button>
      {annotateAction}
      {preview}
    </div>
  );
}

function fileExtension(payload) {
  const name = String(payload?.name || payload?.url || '').split(/[?#]/, 1)[0];
  const raw = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  return raw ? raw.toUpperCase() : 'FILE';
}

function fileMimeType(payload) {
  return String(payload?.mime_type || payload?.mime || payload?.content_type || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase();
}

const INLINE_VIDEO_EXTENSIONS = new Set(['MP4', 'WEBM', 'OGV', 'M4V', 'MOV']);
const INLINE_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/x-m4v',
  'video/quicktime',
]);

const INLINE_AUDIO_EXTENSIONS = new Set(['MP3', 'OGG', 'WAV']);
const INLINE_AUDIO_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
]);

function isInlineVideoFile(payload, ext = fileExtension(payload)) {
  return INLINE_VIDEO_EXTENSIONS.has(ext) || INLINE_VIDEO_MIME_TYPES.has(fileMimeType(payload));
}

function isInlineAudioFile(payload, ext = fileExtension(payload)) {
  // A concrete extension is authoritative. This prevents an upstream MIME
  // mislabel, such as .opus reported as audio/ogg, from turning an unsupported
  // voice attachment into a broken native player. MIME remains useful only for
  // legacy payloads with no usable file extension.
  if (fileMimeType(payload) === 'audio/opus') return false;
  return INLINE_AUDIO_EXTENSIONS.has(ext)
    || (ext === 'FILE' && INLINE_AUDIO_MIME_TYPES.has(fileMimeType(payload)));
}

function isImageFile(payload, ext = fileExtension(payload)) {
  const type = String(payload?.type || '').trim().toLowerCase();
  const mime = fileMimeType(payload);
  const url = String(payload?.url || '').split(/[?#]/, 1)[0];
  return type === 'image'
    || mime.startsWith('image/')
    || IMAGE_FILE_EXTENSIONS.has(ext)
    || /\/uploads\/images\//.test(url);
}

function isHtmlFile(payload, ext = fileExtension(payload)) {
  const mime = fileMimeType(payload);
  return HTML_FILE_EXTENSIONS.has(ext) || mime === 'text/html' || mime === 'application/xhtml+xml';
}

function isMarkdownFile(payload, ext = fileExtension(payload)) {
  const mime = fileMimeType(payload);
  return ext === 'MD' || mime === 'text/markdown' || mime === 'text/x-markdown';
}

function isPdfFile(payload, ext = fileExtension(payload)) {
  return ext === 'PDF' || fileMimeType(payload) === 'application/pdf';
}

function isCsvFile(payload, ext = fileExtension(payload)) {
  const mime = fileMimeType(payload);
  return ext === 'CSV' || mime === 'text/csv' || mime === 'application/csv';
}

function isXlsxFile(payload, ext = fileExtension(payload)) {
  return ext === 'XLSX' || fileMimeType(payload) === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

function isSpreadsheetFile(payload, ext = fileExtension(payload)) {
  return SPREADSHEET_FILE_EXTENSIONS.has(ext) || SPREADSHEET_MIME_TYPES.has(fileMimeType(payload));
}

function isSpreadsheetPreviewFile(payload, ext = fileExtension(payload)) {
  return isCsvFile(payload, ext) || isXlsxFile(payload, ext);
}

function isDocxFile(payload, ext = fileExtension(payload)) {
  const mime = fileMimeType(payload);
  return ext === 'DOCX' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
}

function isPptxFile(payload, ext = fileExtension(payload)) {
  const mime = fileMimeType(payload);
  return OFFICE_SLIDE_EXTENSIONS.has(ext) ||
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
}

function isOfficePreviewFile(payload, ext = fileExtension(payload)) {
  return isPptxFile(payload, ext) || isDocxFile(payload, ext);
}

function isPreviewableFile(payload, ext = fileExtension(payload)) {
  const mime = fileMimeType(payload);
  if (isImageFile(payload, ext) || isInlineVideoFile(payload, ext)) return true;
  if (isSpreadsheetPreviewFile(payload, ext)) return true;
  if (isOfficePreviewFile(payload, ext)) return true;
  if (PREVIEW_FILE_EXTENSIONS.has(ext) || isPdfFile(payload, ext)) return true;
  return mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml';
}

function artifactMeta(payload, ext = fileExtension(payload)) {
  if (isImageFile(payload, ext)) {
    return {
      label: '图片',
      className: 'image',
      subtitle: '图片文件',
    };
  }
  if (isInlineVideoFile(payload, ext)) {
    return { label: '视频', className: 'video', subtitle: '视频文件' };
  }
  if (isHtmlFile(payload, ext)) {
    return {
      label: 'HTML',
      className: 'report',
      subtitle: '可预览的工作流产物',
    };
  }
  if (isPdfFile(payload, ext)) {
    return {
      label: 'PDF',
      className: 'report',
      subtitle: '报告文件',
    };
  }
  if (isPptxFile(payload, ext)) {
    return {
      label: 'PPT',
      className: 'report',
      subtitle: '可预览与编辑的演示文稿',
    };
  }
  if (isDocxFile(payload, ext)) {
    return {
      label: 'Word',
      className: 'document',
      subtitle: '可预览与编辑的文档',
    };
  }
  if (isSpreadsheetFile(payload, ext)) {
    return {
      label: isCsvFile(payload, ext) ? 'CSV' : 'Excel',
      className: 'dataset',
      subtitle: isSpreadsheetPreviewFile(payload, ext) ? '可预览的表格数据' : '可下载的表格文件',
    };
  }
  if (isMarkdownFile(payload, ext)) {
    return {
      label: 'Markdown',
      className: 'document',
      subtitle: '文档产物',
    };
  }
  return {
    label: ext,
    className: 'document',
    subtitle: '文件',
  };
}

export function fetchableMediaURL(url) {
  if (!url) return '';
  try {
    const urlObj = new URL(url, window.location.origin);
    return urlObj.pathname + urlObj.search;
  } catch (e) {
    return url;
  }
}

function isTrustedPreviewURL(url) {
  if (!url) return false;
  try {
    const urlObj = new URL(url, window.location.origin);
    const mediaOrigin = new URL(resolveMediaURL('/uploads/'), window.location.origin).origin;
    const host = window.location.hostname;
    const isLocalDev = host === 'localhost' || host === '127.0.0.1';
    const trustedOrigin = (
      urlObj.origin === window.location.origin ||
      urlObj.origin === mediaOrigin ||
      (isLocalDev && (urlObj.hostname === 'catsco.cc' || urlObj.hostname.endsWith('.catsco.cc')))
    );
    const trustedPath = /^\/uploads\/(files|images|feedback)\//.test(urlObj.pathname) ||
      (isLocalDev && urlObj.pathname.startsWith('/demo-artifacts/'));
    return trustedOrigin && trustedPath;
  } catch (e) {
    return String(url).startsWith('/uploads/') || String(url).startsWith('/demo-artifacts/');
  }
}

function isSameOriginURL(url) {
  if (!url || typeof window === 'undefined' || !window.location?.origin) return false;
  try {
    return new URL(url, window.location.origin).origin === window.location.origin;
  } catch (e) {
    return false;
  }
}

// Safari's embedded PDF viewer renders inside the iframe without any zoom
// controls and ignores #zoom= fragment parameters, so PDF previews fall back
// to the pdf.js reader there. Chromium/Firefox keep their native viewers.
export function isWebKitPdfPreview() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /AppleWebKit/.test(ua) && /Safari/.test(ua)
    && !/(Chrome|Chromium|Edg|OPR|OPiOS|CriOS|FxiOS|Firefox|SamsungBrowser)/.test(ua);
}

function fitPdfPreviewURL(url) {
  const [fileURL, fragment] = url.split('#', 2);
  const controls = new URLSearchParams(fragment);
  controls.delete('zoom');
  controls.delete('view');
  if (typeof navigator !== 'undefined' && /Firefox\//.test(navigator.userAgent)) {
    controls.set('zoom', 'page-fit');
  } else {
    controls.set('view', 'Fit');
  }
  return `${fileURL}#${controls}`;
}

export function previewFileDescriptor(payload) {
  if (!payload) return null;
  const ext = fileExtension(payload);
  const isHtml = isHtmlFile(payload, ext);
  // 托管 Artifact 预览依赖同源 frame bridge（上下文快照 / 结果回写），
  // 这类页面保持源站 origin；其余 /uploads 资源走媒体域（CDN）加速。
  // 仅当解析后仍是同源 URL 时保持（protocol-relative 等外部形态除外）。
  const prefersManagedArtifactOrigin = (() => {
    if (!isHtml || !trustedArtifactPreviewPayloads.has(payload)) return false;
    const raw = String(payload.url || '');
    if (!raw) return false;
    try {
      return new URL(raw, window.location.origin).origin === window.location.origin;
    } catch {
      return false;
    }
  })();
  const url = prefersManagedArtifactOrigin
    ? new URL(payload.url, window.location.origin).toString()
    : resolveMediaURL(payload.url);
  const meta = artifactMeta(payload, ext);
  const isPdf = isPdfFile(payload, ext);
  const isImage = isImageFile(payload, ext);
  const isVideo = isInlineVideoFile(payload, ext);
  const isMarkdown = isMarkdownFile(payload, ext);
  const isSpreadsheet = isSpreadsheetPreviewFile(payload, ext);
  const isManagedRemoteArtifact = trustedArtifactPreviewPayloads.has(payload)
    && isHtml
    && Boolean(normalizeArtifactURL(url));
  const isSameOriginRemoteArtifact = isManagedRemoteArtifact && isSameOriginURL(url);
  // Managed Artifacts should use the side preview regardless of origin. Keep
  // same-origin pages on an opaque sandbox; the bridge uses a transferred
  // MessagePort so a later navigation cannot receive result payloads.
  const isRemoteArtifact = isManagedRemoteArtifact;
  const spreadsheetKind = isCsvFile(payload, ext) ? 'csv' : isXlsxFile(payload, ext) ? 'xlsx' : '';
  // Office documents render through the office canvas. `officeFamily` selects the
  // parser; nothing else in the preview path needs to know which one it is.
  const isOffice = isOfficePreviewFile(payload, ext);
  const officeFamily = isPptxFile(payload, ext) ? 'pptx' : (isDocxFile(payload, ext) ? 'docx' : '');
  const canPreview = isManagedRemoteArtifact
    ? true
    : isPreviewableFile(payload, ext) && isTrustedPreviewURL(url);
  return {
    payload,
    url,
    ext,
    meta,
    isPdf,
    isImage,
    isVideo,
    isHtml,
    isMarkdown,
    isSpreadsheet,
    isOffice,
    officeFamily,
    isRemoteArtifact,
    isSameOriginRemoteArtifact,
    spreadsheetKind,
    canPreview,
    downloadURL: downloadableMediaURL(url),
    sizeStr: payload.size ? formatFileSize(payload.size) : '',
    key: `${url}|${payload.name || ''}|${payload.size || ''}`,
  };
}

function describeVersion(file) {
  if (!file?.url || file.artifact_id) return null;
  const preview = previewFileDescriptor(file);
  if (!preview?.canPreview || preview.isRemoteArtifact || preview.isPdf || preview.isVideo || preview.isSpreadsheet) return null;
  const src = fetchableMediaURL(preview.url);
  if (!/^\/uploads\/(images|files)\/[^/]+$/.test(src.split('?')[0])) return null;
  const kind = preview.isImage ? 'image' : preview.isHtml ? 'html' : preview.officeFamily || 'text';
  return { kind, src };
}

export function FileVersionAction({ file, messages, topic, loadedText, onAddDraft, item, items }) {
  const model = useMemo(() => item ? galleryComparison(item, items, topic, describeVersion)
    : fileComparison(file, messages, topic, describeVersion), [file, messages, topic, item, items]);
  return model && <FileVersionCompare key={model.current.key} model={model} gallery={Boolean(item)}
    loadedText={loadedText} onAddDraft={onAddDraft} />;
}

function spreadsheetPreviewTooLargeMessage() {
  return `表格文件较大，当前最多预览 ${formatFileSize(SPREADSHEET_PREVIEW_MAX_BYTES)}，请下载后查看。`;
}

function VideoContent({ payload, onPreviewFile, activePreviewFile }) {
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [shareState, setShareState] = useState('idle');
  const [shareNotice, setShareNotice] = useState('');
  const previewRef = useRef(null);
  const triggerRef = useRef(null);
  const closeButtonRef = useRef(null);
  const fallbackActionRef = useRef(null);
  const shouldFocusFallbackRef = useRef(false);
  const shareResetTimerRef = useRef(null);
  const shareRequestRef = useRef(0);
  const src = resolveMediaURL(payload?.url);
  const downloadURL = downloadableMediaURL(src);

  useEffect(() => {
    setPlaybackFailed(false);
    setPreviewOpen(false);
    shareRequestRef.current += 1;
    setShareState('idle');
    setShareNotice('');
    if (shareResetTimerRef.current) {
      window.clearTimeout(shareResetTimerRef.current);
      shareResetTimerRef.current = null;
    }
  }, [src]);

  useEffect(() => () => {
    shareRequestRef.current += 1;
    if (shareResetTimerRef.current) window.clearTimeout(shareResetTimerRef.current);
  }, []);

  useEffect(() => {
    if (!previewOpen || playbackFailed) return undefined;

    closeButtonRef.current?.focus({ preventScroll: true });
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPreviewOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(previewRef.current?.querySelectorAll(FOCUSABLE_SELECTOR) || []);
      const firstFocusable = focusable[0];
      const lastFocusable = focusable[focusable.length - 1];
      if (!firstFocusable || !lastFocusable) {
        event.preventDefault();
        return;
      }
      const focusIsOutsidePreview = !previewRef.current?.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === firstFocusable || focusIsOutsidePreview)) {
        event.preventDefault();
        lastFocusable.focus();
      } else if (!event.shiftKey && (document.activeElement === lastFocusable || focusIsOutsidePreview)) {
        event.preventDefault();
        firstFocusable.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (triggerRef.current?.isConnected) triggerRef.current.focus({ preventScroll: true });
    };
  }, [playbackFailed, previewOpen]);

  useEffect(() => {
    if (!playbackFailed || !shouldFocusFallbackRef.current) return;
    fallbackActionRef.current?.focus({ preventScroll: true });
    shouldFocusFallbackRef.current = false;
  }, [playbackFailed]);

  const handlePlaybackError = () => {
    const activeElement = document.activeElement;
    shouldFocusFallbackRef.current = triggerRef.current === activeElement
      || Boolean(previewRef.current?.contains(activeElement));
    setPreviewOpen(false);
    setPlaybackFailed(true);
  };

  const handleShare = async () => {
    if (!src || shareState === 'pending') return;
    const requestID = shareRequestRef.current + 1;
    shareRequestRef.current = requestID;
    setShareState('pending');
    setShareNotice('');
    if (shareResetTimerRef.current) {
      window.clearTimeout(shareResetTimerRef.current);
      shareResetTimerRef.current = null;
    }

    let result;
    try {
      result = await sharePreviewLink({ url: src, name: payload?.name || '视频' });
    } catch {
      result = { status: 'error' };
    }
    if (requestID !== shareRequestRef.current) return;

    if (result.status === 'cancelled' || result.status === 'shared') {
      setShareState('idle');
      return;
    }
    if (result.status === 'copied') {
      setShareState('copied');
      setShareNotice(`${payload?.name || '视频'} 分享链接已复制。`);
      shareResetTimerRef.current = window.setTimeout(() => {
        if (requestID !== shareRequestRef.current) return;
        shareResetTimerRef.current = null;
        setShareState('idle');
        setShareNotice('');
      }, 2200);
      return;
    }

    setShareState('error');
    setShareNotice('暂时无法分享，请使用“下载视频”后从浏览器分享。');
  };

  const thumbVideoRef = useRef(null);
  const modalVideoRef = useRef(null);

  useEffect(() => {
    const thumbVideo = thumbVideoRef.current;
    return () => {
      releaseMediaElement(thumbVideo);
    };
  }, [playbackFailed, src]);

  useEffect(() => {
    if (!previewOpen) return undefined;
    const modalVideo = modalVideoRef.current;
    return () => {
      releaseMediaElement(modalVideo);
    };
  }, [previewOpen, src]);

  if (!payload || !src || playbackFailed) {
    return (
      <div className="oc-rich-video-fallback">
        {playbackFailed && (
          <span className="oc-visually-hidden" role="status">
            视频无法播放，已显示下载选项。
          </span>
        )}
        <FileContent
          actionRef={fallbackActionRef}
          activePreviewFile={activePreviewFile}
          inlineMedia={false}
          onPreviewFile={onPreviewFile}
          payload={payload}
        />
      </div>
    );
  }

  return (
    <div className="oc-rich-image oc-rich-video">
      <button
        aria-label={`预览视频 ${payload.name || ''}`.trim()}
        className="oc-rich-video-trigger"
        onClick={() => setPreviewOpen(true)}
        ref={triggerRef}
        type="button"
      >
        <video
          aria-hidden="true"
          className="oc-rich-video-thumb"
          muted
          onError={handlePlaybackError}
          playsInline
          preload="metadata"
          ref={thumbVideoRef}
          src={src}
        />
        <span className="oc-rich-video-play" aria-hidden="true">
          <Play fill="currentColor" size={20} />
        </span>
      </button>
      {onPreviewFile && (
        <button className="v3-artifact-action v3-file-annotate-action" type="button"
          aria-label={`批注视频 ${payload.name || ''}`.trim()}
          onClick={(event) => { event.stopPropagation(); onPreviewFile(payload, 'file', true); }}>
          <Pencil size={15} /><span>批注</span>
        </button>
      )}
      {previewOpen && (
        <div
          aria-label={`视频预览 ${payload.name || ''}`.trim()}
          aria-modal="true"
          className="oc-modal-overlay oc-rich-video-preview"
          onClick={() => setPreviewOpen(false)}
          ref={previewRef}
          role="dialog"
        >
          <button
            aria-label="关闭视频预览"
            className="oc-rich-media-preview-close oc-rich-video-preview-close"
            onClick={() => setPreviewOpen(false)}
            ref={closeButtonRef}
            type="button"
          >
            <X size={20} />
          </button>
          <PwaDownloadLink
            aria-label={`下载视频 ${payload.name || ''}`.trim()}
            className="oc-rich-media-preview-download"
            download={payload.name || true}
            href={downloadURL || undefined}
            onClick={(event) => event.stopPropagation()}
            rel="noopener noreferrer"
            target="_blank"
            title="下载视频"
          >
            <Download size={20} />
          </PwaDownloadLink>
          <button
            aria-label={shareState === 'copied' ? '已复制视频分享链接' : shareState === 'error' ? '重试分享视频' : '分享视频'}
            aria-busy={shareState === 'pending' || undefined}
            className={`oc-rich-media-preview-share${shareState === 'copied' ? ' is-success' : ''}${shareState === 'error' ? ' is-error' : ''}`}
            disabled={shareState === 'pending'}
            onClick={(event) => {
              event.stopPropagation();
              void handleShare();
            }}
            title={shareState === 'copied' ? '已复制视频分享链接' : shareState === 'error' ? '重试分享视频' : '分享视频'}
            type="button"
          >
            {shareState === 'copied' ? <CheckCircle2 size={20} /> : <Share2 size={20} />}
          </button>
          {shareNotice && <span className="oc-visually-hidden" role="status" aria-live="polite">{shareNotice}</span>}
          <video
            aria-label={payload.name || '视频'}
            autoPlay
            className="oc-rich-video-player"
            controls
            onClick={(event) => event.stopPropagation()}
            onError={handlePlaybackError}
            playsInline
            preload="metadata"
            ref={modalVideoRef}
            src={src}
            tabIndex={0}
          >
            您的浏览器暂不支持视频播放。
          </video>
        </div>
      )}
    </div>
  );
}

function AudioContent({ payload, onPreviewFile, activePreviewFile }) {
  const [playbackFailed, setPlaybackFailed] = useState(false);
  const fallbackActionRef = useRef(null);
  const shouldFocusFallbackRef = useRef(false);
  const src = resolveMediaURL(payload?.url);
  const downloadURL = downloadableMediaURL(src);
  const sizeStr = payload?.size ? formatFileSize(payload.size) : '';

  useEffect(() => {
    setPlaybackFailed(false);
  }, [src]);

  useEffect(() => {
    if (!playbackFailed || !shouldFocusFallbackRef.current) return;
    fallbackActionRef.current?.focus({ preventScroll: true });
    shouldFocusFallbackRef.current = false;
  }, [playbackFailed]);

  const handlePlaybackError = () => {
    shouldFocusFallbackRef.current = document.activeElement instanceof HTMLElement
      && document.activeElement.matches('audio, audio *');
    setPlaybackFailed(true);
  };

  const audioRef = useRef(null);

  useEffect(() => {
    const audioElement = audioRef.current;
    return () => {
      releaseMediaElement(audioElement);
    };
  }, [playbackFailed, src]);

  if (!payload || !src || playbackFailed) {
    return (
      <div className="oc-rich-audio-fallback">
        {playbackFailed && (
          <span className="oc-visually-hidden" role="status">
            音频无法播放，已显示下载选项。
          </span>
        )}
        <FileContent
          actionRef={fallbackActionRef}
          activePreviewFile={activePreviewFile}
          inlineMedia={false}
          onPreviewFile={onPreviewFile}
          payload={payload}
        />
      </div>
    );
  }

  return (
    <div className="oc-rich-audio">
      <div className="oc-rich-audio-header">
        <span className="oc-rich-audio-icon" aria-hidden="true"><Volume2 size={17} /></span>
        <span className="oc-rich-audio-name" title={payload.name || '语音消息'}>{payload.name || '语音消息'}</span>
        {sizeStr && <span className="oc-rich-audio-size">{sizeStr}</span>}
      </div>
      <audio
        aria-label={`播放音频 ${payload.name || ''}`.trim()}
        className="oc-rich-audio-player"
        controls
        controlsList="nodownload"
        onError={handlePlaybackError}
        preload="metadata"
        ref={audioRef}
        src={src}
      >
        您的浏览器暂不支持音频播放。
      </audio>
      <PwaDownloadLink
        className="oc-rich-audio-download"
        download={payload.name || true}
        href={downloadURL || undefined}
        rel="noopener noreferrer"
        target="_blank"
        title="下载音频"
      >
        <Download size={15} />
        <span>下载</span>
      </PwaDownloadLink>
    </div>
  );
}

function AgentFileThumbnail({ descriptor, thumbnail, cacheKey }) {
  const { surface, image, preview, needsPreview, onImageError } = useFileThumbnail({
    descriptor, thumbnail, cacheKey, showFilePreview: true,
  });
  const [state, setState] = useState(preview ? 'cached' : 'pending');
  const source = image || preview;
  const fallback = state === 'error' || (!source && !needsPreview && Boolean(descriptor.url));
  return (
    <span ref={surface} className="cc-agent-file-thumbnail" aria-hidden="true"
      data-load={fallback ? 'error' : state}>
      <FileText size={18} strokeWidth={1.5} />
      {source && !fallback && <img loading="lazy" decoding="async" alt="" draggable={false}
        referrerPolicy="no-referrer" src={source}
        onLoad={() => setState(previous => previous === 'cached' ? previous : 'ready')}
        onError={() => image ? onImageError() : setState('error')} />}
    </span>
  );
}

function FileContent({ payload, agentReply, onPreviewFile, activePreviewFile, inlineMedia = true, actionRef = null }) {
  if (inlineMedia && payload && isInlineVideoFile(payload)) {
    return <VideoContent payload={payload} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} />;
  }
  if (inlineMedia && payload && isInlineAudioFile(payload)) {
    return <AudioContent payload={payload} onPreviewFile={onPreviewFile} activePreviewFile={activePreviewFile} />;
  }
  if (!payload) return null;
  const descriptor = previewFileDescriptor(payload);
  const { url, ext, canPreview, downloadURL, meta, sizeStr, key } = descriptor;
  const showThumbnail = agentReply && !descriptor.isRemoteArtifact && (canPreview || (!url && isPreviewableFile(payload, ext)));
  const thumbnail = showThumbnail && typeof payload.thumbnail === 'string' && isTrustedPreviewURL(payload.thumbnail)
    ? resolveMediaURL(payload.thumbnail) : '';
  const thumbnailKey = showThumbnail && JSON.stringify(['chat', key, payload.file_key, payload.updated_at, thumbnail]);
  const activeKey = activePreviewFile ? previewFileDescriptor(activePreviewFile)?.key : '';
  const isActive = canPreview && activeKey === key;
  const subtitle = [meta.label, sizeStr].filter(Boolean).join(' · ');
  const openFile = () => {
    if (canPreview && onPreviewFile) onPreviewFile(payload);
    else if (url) openWithoutSavedAccounts(url);
  };

  return (
    <div
      className={`v3-attachment-card v3-artifact-card ${meta.className}${isActive ? ' active' : ''}`}
      draggable={canDragChatAttachment({ type: 'file', payload })}
      onDragStart={(event) => writeChatAttachmentDrag(event.dataTransfer, { type: 'file', payload })}
      onDragEnd={clearChatAttachmentDrag}
    >
      <button
        className="v3-artifact-main"
        onClick={openFile}
        disabled={!url}
        ref={actionRef}
        title={canPreview ? '预览文件' : '打开或下载文件'}
        type="button"
      >
        {showThumbnail ? (
          <AgentFileThumbnail key={thumbnailKey} descriptor={descriptor} thumbnail={thumbnail} cacheKey={thumbnailKey} />
        ) : <div className="v3-attachment-icon">
          <FileText size={18} strokeWidth={1.5} />
        </div>}
        <div className="v3-attachment-info">
          <span className="v3-attachment-name" title={payload.name || 'File'}>{payload.name || 'File'}</span>
          <span className="v3-attachment-size">{subtitle}</span>
        </div>
      </button>
      <div className="v3-artifact-actions">
        <button
          className="v3-artifact-action"
          disabled={!canPreview}
          onClick={openFile}
          title={canPreview ? '预览' : '暂不支持预览'}
          type="button"
        >
          <Eye size={15} />
          <span>预览</span>
        </button>
        <PwaDownloadLink
          className="v3-artifact-action"
          href={downloadURL || undefined}
          download={payload.name || true}
          onClick={(event) => event.stopPropagation()}
          target="_blank"
          rel="noopener noreferrer"
          title="下载"
        >
          <Download size={15} />
          <span>下载</span>
        </PwaDownloadLink>
      </div>
    </div>
  );
}

function MarkdownFilePreview({ text }) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('loading');
  useEffect(() => {
    if (status !== 'loading') return;
    const timer = window.setTimeout(() => setStatus('failed'), 12000);
    return () => window.clearTimeout(timer);
  }, [status]);
  if (status === 'failed') return <div className="v3-file-preview-state error" role="alert">
    暂时无法显示文档。
    <button type="button" onClick={() => { setAttempt(value => value + 1); setStatus('loading'); }}>重试</button>
  </div>;
  return <iframe key={attempt} className="v3-file-preview-frame" title="Markdown Preview"
    sandbox="" referrerPolicy="no-referrer" srcDoc={markdownPreviewDocument(text)}
    style={{ background: '#111827', visibility: status === 'ready' ? 'visible' : 'hidden' }}
    onLoad={() => setStatus('ready')} onError={() => setStatus('failed')} />;
}

export function FilePreviewPanel({
  file,
  onBack,
  onClose,
  backgroundRef,
  onBeforeLeave,
  onRemoteArtifactFrameChange,
  pendingRemoteArtifactFile,
  onRemoteArtifactRefreshReady,
  onRemoteArtifactRefreshFailed,
  onOpenRemoteArtifactFullscreen,
  workspaceFullscreen = false,
  onToggleWorkspaceFullscreen,
  allowWorkspaceFullscreen = false,
  annotationApi,
  onFileAnnotationSent,
  onFileAnnotationDraftSummaryChange,
  onOpenOfficeRevision,
  comparisonMessages,
  comparisonTopic,
  onAddComparisonDraft,
  fileAnnotationSendInChat = false,
  onOfficeSave,
  onOfficeSync,
  previewBuffer,
}) {
  const [fileAnnotationMode, setFileAnnotationMode] = useState(false);
  const fileContentRef = useRef(null);
  const annotationToolbarRef = useRef(null);
  const [preview, setPreview] = useState(false);
  const [textContent, setTextContent] = useState(null);
  const [binaryContent, setBinaryContent] = useState(null);
  const [imageError, setImageError] = useState(false);
  const [loadingText, setLoadingText] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [remoteFrameState, setRemoteFrameState] = useState('idle');
  const [dragOffset, setDragOffset] = useState(0);
  const [isDismissing, setIsDismissing] = useState(false);
  const [shareState, setShareState] = useState('idle');
  const [shareNotice, setShareNotice] = useState('');
  const dragStateRef = useRef({ active: false, startY: 0, offset: 0 });
  const dismissTimerRef = useRef(null);
  const shareResetTimerRef = useRef(null);
  const shareRequestRef = useRef(0);
  const hasDismissedRef = useRef(false);
  const panelRef = useRef(null);
  const closeButtonRef = useRef(null);
  const remoteArtifactFrameRef = useRef(null);
  const pendingRemoteArtifactFrameRef = useRef(null);
  const pendingRemoteArtifactAttemptRef = useRef(null);
  const verifiedRemoteArtifactKeysRef = useRef(new Set());
  const remoteArtifactBridgeStateRef = useRef({
    key: '',
    frame: null,
    nonce: '',
    loadCount: 0,
    loaded: false,
    controller: null,
  });
  const [remoteArtifactDocumentEpoch, setRemoteArtifactDocumentEpoch] = useState(0);
  const focusBeforeSheetRef = useRef(null);
  const [isSheetMode, setIsSheetMode] = useState(
    () => window.matchMedia?.('(max-width: 1024px)').matches ?? window.innerWidth <= 1024,
  );
  const shouldUseSheetMode = preview
    ? (window.matchMedia?.('(max-width: 1024px)').matches ?? window.innerWidth <= 1024)
    : isSheetMode;

  const descriptor = useMemo(() => previewFileDescriptor(file), [file]);
  const pendingRemoteArtifactDescriptor = useMemo(
    () => previewFileDescriptor(pendingRemoteArtifactFile),
    [pendingRemoteArtifactFile],
  );
  const url = descriptor?.url || '';
  const isPdf = descriptor?.isPdf || false;
  const isImage = descriptor?.isImage || false;
  const isVideo = descriptor?.isVideo || false;
  const isHtml = descriptor?.isHtml || false;
  const isMarkdown = descriptor?.isMarkdown || false;
  const isSpreadsheet = descriptor?.isSpreadsheet || false;
  const isOffice = descriptor?.isOffice || false;
  const officeFamily = descriptor?.officeFamily || '';
  const isRemoteArtifact = descriptor?.isRemoteArtifact || false;
  const canAnnotateFile = Boolean(file?.annotation_source && !file.office_version_unsynced && annotationApi && !isRemoteArtifact);
  const shareType = isPdf ? 'PDF' : isHtml ? 'HTML' : isMarkdown ? 'Markdown' : '文件';
  const meta = descriptor?.meta || artifactMeta(file || {});
  const sizeStr = descriptor?.sizeStr || '';
  const downloadURL = descriptor?.downloadURL || url;
  const canWorkspaceFullscreen = Boolean(
    onToggleWorkspaceFullscreen && allowWorkspaceFullscreen,
  );
  const workspaceFullscreenLabel = isRemoteArtifact || isHtml ? '应用' : '预览';
  const currentRemoteArtifactKey = remoteArtifactPreviewKey(file, descriptor);
  const pendingRemoteArtifactKey = remoteArtifactPreviewKey(
    pendingRemoteArtifactFile,
    pendingRemoteArtifactDescriptor,
  );
  const currentRemoteArtifactBridgeNonce = useMemo(
    () => descriptor?.isSameOriginRemoteArtifact ? artifactFrameBridgeNonce() : '',
    [currentRemoteArtifactKey, descriptor?.isSameOriginRemoteArtifact],
  );
  const pendingRemoteArtifactBridgeNonce = useMemo(
    () => pendingRemoteArtifactDescriptor?.isSameOriginRemoteArtifact ? artifactFrameBridgeNonce() : '',
    [pendingRemoteArtifactKey, pendingRemoteArtifactDescriptor?.isSameOriginRemoteArtifact],
  );
  const pendingRemoteArtifactAttemptSeed = useMemo(() => {
    if (!pendingRemoteArtifactKey || !pendingRemoteArtifactFile) return null;
    return {
      file: pendingRemoteArtifactFile,
      key: pendingRemoteArtifactKey,
      loaded: false,
      errored: false,
      reported: false,
      frame: null,
      bridgeNonce: pendingRemoteArtifactBridgeNonce,
      bridgeLoadCount: 0,
      bridgeReady: false,
      bridgeController: new AbortController(),
    };
  }, [pendingRemoteArtifactBridgeNonce, pendingRemoteArtifactFile, pendingRemoteArtifactKey]);

  const settlePendingRemoteArtifact = (status, expectedAttempt) => {
    const attempt = pendingRemoteArtifactAttemptRef.current;
    if (!attempt || attempt !== expectedAttempt || attempt.settled) return;
    attempt.settled = true;
    if (attempt.timer) window.clearTimeout(attempt.timer);
    attempt.seed.bridgeController?.abort();
    pendingRemoteArtifactAttemptRef.current = null;
    if (attempt.seed.reported) return;
    attempt.seed.reported = true;
    if (status === 'ready') {
      const verifiedKeys = verifiedRemoteArtifactKeysRef.current;
      verifiedKeys.add(attempt.key);
      while (verifiedKeys.size > 8) {
        verifiedKeys.delete(verifiedKeys.values().next().value);
      }
      onRemoteArtifactRefreshReady?.(attempt.file);
    } else {
      onRemoteArtifactRefreshFailed?.(attempt.file);
    }
  };

  const verifyPendingRemoteArtifact = async (attempt) => {
    if (!attempt
      || pendingRemoteArtifactAttemptRef.current !== attempt
      || attempt.settled
      || attempt.verifying
      || !attempt.frame) return;
    attempt.verifying = true;
    const artifactRef = artifactRefFromPreviewFile(attempt.file);
    if (!artifactRef) {
      settlePendingRemoteArtifact('failed', attempt);
      return;
    }
    const pageContext = await requestArtifactPageContext({
      frame: attempt.frame,
      artifactId: artifactRef.id,
      url: attempt.file.url,
      agentUid: attempt.file.artifact_agent_uid,
      bridge: previewFileDescriptor(attempt.file)?.isSameOriginRemoteArtifact
        ? ARTIFACT_FRAME_BRIDGE_CONTRACT
        : undefined,
      bridgeNonce: attempt.seed.bridgeNonce,
      bridgeReady: attempt.seed.bridgeReady,
      signal: attempt.seed.bridgeController?.signal,
    }, artifactRef, REMOTE_ARTIFACT_REFRESH_HANDSHAKE_TIMEOUT_MS);
    settlePendingRemoteArtifact(pageContext ? 'ready' : 'failed', attempt);
  };

  useEffect(() => {
    const previous = pendingRemoteArtifactAttemptRef.current;
    if (previous?.timer) window.clearTimeout(previous.timer);
    if (previous) previous.settled = true;
    pendingRemoteArtifactAttemptRef.current = null;
    const seed = pendingRemoteArtifactAttemptSeed;
    if (!seed) return undefined;

    const attempt = {
      seed,
      file: seed.file,
      key: seed.key,
      settled: false,
      verifying: false,
      frame: seed.frame || pendingRemoteArtifactFrameRef.current,
      timer: null,
    };
    pendingRemoteArtifactAttemptRef.current = attempt;
    if (seed.errored) {
      settlePendingRemoteArtifact('failed', attempt);
    } else {
      attempt.timer = window.setTimeout(() => {
        settlePendingRemoteArtifact('failed', attempt);
      }, REMOTE_ARTIFACT_REFRESH_TIMEOUT_MS);
      if (seed.loaded) void verifyPendingRemoteArtifact(attempt);
    }
    return () => {
      if (attempt.timer) window.clearTimeout(attempt.timer);
      attempt.seed.bridgeController?.abort();
      attempt.settled = true;
      if (pendingRemoteArtifactAttemptRef.current === attempt) {
        pendingRemoteArtifactAttemptRef.current = null;
      }
    };
  }, [pendingRemoteArtifactAttemptSeed]);

  const handlePendingRemoteArtifactLoad = (seed, frame) => {
    if (!seed) return;
    seed.bridgeLoadCount += 1;
    seed.bridgeController?.abort();
    seed.bridgeController = new AbortController();
    seed.bridgeReady = seed.bridgeLoadCount === 1;
    seed.loaded = true;
    seed.frame = frame || seed.frame;
    const attempt = pendingRemoteArtifactAttemptRef.current;
    if (!attempt || attempt.seed !== seed || attempt.settled) return;
    if (!seed.bridgeReady) {
      settlePendingRemoteArtifact('failed', attempt);
      return;
    }
    attempt.frame = seed.frame || attempt.frame;
    void verifyPendingRemoteArtifact(attempt);
  };

  const handlePendingRemoteArtifactError = (seed) => {
    if (!seed) return;
    seed.bridgeController?.abort();
    seed.bridgeReady = false;
    seed.errored = true;
    const attempt = pendingRemoteArtifactAttemptRef.current;
    if (!attempt || attempt.seed !== seed || attempt.settled) return;
    settlePendingRemoteArtifact('failed', attempt);
  };

  const handleCurrentRemoteArtifactLoad = (event, frameKey, bridgeNonce) => {
    const frame = event?.currentTarget;
    const state = remoteArtifactBridgeStateRef.current;
    if (!frame || state.key !== frameKey || state.nonce !== bridgeNonce) return;
    state.loadCount += 1;
    state.frame = frame;
    state.controller?.abort();
    state.controller = new AbortController();
    const isFirstDocument = state.loadCount === 1;
    state.loaded = isFirstDocument;
    setRemoteArtifactDocumentEpoch((value) => value + 1);
    setRemoteFrameState(isFirstDocument ? 'ready' : 'error');
  };

  const handleCurrentRemoteArtifactError = (frameKey) => {
    const state = remoteArtifactBridgeStateRef.current;
    if (state.key !== frameKey) return;
    state.controller?.abort();
    state.loaded = false;
    setRemoteArtifactDocumentEpoch((value) => value + 1);
    setRemoteFrameState('error');
  };

  useEffect(() => {
    const controller = new AbortController();
    remoteArtifactBridgeStateRef.current.controller?.abort();
    remoteArtifactBridgeStateRef.current = {
      key: currentRemoteArtifactKey,
      frame: null,
      nonce: currentRemoteArtifactBridgeNonce,
      loadCount: 0,
      loaded: false,
      controller,
    };
    setRemoteArtifactDocumentEpoch((value) => value + 1);
    return () => {
      controller.abort();
      const state = remoteArtifactBridgeStateRef.current;
      if (state.key === currentRemoteArtifactKey
        && state.nonce === currentRemoteArtifactBridgeNonce) {
        state.controller?.abort();
      }
    };
  }, [currentRemoteArtifactBridgeNonce, currentRemoteArtifactKey]);

  useEffect(() => {
    const frame = remoteArtifactFrameRef.current;
    if (!preview || !isRemoteArtifact || !frame || !file?.artifact_id) {
      onRemoteArtifactFrameChange?.(null);
      return undefined;
    }
    const bridgeState = remoteArtifactBridgeStateRef.current;
    const isCurrentDocumentReady = bridgeState.key === currentRemoteArtifactKey
      && bridgeState.frame === frame
      && bridgeState.loaded
      && bridgeState.loadCount === 1;
    if (!isCurrentDocumentReady) {
      onRemoteArtifactFrameChange?.(null);
      return undefined;
    }
    const isOpaqueBridgeReady = descriptor?.isSameOriginRemoteArtifact
      && Boolean(currentRemoteArtifactBridgeNonce)
      && bridgeState.nonce === currentRemoteArtifactBridgeNonce
      && isCurrentDocumentReady;
    if (descriptor?.isSameOriginRemoteArtifact && !isOpaqueBridgeReady) {
      onRemoteArtifactFrameChange?.(null);
      return undefined;
    }
    const binding = {
      frame,
      artifactId: String(file.artifact_id),
      agentUid: Number(file.artifact_agent_uid || 0),
      url,
      bridge: isOpaqueBridgeReady
        ? ARTIFACT_FRAME_BRIDGE_CONTRACT
        : undefined,
      bridgeNonce: isOpaqueBridgeReady ? currentRemoteArtifactBridgeNonce : undefined,
      bridgeReady: isOpaqueBridgeReady,
      signal: bridgeState.controller?.signal,
    };
    onRemoteArtifactFrameChange?.(binding);
    return () => onRemoteArtifactFrameChange?.(null);
  }, [currentRemoteArtifactBridgeNonce, currentRemoteArtifactKey, descriptor?.isSameOriginRemoteArtifact, file?.artifact_agent_uid, file?.artifact_id, isRemoteArtifact, onRemoteArtifactFrameChange, preview, remoteArtifactDocumentEpoch, url]);

  useEffect(() => {
    let cancelled = false;
    setPreview(Boolean(file));
    setFileAnnotationMode(false);
    setTextContent(null);
    setBinaryContent(null);
    setImageError(false);
    setPreviewError('');
    setRemoteFrameState(
      isRemoteArtifact
        ? (verifiedRemoteArtifactKeysRef.current.has(currentRemoteArtifactKey) ? 'ready' : 'loading')
        : 'idle',
    );
    setDragOffset(0);
    setIsDismissing(false);
    shareRequestRef.current += 1;
    setShareState('idle');
    setShareNotice('');
    hasDismissedRef.current = false;
    dragStateRef.current = { active: false, startY: 0, offset: 0 };
    if (dismissTimerRef.current) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    if (shareResetTimerRef.current) {
      window.clearTimeout(shareResetTimerRef.current);
      shareResetTimerRef.current = null;
    }
    // Office documents fetch and parse themselves inside OfficePreview; letting the
    // text loader run would download the same bytes twice and decode a zip as UTF-8.
    if (!file || !descriptor?.canPreview || isPdf || isImage || isVideo || isOffice || isRemoteArtifact) {
      setLoadingText(false);
      return () => {
        cancelled = true;
      };
    }
    if (isSpreadsheet && file?.size > SPREADSHEET_PREVIEW_MAX_BYTES) {
      setPreviewError(spreadsheetPreviewTooLargeMessage());
      setLoadingText(false);
      return () => {
        cancelled = true;
      };
    }

    const controller = new AbortController();
    const load = async () => {
      setLoadingText(true);
      try {
        if (previewBuffer) {
          if (isSpreadsheet) {
            if (previewBuffer.byteLength > SPREADSHEET_PREVIEW_MAX_BYTES) throw new Error(spreadsheetPreviewTooLargeMessage());
            setBinaryContent(previewBuffer);
          } else {
            setTextContent(new TextDecoder().decode(previewBuffer));
          }
          return;
        }
        const res = await fetchWithRequestError(fetchableMediaURL(url), {
          signal: controller.signal,
          timeoutMs: FILE_PREVIEW_TIMEOUT_MS,
        });
        if (!res.ok) throw new Error(responseErrorMessage(res.status, `HTTP Error ${res.status}`));
        if (isSpreadsheet) {
          const contentLength = Number(res.headers?.get?.('Content-Length') || res.headers?.get?.('content-length') || 0);
          if (contentLength > SPREADSHEET_PREVIEW_MAX_BYTES) {
            throw new Error(spreadsheetPreviewTooLargeMessage());
          }
          const buffer = await res.arrayBuffer();
          if (buffer.byteLength > SPREADSHEET_PREVIEW_MAX_BYTES) {
            throw new Error(spreadsheetPreviewTooLargeMessage());
          }
          if (!cancelled) setBinaryContent(buffer);
        } else {
          const contentLength = Number(res.headers?.get?.('Content-Length') || res.headers?.get?.('content-length') || 0);
          if (contentLength > 5 * 1024 * 1024) {
            throw new Error('文件过大（超过 5 MB），请下载后查看。');
          }
          const text = await res.text();
          if (text.length > 5 * 1024 * 1024) {
            throw new Error('文件过大（超过 5 MB），请下载后查看。');
          }
          if (!cancelled) setTextContent(text);
        }
      } catch (err) {
        if (!cancelled) setPreviewError(`预览加载失败：${err.message}`);
      } finally {
        if (!cancelled) setLoadingText(false);
      }
    };
    load();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [currentRemoteArtifactKey, descriptor?.canPreview, file, isImage, isOffice, isVideo, isPdf, isRemoteArtifact, isSpreadsheet, previewBuffer, url]);

  useEffect(() => {
    if (!preview) return undefined;

    const media = window.matchMedia?.('(max-width: 1024px)');
    const syncSheetMode = () => setIsSheetMode(media?.matches ?? window.innerWidth <= 1024);
    syncSheetMode();
    if (media?.addEventListener) media.addEventListener('change', syncSheetMode);
    else media?.addListener?.(syncSheetMode);
    window.addEventListener('resize', syncSheetMode);
    return () => {
      if (media?.removeEventListener) media.removeEventListener('change', syncSheetMode);
      else media?.removeListener?.(syncSheetMode);
      window.removeEventListener('resize', syncSheetMode);
    };
  }, [preview]);

  const requestPreviewClose = useCallback(() => {
    const result = onBeforeLeave?.();
    if (result === false) return;
    if (result?.then) return result.then(confirmed => { if (confirmed) onClose?.(); });
    return onClose?.();
  }, [onBeforeLeave, onClose]);

  useEffect(() => {
    if (!preview) return undefined;
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.activeElement?.closest('[role="alertdialog"]')) return;
      event.preventDefault();
      requestPreviewClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [preview, requestPreviewClose]);

  useEffect(() => {
    if (!preview || !shouldUseSheetMode) return undefined;

    focusBeforeSheetRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const background = backgroundRef?.current || null;
    const hadInert = background?.hasAttribute('inert');
    const previousAriaHidden = background?.getAttribute('aria-hidden');
    closeButtonRef.current?.focus({ preventScroll: true });
    if (background) {
      background.setAttribute('inert', '');
      background.setAttribute('aria-hidden', 'true');
    }

    const handleKeyDown = (event) => {
      if (event.key !== 'Tab') return;
      if (document.activeElement?.closest('[role="alertdialog"]')) return;
      const focusable = Array.from(panelRef.current?.querySelectorAll(FOCUSABLE_SELECTOR) || []);
      const firstFocusable = focusable[0];
      const lastFocusable = focusable[focusable.length - 1];
      if (!firstFocusable || !lastFocusable) {
        event.preventDefault();
        return;
      }
      const focusIsOutsidePanel = !panelRef.current?.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === firstFocusable || focusIsOutsidePanel)) {
        event.preventDefault();
        lastFocusable.focus();
      } else if (!event.shiftKey && (document.activeElement === lastFocusable || focusIsOutsidePanel)) {
        event.preventDefault();
        firstFocusable.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (background) {
        if (!hadInert) background.removeAttribute('inert');
        if (previousAriaHidden == null) background.removeAttribute('aria-hidden');
        else background.setAttribute('aria-hidden', previousAriaHidden);
      }
      const priorFocus = focusBeforeSheetRef.current;
      if (priorFocus?.isConnected) priorFocus.focus({ preventScroll: true });
      focusBeforeSheetRef.current = null;
    };
  }, [backgroundRef, preview, shouldUseSheetMode]);

  useEffect(() => () => {
    shareRequestRef.current += 1;
    if (dismissTimerRef.current) window.clearTimeout(dismissTimerRef.current);
    if (shareResetTimerRef.current) window.clearTimeout(shareResetTimerRef.current);
  }, []);

  const finishDismiss = () => {
    if (hasDismissedRef.current) return;
    hasDismissedRef.current = true;
    if (dismissTimerRef.current) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    onClose?.();
  };

  const startDismiss = () => {
    if (isDismissing) return;
    const allowed = onBeforeLeave?.();
    if (allowed === false || allowed?.then) {
      dragStateRef.current.offset = 0;
      setDragOffset(0);
      if (allowed?.then) void allowed.then(confirmed => { if (confirmed) finishDismiss(); });
      return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finishDismiss();
      return;
    }
    setIsDismissing(true);
    setDragOffset(Math.max(window.innerHeight || 800, dragStateRef.current.offset));
    dismissTimerRef.current = window.setTimeout(finishDismiss, 500);
  };

  const handlePanelTransitionEnd = (event) => {
    if (event.target !== event.currentTarget || event.propertyName !== 'transform' || !isDismissing) return;
    finishDismiss();
  };

  const handleDragStart = (event) => {
    if (isDismissing) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    dragStateRef.current = { active: true, startY: event.clientY, offset: 0 };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };

  const handleDragMove = (event) => {
    if (!dragStateRef.current.active) return;
    const offset = Math.max(0, event.clientY - dragStateRef.current.startY);
    dragStateRef.current.offset = offset;
    setDragOffset(offset);
  };

  const handleDragEnd = (event) => {
    if (!dragStateRef.current.active) return;
    const shouldClose = dragStateRef.current.offset >= 72;
    dragStateRef.current.active = false;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (shouldClose) {
      startDismiss();
      return;
    }
    dragStateRef.current.offset = 0;
    setDragOffset(0);
  };

  const handleShare = async () => {
    if (!(isPdf || isHtml || isMarkdown) || shareState === 'pending') return;
    const requestID = shareRequestRef.current + 1;
    shareRequestRef.current = requestID;
    setShareState('pending');
    setShareNotice('');
    if (shareResetTimerRef.current) {
      window.clearTimeout(shareResetTimerRef.current);
      shareResetTimerRef.current = null;
    }

    let result;
    try {
      result = await sharePreviewLink({ url, name: file.name || shareType });
    } catch {
      result = { status: 'error' };
    }
    if (requestID !== shareRequestRef.current) return;

    if (result.status === 'cancelled' || result.status === 'shared') {
      setShareState('idle');
      return;
    }
    if (result.status === 'copied') {
      setShareState('copied');
      setShareNotice(`${shareType} 分享链接已复制。`);
      shareResetTimerRef.current = window.setTimeout(() => {
        if (requestID !== shareRequestRef.current) return;
        shareResetTimerRef.current = null;
        setShareState('idle');
        setShareNotice('');
      }, 2200);
      return;
    }

    setShareState('error');
    setShareNotice('暂时无法分享，请使用“在新窗口打开”后从浏览器分享。');
  };

  const backdropOpacity = isDismissing ? 0 : Math.max(0.35, 1 - (dragOffset / 220));

  if (!preview || !file) return null;
  if (!descriptor?.canPreview) return null;
  const comparisonAction = !fileAnnotationMode && comparisonTopic && !isRemoteArtifact && (
    <FileVersionAction file={file} messages={comparisonMessages} topic={comparisonTopic}
      loadedText={textContent} onAddDraft={onAddComparisonDraft} />
  );

  return (
    <>
      <button
        className={`v3-file-preview-backdrop ${isDismissing ? 'is-dismissing' : ''}`}
        type="button"
        aria-label="关闭文件预览"
        onClick={requestPreviewClose}
        style={{ '--v3-preview-backdrop-opacity': backdropOpacity }}
      />
      <aside
        ref={panelRef}
        className={`v3-file-preview-panel ${fileAnnotationMode ? 'is-file-annotating' : ''} ${isPdf ? 'is-pdf-preview' : ''} ${dragStateRef.current.active ? 'is-dragging' : ''} ${isDismissing ? 'is-dismissing' : ''} ${isHtml || isImage || isPdf || isSpreadsheet ? 'wide' : ''}`}
        role={shouldUseSheetMode ? 'dialog' : undefined}
        aria-modal={shouldUseSheetMode || undefined}
        aria-label="文件预览"
        style={{ '--v3-preview-drag-offset': `${dragOffset}px` }}
        onTransitionEnd={handlePanelTransitionEnd}
      >
        <button
          className="v3-file-preview-drag-handle"
          type="button"
          aria-label="向下拖动关闭预览"
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            startDismiss();
          }}
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
        />
        <div className="v3-file-preview-header">
          <div className="v3-file-preview-title">
            {onBack && (
              <button
                className="v3-file-preview-back"
                type="button"
                aria-label="返回云文件"
                title="返回云文件"
                onClick={() => {
                  const allowed = onBeforeLeave?.();
                  if (allowed?.then) return allowed.then(confirmed => { if (confirmed) onBack(); });
                  if (allowed !== false) onBack();
                }}
              >
                <ArrowLeft size={18} />
              </button>
            )}
            {isImage ? <ImageIcon size={18} /> : <FileText size={18} />}
            <div>
              <h3 title={file.name}>{file.name}</h3>
              <span>{meta.label}{sizeStr ? ` · ${sizeStr}` : ''}</span>
            </div>
          </div>
          <div className="v3-file-preview-actions">
            {!shouldUseSheetMode && comparisonAction}
            {file.office_revision && onOpenOfficeRevision && (
              <button type="button" title="查看已保存的修订版" aria-label="查看已保存的修订版"
                onClick={() => onOpenOfficeRevision(file.office_revision)} style={{ width: 'auto', paddingInline: 8 }}>
                修订版
              </button>
            )}
            <div ref={annotationToolbarRef} className="v3-file-annotation-actions" />
            {canWorkspaceFullscreen && (
              <button className="cc-workspace-fullscreen-action" type="button"
                aria-label={workspaceFullscreen ? `还原${workspaceFullscreenLabel}视图` : `全屏查看${workspaceFullscreenLabel}`}
                title={workspaceFullscreen ? `还原${workspaceFullscreenLabel}视图（Esc）` : `全屏查看${workspaceFullscreenLabel}`}
                aria-pressed={workspaceFullscreen} onClick={onToggleWorkspaceFullscreen}>
                {workspaceFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
              </button>
            )}
            {(isPdf || isHtml || isMarkdown) && (
              <button
                className={`v3-file-preview-share-action${shareState === 'copied' ? ' is-success' : ''}${shareState === 'error' ? ' is-error' : ''}`}
                type="button"
                aria-label={shareState === 'copied' ? `已复制 ${shareType} 分享链接` : shareState === 'error' ? `重试分享 ${shareType}` : `分享 ${shareType}`}
                title={shareState === 'copied' ? '已复制分享链接' : shareState === 'error' ? `重试分享 ${shareType}` : `分享 ${shareType}`}
                aria-busy={shareState === 'pending' || undefined}
                disabled={shareState === 'pending'}
                onClick={handleShare}
              >
                {shareState === 'copied' ? <CheckCircle2 size={18} /> : <Share2 size={18} />}
              </button>
            )}
            {!isRemoteArtifact && (
              <PwaDownloadLink href={downloadURL} download={file.name || true} title="下载原文件" target="_blank" rel="noopener noreferrer" aria-label="下载原文件">
                <Download size={18} />
              </PwaDownloadLink>
            )}
            {isRemoteArtifact ? (
              <button
                type="button"
                title="在新标签页打开"
                aria-label="在新标签页打开"
                onClick={() => onOpenRemoteArtifactFullscreen?.(file)}
                disabled={!onOpenRemoteArtifactFullscreen}
              >
                <ExternalLink size={18} />
              </button>
            ) : (
              <a href={isMarkdown ? previewPageURL(url, file.name) : url} title="在新窗口打开" target="_blank" rel="noopener noreferrer" aria-label="在新窗口打开">
                <ExternalLink size={18} />
              </a>
            )}
            <button ref={closeButtonRef} aria-label="关闭预览" onClick={requestPreviewClose} type="button">
              <X size={18} />
            </button>
          </div>
          {shareNotice && <span className="oc-visually-hidden" role="status" aria-live="polite">{shareNotice}</span>}
        </div>
        <div ref={fileContentRef} data-loading-region="" className="v3-file-preview-body">
          {isRemoteArtifact ? (
            <div data-loading-region="" className="v3-remote-artifact-preview">
              {[
                {
                  key: currentRemoteArtifactKey,
                  descriptor,
                  bridgeNonce: currentRemoteArtifactBridgeNonce,
                  current: true,
                  attemptSeed: null,
                },
                pendingRemoteArtifactKey && pendingRemoteArtifactKey !== currentRemoteArtifactKey
                  ? {
                     key: pendingRemoteArtifactKey,
                     descriptor: pendingRemoteArtifactDescriptor,
                     bridgeNonce: pendingRemoteArtifactAttemptSeed?.bridgeNonce || pendingRemoteArtifactBridgeNonce,
                     current: false,
                     attemptSeed: pendingRemoteArtifactAttemptSeed,
                   }
                  : null,
              ].filter(Boolean).map((frameEntry) => (
                <iframe
                  key={frameEntry.key}
                  ref={frameEntry.current ? remoteArtifactFrameRef : pendingRemoteArtifactFrameRef}
                  src={frameEntry.descriptor?.isSameOriginRemoteArtifact
                    ? artifactFrameURLWithBridgeNonce(frameEntry.descriptor.url, frameEntry.bridgeNonce)
                    : frameEntry.descriptor.url}
                  data-loading-content={frameEntry.current ? '' : undefined}
                  className={frameEntry.current ? 'v3-file-preview-frame' : 'v3-file-preview-frame-pending'}
                  title={frameEntry.current ? 'Cloud Artifact Preview' : 'Cloud Artifact Refresh Check'}
                  sandbox={frameEntry.descriptor?.isSameOriginRemoteArtifact ? HTML_PREVIEW_SANDBOX : REMOTE_ARTIFACT_PREVIEW_SANDBOX}
                  credentialless=""
                  referrerPolicy="no-referrer"
                  aria-hidden={frameEntry.current ? undefined : 'true'}
                  tabIndex={frameEntry.current && !isSheetMode ? undefined : -1}
                  style={frameEntry.current ? undefined : {
                    position: 'absolute',
                    width: '1px',
                    height: '1px',
                    opacity: 0,
                    pointerEvents: 'none',
                  }}
                  onLoad={frameEntry.current
                    ? (event) => handleCurrentRemoteArtifactLoad(event, frameEntry.key, frameEntry.bridgeNonce)
                    : (event) => handlePendingRemoteArtifactLoad(frameEntry.attemptSeed, event.currentTarget)}
                  onError={frameEntry.current
                    ? () => handleCurrentRemoteArtifactError(frameEntry.key)
                    : () => handlePendingRemoteArtifactError(frameEntry.attemptSeed)}
                />
              ))}
              {remoteFrameState === 'loading' && (
                <div className="v3-remote-artifact-preview-state"><LoadingState kind="apps" label="正在加载云端生成物" /></div>
              )}
              {remoteFrameState === 'error' && (
                <div className="v3-remote-artifact-preview-state error" role="alert">
                  <span>预览加载失败</span>
                  <button type="button" onClick={() => onOpenRemoteArtifactFullscreen?.(file)}>
                    在新标签页打开
                  </button>
                </div>
              )}
            </div>
          ) : isImage ? (
            imageError ? (
              <div className="v3-file-preview-state error">
                图片加载失败，请下载原文件查看。
              </div>
            ) : (
              <div className="v3-file-preview-image">
                <ImageViewport
                  key={url}
                  src={fetchableMediaURL(url)}
                  alt={file.name || '图片预览'}
                  annotation={fileAnnotationMode}
                  // Mark the image as annotatable regardless of the current mode: the
                  // editor and the chat-image capture flow look it up by this marker.
                  annotationSurface="image"
                  wheelZoom
                  compactToolbar
                  onError={() => setImageError(true)}
                />
              </div>
            )
          ) : isVideo ? (
            <VideoFilePreview key={url} src={fetchableMediaURL(url)}
              label={file.name || '视频预览'} annotating={fileAnnotationMode} />
          ) : isPdf ? (
            canAnnotateFile || shouldUseSheetMode || isWebKitPdfPreview() ? (
              <MobilePdfPreview key={url} url={fetchableMediaURL(url)} annotationMode={fileAnnotationMode} />
            ) : (
              <iframe src={fitPdfPreviewURL(url)} className="v3-file-preview-frame" title="PDF Preview" />
            )
          ) : isOffice && officeFamily === 'docx' ? (
            <WordPreview
              key={descriptor.key}
              file={file}
              url={fetchableMediaURL(url)}
              latestVersion={file.office_latest}
              previewBuffer={previewBuffer}
              onSave={onOfficeSave}
              onSync={onOfficeSync}
            />
          ) : isOffice ? (
            <OfficePreview
              key={descriptor.key}
              file={file}
              url={fetchableMediaURL(url)}
              family={officeFamily}
              latestVersion={file.office_latest}
              previewBuffer={previewBuffer}
              onSave={onOfficeSave}
              onSync={onOfficeSync}
            />
          ) : loadingText ? (
            <LoadingState kind="document" label="正在打开文件" className="v3-file-preview-state" />
          ) : previewError ? (
            <div className="v3-file-preview-state error">{previewError}</div>
          ) : fileAnnotationMode && isMarkdown ? (
            <pre className="v3-file-preview-text" data-file-annotation-text="" data-file-annotation-surface="text">{textContent || ''}</pre>
          ) : isHtml ? (
            <HTMLFilePreview key={descriptor.key} html={textContent || ''}
              annotationMode={fileAnnotationMode}
              annotatable={canAnnotateFile} />
          ) : isMarkdown ? (
            <MarkdownFilePreview key={descriptor.key} text={textContent || ''} />
          ) : isSpreadsheet ? (
            <SpreadsheetPreview buffer={binaryContent} kind={descriptor.spreadsheetKind} />
          ) : (
            <pre className="v3-file-preview-text" data-file-annotation-text="" data-file-annotation-surface="text">{textContent || '暂无可预览内容。'}</pre>
          )}
        </div>
        {canAnnotateFile && (
          <FileAnnotationEditor
            key={`${file.annotation_source.topic_id}:${file.annotation_source.message_id}:${file.annotation_source.attachment_index}`}
            file={file}
            source={file.annotation_source}
            kind={isImage ? 'image' : isVideo ? 'video' : isPdf ? 'pdf' : isHtml ? 'html' : isSpreadsheet ? 'cells' : 'text'}
            contentRef={fileContentRef}
            toolbarRef={annotationToolbarRef}
            startInRegion={file.annotation_request || file.start_annotation === true}
            api={annotationApi}
            onModeChange={setFileAnnotationMode}
            onSent={onFileAnnotationSent}
            onDraftSummaryChange={onFileAnnotationDraftSummaryChange}
            sendInChat={fileAnnotationSendInChat && !shouldUseSheetMode}
          />
        )}
        <div className="v3-file-preview-mobile-actions">
          <button type="button" onClick={requestPreviewClose}>
            <X size={17} />
            <span>关闭预览</span>
          </button>
          {shouldUseSheetMode && comparisonAction}
          {isRemoteArtifact ? (
            <button type="button" onClick={() => onOpenRemoteArtifactFullscreen?.(file)}>
              <ExternalLink size={17} />
              <span>新标签页打开</span>
            </button>
          ) : (
            <PwaDownloadLink href={downloadURL} download={file.name || true} target="_blank" rel="noopener noreferrer">
              <Download size={17} />
              <span>下载原文件</span>
            </PwaDownloadLink>
          )}
        </div>
      </aside>
    </>
  );
}

function releaseMediaElement(element) {
  if (!element || element.isConnected) return;
  try {
    element.pause?.();
  } catch {
    // Ignore pause failures in synthetic test DOMs.
  }
  try {
    element.removeAttribute?.('src');
    element.load?.();
  } catch {
    // Ignore load failures in synthetic test DOMs.
  }
}

function LinkPreviewContent({ payload }) {
  if (!payload) return null;
  return (
    <a href={resolveMediaURL(payload.url)} target="_blank" rel="noopener noreferrer" className="oc-rich-link" style={{ textDecoration: 'none', color: 'inherit' }}>
      {payload.image && <img src={resolveMediaURL(payload.image)} alt="" decoding="async" loading="lazy" style={{ width: '100%', maxHeight: 160, objectFit: 'cover', borderRadius: '4px 4px 0 0' }} />}
      <div style={{ padding: '8px 0' }}>
        <div style={{ fontWeight: 500, fontSize: 14 }}>{payload.title || payload.url}</div>
        {payload.description && <div style={{ fontSize: 12, color: '#888', marginTop: 4 }}>{payload.description}</div>}
        {payload.site_name && <div style={{ fontSize: 11, color: '#aaa', marginTop: 4 }}>{payload.site_name}</div>}
      </div>
    </a>
  );
}

function CardContent({ payload }) {
  if (!payload) return null;
  const history = payload.group_device_share;
  if (typeof history?.request_id === 'string' && typeof history.topic_id === 'string') {
    return (
      <div className="oc-rich-card" role="group" aria-label="历史设备授权申请">
        <div style={{ padding: 8 }}>
          <strong>历史设备授权申请</strong>
          {typeof history.requested_by_name === 'string' && typeof history.requester_name === 'string' && (
            <div>{history.requested_by_name} 代 {history.requester_name} 申请</div>
          )}
          {typeof payload.text === 'string' && <div>{payload.text}</div>}
        </div>
      </div>
    );
  }
  return (
    <div className="oc-rich-card">
      {payload.image && <img src={resolveMediaURL(payload.image)} alt="" decoding="async" loading="lazy" style={{ width: '100%', maxHeight: 120, objectFit: 'cover', borderRadius: '4px 4px 0 0' }} />}
      <div style={{ padding: 8 }}>
        <div style={{ fontWeight: 600, fontSize: 14 }}>{payload.title}</div>
        {payload.text && <div style={{ fontSize: 13, color: '#666', marginTop: 4 }}>{payload.text}</div>}
      </div>
      {payload.buttons && payload.buttons.length > 0 && (
        <div className="oc-rich-card-buttons">
          {payload.buttons.map((btn, i) => (
            <button
              key={i}
              className="oc-btn oc-btn-default"
              onClick={() => {
                if (btn.action === 'url') openWithoutSavedAccounts(btn.value);
                if (btn.action === 'copy') navigator.clipboard?.writeText(btn.value);
              }}
              style={{ flex: 1 }}
            >
              {btn.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function formatFileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

const GATEWAY_ANNOTATION_KIND_LABELS = { element: '元素', text: '文本', region: '区域' };

// App comments usually double as the visible chat text. Only show additional
// comments in the details, keeping their association with each selection.
function GatewayAnnotationCard({ doc, messageText, selections, renderEvidence }) {
  const [expanded, setExpanded] = useState(false);
  const items = doc.annotations;
  const text = typeof messageText === 'string' ? messageText.trim() : '';
  const single = items.length === 1;
  const body = single ? items[0].body.trim() : '';
  const showBodyBelow = single && !text && !selections;
  const showSelections = selections && (selections.linked.size > 0 || !text);
  const repeated = showBodyBelow || appAnnotationSupplement(text, body) !== null;
  const showSource = !showSelections && !(repeated && items[0].kind === 'region');
  return (
    <>
      <div className={showSelections ? 'v3-app-annotation v3-annotation-summary' : 'v3-app-annotation'} data-contract={doc.contract_version}>
        <AnnotationHeading rows={showSelections ? selections.rows : undefined} hasDetails={showSource}
          expanded={expanded} onToggle={() => setExpanded(value => !value)}>
          应用标注{!single && ` · ${items.length} 处`}
        </AnnotationHeading>
        {showSelections ? (
          <AnnotationSelections rows={selections.rows} expanded={expanded} renderEvidence={renderEvidence} />
        ) : showSource && expanded && (
          <div className="v3-app-annotation-details">
            <div>{doc.app_id} · {doc.page.path}{doc.page.revision && `（${doc.page.revision}）`}</div>
            <ul className="v3-gateway-annotation-list">
              {items.map(annotation => (
                <li key={annotation.id} className="v3-gateway-annotation-item">
                  <span className="v3-gateway-annotation-kind">{GATEWAY_ANNOTATION_KIND_LABELS[annotation.kind]}</span>
                  <span className="v3-gateway-annotation-copy">
                    {annotation.kind !== 'region' && <>
                      {annotation.label && <strong>{annotation.label}</strong>}
                      <span>{gatewayAnnotationTargetSummary(annotation.target)}</span>
                    </>}
                    {!repeated && <span className="v3-app-annotation-comment">{annotation.body}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {showBodyBelow && <div className="v3-message-text">{body}</div>}
    </>
  );
}

/* eslint-disable no-console */
'use client';

import {
  AlertCircle,
  ArrowUp,
  Bold,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Film,
  Italic,
  Maximize2,
  Palette,
  Pencil,
  Pin,
  Reply,
  Search,
  Strikethrough,
  Trash2,
  Type,
  Underline,
  User,
  X,
} from 'lucide-react';
import Link from 'next/link';
import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  buildPaginationItems,
  DEFAULT_MEMO_TAG_LABELS,
  DEFAULT_NON_CHAT_TAG_LIMITS,
  EffectiveMemoRateLimit,
  MEMO_MAX_CONTENT_LENGTH,
  MEMO_MAX_PAGE_SIZE,
  MEMO_MIN_PAGE_SIZE,
  MEMO_PAGE_SIZE,
  MEMO_TAG_KEYS,
  resolveMemoTagLabels,
  resolveNonChatTagLimits,
} from '@/lib/memo-config';
import {
  MemoFontColor,
  MemoFontSize,
  MemoFormatNode,
  parseMemoFormat,
  serializeEditorDomToMemo,
  stripMemoFormatting,
} from '@/lib/memo-format';
import {
  Memo,
  MemoReactionKey,
  MemoStatus,
  MemoTag,
  MemoTagLabels,
  NonChatTagLimits,
} from '@/lib/types';

import PageLayout from '@/components/PageLayout';

const TAG_META: Record<
  MemoTag,
  { label: string; pillClass: string; activeClass: string }
> = {
  chat: {
    label: '闲聊',
    pillClass:
      'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    activeClass:
      'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900',
  },
  recommend: {
    label: '长文',
    pillClass:
      'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    activeClass: 'bg-emerald-600 text-white',
  },
  request: {
    label: '精选',
    pillClass:
      'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
    activeClass: 'bg-violet-600 text-white',
  },
  bug: {
    label: '公告',
    pillClass:
      'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    activeClass: 'bg-amber-600 text-white',
  },
  favorite: {
    label: '收藏',
    pillClass:
      'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
    activeClass: 'bg-rose-600 text-white',
  },
};

const TAG_ORDER: MemoTag[] = [...MEMO_TAG_KEYS];

const REACTION_LIST: Array<{ key: MemoReactionKey; emoji: string; label: string }> = [
  { key: 'like', emoji: '👍', label: '赞同' },
  { key: 'fire', emoji: '🔥', label: '热门' },
  { key: 'movie', emoji: '😍', label: '想看' },
];

const AVATAR_PALETTES = [
  'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
  'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300',
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300',
  'bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300',
];

const FONT_SIZE_OPTIONS: Array<{ value: MemoFontSize; label: string }> = [
  { value: 'sm', label: '小' },
  { value: 'base', label: '标准' },
  { value: 'lg', label: '大' },
  { value: 'xl', label: '特大' },
];

const FONT_SIZE_CLASS: Record<MemoFontSize, string> = {
  sm: 'text-xs',
  base: 'text-[15px]',
  lg: 'text-lg leading-snug',
  xl: 'text-xl leading-snug',
};

const FONT_COLOR_OPTIONS: Array<{
  value: MemoFontColor;
  label: string;
  swatchClass: string;
}> = [
  { value: 'default', label: '默认', swatchClass: 'bg-gray-700 dark:bg-gray-200' },
  { value: 'red', label: '红色', swatchClass: 'bg-red-500' },
  { value: 'amber', label: '橙黄', swatchClass: 'bg-amber-500' },
  { value: 'green', label: '绿色', swatchClass: 'bg-emerald-500' },
  { value: 'blue', label: '蓝色', swatchClass: 'bg-blue-500' },
  { value: 'purple', label: '紫色', swatchClass: 'bg-violet-500' },
  { value: 'pink', label: '粉色', swatchClass: 'bg-pink-500' },
  { value: 'gray', label: '浅灰', swatchClass: 'bg-gray-400' },
];

const FONT_COLOR_CLASS: Record<MemoFontColor, string> = {
  default: 'text-gray-700 dark:text-gray-300',
  red: 'text-red-600 dark:text-red-400',
  amber: 'text-amber-600 dark:text-amber-400',
  green: 'text-emerald-600 dark:text-emerald-400',
  blue: 'text-blue-600 dark:text-blue-400',
  purple: 'text-violet-600 dark:text-violet-400',
  pink: 'text-pink-600 dark:text-pink-400',
  gray: 'text-gray-500 dark:text-gray-400',
};

const FULLSCREEN_CHAR_THRESHOLD = 440;
const FULLSCREEN_LINE_THRESHOLD = 8;

function renderFormatNodes(
  nodes: MemoFormatNode[],
  keyPrefix = 'n'
): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <React.Fragment key={key}>{node.text}</React.Fragment>;
      case 'bold':
        return (
          <strong key={key} className="font-bold text-gray-900 dark:text-gray-100">
            {renderFormatNodes(node.children, key)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key} className="italic">
            {renderFormatNodes(node.children, key)}
          </em>
        );
      case 'underline':
        return (
          <span key={key} className="underline underline-offset-2">
            {renderFormatNodes(node.children, key)}
          </span>
        );
      case 'strike':
        return (
          <del key={key} className="line-through opacity-75">
            {renderFormatNodes(node.children, key)}
          </del>
        );
      case 'size':
        return (
          <span key={key} className={FONT_SIZE_CLASS[node.size]}>
            {renderFormatNodes(node.children, key)}
          </span>
        );
      case 'color':
        return (
          <span key={key} className={FONT_COLOR_CLASS[node.color]}>
            {renderFormatNodes(node.children, key)}
          </span>
        );
    }
  });
}

function MemoRichText({ content }: { content: string }) {
  const nodes = useMemo(() => parseMemoFormat(content), [content]);
  return <>{renderFormatNodes(nodes)}</>;
}

/** 将安全轻标记语法树无损还原为所见即所得 DOM（纯 DOM 节点创建，绝不使用 innerHTML） */
function appendFormatNodesToDom(
  nodes: MemoFormatNode[],
  parent: Node,
  doc: Document
): void {
  for (const node of nodes) {
    if (node.type === 'text') {
      const parts = node.text.split('\n');
      parts.forEach((part, idx) => {
        if (idx > 0) {
          parent.appendChild(doc.createElement('br'));
        }
        if (part.length > 0) {
          parent.appendChild(doc.createTextNode(part));
        }
      });
      continue;
    }

    let elem: HTMLElement;
    switch (node.type) {
      case 'bold':
        elem = doc.createElement('strong');
        elem.className = 'font-bold text-gray-900 dark:text-gray-100';
        break;
      case 'italic':
        elem = doc.createElement('em');
        elem.className = 'italic';
        break;
      case 'underline':
        elem = doc.createElement('u');
        elem.className = 'underline underline-offset-2';
        break;
      case 'strike':
        elem = doc.createElement('s');
        elem.className = 'line-through opacity-75';
        break;
      case 'size':
        elem = doc.createElement('span');
        elem.setAttribute('data-memo-size', node.size);
        elem.className = FONT_SIZE_CLASS[node.size];
        break;
      case 'color':
        elem = doc.createElement('span');
        elem.setAttribute('data-memo-color', node.color);
        elem.className = FONT_COLOR_CLASS[node.color];
        break;
    }
    appendFormatNodesToDom(node.children, elem, doc);
    parent.appendChild(elem);
  }
}

function populateEditorDomFromMemo(el: HTMLDivElement, content: string): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
  const frag = el.ownerDocument.createDocumentFragment();
  appendFormatNodesToDom(parseMemoFormat(content), frag, el.ownerDocument);
  el.appendChild(frag);
}

function getAvatarClass(name?: string): string {
  if (!name) return AVATAR_PALETTES[0];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTES[hash % AVATAR_PALETTES.length];
}

function sortMemos(list: Memo[]): Memo[] {
  const pinned = list.filter((m) => m.pinned);
  const regular = list.filter((m) => !m.pinned);
  return [...pinned, ...regular];
}

function formatExactDate(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d
    .getDate()
    .toString()
    .padStart(2, '0')} ${d.getHours().toString().padStart(2, '0')}:${d
    .getMinutes()
    .toString()
    .padStart(2, '0')}`;
}

function formatRelativeDate(timestamp: number, nowMs: number): string {
  const diffSec = Math.floor((nowMs - timestamp) / 1000);
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;

  const d = new Date(timestamp);
  const now = new Date(nowMs);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${d.getHours().toString().padStart(2, '0')}:${d
      .getMinutes()
      .toString()
      .padStart(2, '0')}`;
  }
  return formatExactDate(timestamp);
}

/** 仅识别同源或相对路径的 /play?... 站内链接，杜绝任意外部脚本/URL 注入 */
function extractInternalPlayLinks(
  content: string
): Array<{ href: string; title: string }> {
  const results: Array<{ href: string; title: string }> = [];
  const seen = new Set<string>();
  const re = /(?:https?:\/\/[^\s]+)?(\/play\?[^\s<>'"\u3002\uff0c]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const rawFull = match[0];
    const relPath = match[1];
    try {
      const origin =
        typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
      const parsed = new URL(rawFull.startsWith('http') ? rawFull : `${origin}${relPath}`);
      if (
        rawFull.startsWith('http') &&
        typeof window !== 'undefined' &&
        parsed.origin !== window.location.origin
      ) {
        continue;
      }
      if (parsed.pathname !== '/play') continue;
      const safeHref = `${parsed.pathname}${parsed.search}`;
      if (seen.has(safeHref)) continue;
      seen.add(safeHref);
      const title =
        parsed.searchParams.get('title')?.trim() ||
        parsed.searchParams.get('id')?.trim() ||
        '站内影片';
      results.push({ href: safeHref, title });
      if (results.length >= 3) break;
    } catch {
      // 忽略非法 URL
    }
  }
  return results;
}

function MemoPageClient() {
  const [memos, setMemos] = useState<Memo[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [tagLabels, setTagLabels] = useState<MemoTagLabels>(() => ({
    ...DEFAULT_MEMO_TAG_LABELS,
  }));
  const [nonChatTagLimits, setNonChatTagLimits] = useState<NonChatTagLimits>(
    () => ({ ...DEFAULT_NON_CHAT_TAG_LIMITS })
  );
  const [pageSize, setPageSize] = useState(MEMO_PAGE_SIZE);
  const [readOnlyForUsers, setReadOnlyForUsers] = useState(false);
  const [rateLimit, setRateLimit] = useState<EffectiveMemoRateLimit>({
    exempt: false,
    count: 2,
    windowMinutes: 10,
  });
  const [currentPage, setCurrentPage] = useState(1);
  const [inputValue, setInputValue] = useState('');
  const [visibleLength, setVisibleLength] = useState(0);
  const [selectedTag, setSelectedTag] = useState<MemoTag>('chat');
  const [activeMarks, setActiveMarks] = useState({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
  });
  const [activeFontSize, setActiveFontSize] = useState<MemoFontSize>('base');
  const [activeFontColor, setActiveFontColor] =
    useState<MemoFontColor>('default');
  const [readingMemoId, setReadingMemoId] = useState<number | null>(null);
  const [editingMemo, setEditingMemo] = useState<Memo | null>(null);
  const [editTag, setEditTag] = useState<MemoTag>('chat');
  const [editValue, setEditValue] = useState('');
  const [editVisibleLength, setEditVisibleLength] = useState(0);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editActiveMarks, setEditActiveMarks] = useState({
    bold: false,
    italic: false,
    underline: false,
    strike: false,
  });
  const [editActiveFontSize, setEditActiveFontSize] =
    useState<MemoFontSize>('base');
  const [editActiveFontColor, setEditActiveFontColor] =
    useState<MemoFontColor>('default');
  const [replyTarget, setReplyTarget] = useState<Memo | null>(null);
  const [filterTag, setFilterTag] = useState<MemoTag | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<
    'connected' | 'reconnecting' | 'offline'
  >('offline');
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const [freshIds, setFreshIds] = useState<Set<number>>(() => new Set());
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [copiedUser, setCopiedUser] = useState<string | null>(null);
  const [recentPostTimes, setRecentPostTimes] = useState<number[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [toast, setToast] = useState<{
    message: string;
    tone: 'info' | 'error';
  } | null>(null);

  const editorRef = useRef<HTMLDivElement>(null);
  const editEditorRef = useRef<HTMLDivElement>(null);
  const listTopRef = useRef<HTMLDivElement>(null);
  const currentPageRef = useRef(1);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  const showToast = useCallback(
    (message: string, tone: 'info' | 'error' = 'info') => {
      setToast({ message, tone });
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToast(null), 2800);
    },
    []
  );

  // 每分钟刷新相对时间展示
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // 获取便利贴列表（全员可见）
  const fetchMemos = useCallback(async () => {
    try {
      const res = await fetch('/api/memos', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setMemos(sortMemos(data.memos || []));
        if (typeof data.isAdmin === 'boolean') {
          setIsAdmin(data.isAdmin);
        }
        if (typeof data.isOwner === 'boolean') {
          setIsOwner(data.isOwner);
        }
        if (data.tagLabels && typeof data.tagLabels === 'object') {
          setTagLabels(resolveMemoTagLabels(data.tagLabels));
        }
        if (data.nonChatTagLimits && typeof data.nonChatTagLimits === 'object') {
          setNonChatTagLimits(resolveNonChatTagLimits(data.nonChatTagLimits));
        }
        if (typeof data.pageSize === 'number' && Number.isFinite(data.pageSize)) {
          const clampedPageSize = Math.min(
            Math.max(Math.floor(data.pageSize), MEMO_MIN_PAGE_SIZE),
            MEMO_MAX_PAGE_SIZE
          );
          setPageSize(clampedPageSize);
        }
        if (typeof data.readOnlyForUsers === 'boolean') {
          setReadOnlyForUsers(data.readOnlyForUsers);
        }
        if (data.rateLimit && typeof data.rateLimit.exempt === 'boolean') {
          setRateLimit({
            exempt: Boolean(data.rateLimit.exempt),
            count: Number(data.rateLimit.count) || 0,
            windowMinutes: Number(data.rateLimit.windowMinutes) || 0,
          });
        }
      } else {
        const data = await res.json().catch(() => null);
        setErrorMessage(data?.error || '获取便利贴失败');
      }
    } catch (e) {
      console.error('获取便利贴失败', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMemos();

    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return;
    }

    const storageType =
      (window as unknown as { RUNTIME_CONFIG?: { STORAGE_TYPE?: string } })
        .RUNTIME_CONFIG?.STORAGE_TYPE || 'localstorage';
    if (storageType === 'localstorage') {
      setStreamStatus('offline');
      return;
    }

    let hasOpenedOnce = false;
    setStreamStatus('reconnecting');
    const es = new EventSource('/api/memos/stream');

    es.onopen = () => {
      setStreamStatus('connected');
      if (hasOpenedOnce) {
        fetchMemos();
      }
      hasOpenedOnce = true;
    };

    es.onerror = () => {
      setStreamStatus('reconnecting');
    };

    es.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as
          | { type: 'added'; memo?: Memo }
          | { type: 'updated'; memo?: Memo }
          | { type: 'deleted'; id?: number };

        if (payload.type === 'added' && payload.memo) {
          const incoming = payload.memo;
          let wasNew = false;
          setMemos((prev) => {
            if (prev.some((m) => m.id === incoming.id)) return prev;
            wasNew = true;
            return sortMemos([incoming, ...prev]);
          });
          if (wasNew) {
            setFreshIds((prev) => new Set(prev).add(incoming.id));
            setTimeout(() => {
              setFreshIds((prev) => {
                const next = new Set(prev);
                next.delete(incoming.id);
                return next;
              });
            }, 3500);
            if (
              currentPageRef.current > 1 ||
              (typeof window !== 'undefined' && window.scrollY > 220)
            ) {
              setPendingNewCount((c) => c + 1);
            }
          }
        } else if (payload.type === 'updated' && payload.memo) {
          const updated = payload.memo;
          setMemos((prev) =>
            sortMemos(prev.map((m) => (m.id === updated.id ? updated : m)))
          );
        } else if (
          payload.type === 'deleted' &&
          typeof payload.id === 'number'
        ) {
          setMemos((prev) => prev.filter((m) => m.id !== payload.id));
        }
      } catch {
        // 忽略非 JSON 心跳或异常帧
      }
    };

    const onVisibilityOrOnline = () => {
      if (document.visibilityState === 'visible') {
        fetchMemos();
      }
    };
    const onScroll = () => {
      if (window.scrollY <= 120 && currentPageRef.current === 1) {
        setPendingNewCount(0);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityOrOnline);
    window.addEventListener('online', onVisibilityOrOnline);
    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      es.close();
      document.removeEventListener('visibilitychange', onVisibilityOrOnline);
      window.removeEventListener('online', onVisibilityOrOnline);
      window.removeEventListener('scroll', onScroll);
    };
  }, [fetchMemos]);

  /** 同步 contentEditable DOM 到序列化文本与可见字数 */
  const syncEditorContent = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    const serialized = serializeEditorDomToMemo(el);
    const plain = (el.innerText || '').replace(/\u200B/g, '').replace(/\n$/, '');
    setInputValue(serialized);
    setVisibleLength(plain.length);
  }, []);

  /** 实时检测当前光标/选区的激活样式（高亮工具栏按钮） */
  const syncActiveToolbarState = useCallback(() => {
    const el = editorRef.current;
    if (!el || typeof window === 'undefined') return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return;

    try {
      setActiveMarks({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        strike: document.queryCommandState('strikeThrough'),
      });
    } catch {
      // 忽略部分浏览器不支持的查询
    }

    let cur: Node | null = sel.anchorNode;
    let foundSize: MemoFontSize = 'base';
    let foundColor: MemoFontColor = 'default';
    while (cur && cur !== el) {
      if (cur.nodeType === 1) {
        const elem = cur as HTMLElement;
        const s = elem.getAttribute('data-memo-size') as MemoFontSize | null;
        if (s && foundSize === 'base') foundSize = s;
        const c = elem.getAttribute('data-memo-color') as MemoFontColor | null;
        if (c && foundColor === 'default') foundColor = c;
      }
      cur = cur.parentNode;
    }
    setActiveFontSize(foundSize);
    setActiveFontColor(foundColor);
  }, []);

  useEffect(() => {
    document.addEventListener('selectionchange', syncActiveToolbarState);
    return () =>
      document.removeEventListener('selectionchange', syncActiveToolbarState);
  }, [syncActiveToolbarState]);

  const isReadOnlyBlocked = readOnlyForUsers && !isAdmin;

  const selectedTagCount = useMemo(
    () => memos.filter((m) => (m.tag || 'chat') === selectedTag).length,
    [memos, selectedTag]
  );

  const selectedTagLimit =
    selectedTag === 'chat' ? 0 : nonChatTagLimits[selectedTag] || 0;

  const isSelectedTagFull =
    selectedTag !== 'chat' &&
    selectedTagLimit > 0 &&
    selectedTagCount >= selectedTagLimit;

  const isComposeBlocked = isReadOnlyBlocked || (isSelectedTagFull && !isOwner);

  const remainingQuota = useMemo(() => {
    if (rateLimit.exempt || rateLimit.count <= 0 || rateLimit.windowMinutes <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    const cutoff = nowMs - rateLimit.windowMinutes * 60 * 1000;
    const recent = recentPostTimes.filter((t) => t > cutoff);
    return Math.max(0, rateLimit.count - recent.length);
  }, [recentPostTimes, nowMs, rateLimit]);

  const filteredMemos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memos.filter((m) => {
      const mTag: MemoTag = m.tag || 'chat';
      if (filterTag !== 'all' && mTag !== filterTag) return false;
      if (!q) return true;
      return (
        stripMemoFormatting(m.content).toLowerCase().includes(q) ||
        (m.username || '').toLowerCase().includes(q) ||
        (m.reply_to?.excerpt || '').toLowerCase().includes(q)
      );
    });
  }, [memos, filterTag, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredMemos.length / pageSize));

  // 切换标签或搜索词时回到第 1 页
  useEffect(() => {
    setCurrentPage(1);
  }, [filterTag, searchQuery]);

  // 删除记录导致总页数缩减时自动回退至有效末页
  useEffect(() => {
    setCurrentPage((prev) => (prev > totalPages ? totalPages : prev));
  }, [totalPages]);

  const paginatedMemos = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredMemos.slice(start, start + pageSize);
  }, [filteredMemos, currentPage, pageSize]);

  const paginationItems = useMemo(
    () => buildPaginationItems(currentPage, totalPages),
    [currentPage, totalPages]
  );

  const goToPage = useCallback(
    (page: number) => {
      const next = Math.min(Math.max(1, page), totalPages);
      setCurrentPage(next);
      if (next === 1) {
        setPendingNewCount(0);
      }
      if (listTopRef.current) {
        listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [totalPages]
  );

  /** 确保光标位于编辑区内部；若当前未聚焦则将光标移至末尾 */
  const ensureSelectionInEditor = useCallback((): Range | null => {
    const el = editorRef.current;
    if (!el || typeof window === 'undefined') return null;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return null;
    if (sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      return sel.getRangeAt(0);
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  }, []);

  /** 对选区直接切换原生所见即所得样式（加粗 / 倾斜 / 下划线 / 删除线） */
  const execBasicFormat = useCallback(
    (command: 'bold' | 'italic' | 'underline' | 'strikeThrough') => {
      ensureSelectionInEditor();
      document.execCommand(command, false);
      if (errorMessage) setErrorMessage(null);
      syncEditorContent();
      syncActiveToolbarState();
    },
    [ensureSelectionInEditor, errorMessage, syncEditorContent, syncActiveToolbarState]
  );

  /** 对选区或光标位置直接应用字号 / 颜色 Span，输入框内即时渲染真实效果 */
  const applyInlineStyleSpan = useCallback(
    (
      attrName: 'data-memo-size' | 'data-memo-color',
      attrValue: string,
      className: string,
      isReset: boolean
    ) => {
      const range = ensureSelectionInEditor();
      const sel = window.getSelection();
      if (!range || !sel) return;

      const unwrapSameAttr = (container: DocumentFragment) => {
        const nested = Array.from(container.querySelectorAll(`[${attrName}]`));
        for (const node of nested) {
          const parent = node.parentNode;
          if (!parent) continue;
          while (node.firstChild) {
            parent.insertBefore(node.firstChild, node);
          }
          parent.removeChild(node);
        }
      };

      if (!range.collapsed) {
        const frag = range.extractContents();
        unwrapSameAttr(frag);

        if (isReset) {
          const firstChild = frag.firstChild;
          const lastChild = frag.lastChild;
          range.insertNode(frag);
          if (firstChild && lastChild) {
            const nextRange = document.createRange();
            nextRange.setStartBefore(firstChild);
            nextRange.setEndAfter(lastChild);
            sel.removeAllRanges();
            sel.addRange(nextRange);
          }
        } else {
          const span = document.createElement('span');
          span.setAttribute(attrName, attrValue);
          span.className = className;
          span.appendChild(frag);
          range.insertNode(span);
          const nextRange = document.createRange();
          nextRange.selectNodeContents(span);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        }
      } else if (!isReset) {
        // 未选中文字时在光标处插入带零宽字符的样式容器，接下来键入的文字即时生效
        const span = document.createElement('span');
        span.setAttribute(attrName, attrValue);
        span.className = className;
        const zwsp = document.createTextNode('\u200B');
        span.appendChild(zwsp);
        range.insertNode(span);
        const nextRange = document.createRange();
        nextRange.setStart(zwsp, 1);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }

      if (errorMessage) setErrorMessage(null);
      syncEditorContent();
      syncActiveToolbarState();
    },
    [ensureSelectionInEditor, errorMessage, syncEditorContent, syncActiveToolbarState]
  );

  const applyFontSize = useCallback(
    (size: MemoFontSize) => {
      setActiveFontSize(size);
      applyInlineStyleSpan(
        'data-memo-size',
        size,
        FONT_SIZE_CLASS[size],
        size === 'base'
      );
    },
    [applyInlineStyleSpan]
  );

  const applyFontColor = useCallback(
    (color: MemoFontColor) => {
      setActiveFontColor(color);
      applyInlineStyleSpan(
        'data-memo-color',
        color,
        FONT_COLOR_CLASS[color],
        color === 'default'
      );
    },
    [applyInlineStyleSpan]
  );

  const readingMemo = useMemo(
    () =>
      readingMemoId === null
        ? null
        : memos.find((m) => m.id === readingMemoId) ?? null,
    [memos, readingMemoId]
  );

  // 若全屏阅读中的Write Chat被 SSE 删除，自动关闭弹窗并提示
  useEffect(() => {
    if (readingMemoId !== null && !loading && !readingMemo) {
      setReadingMemoId(null);
      showToast('该Write Chat已被删除');
    }
  }, [readingMemoId, readingMemo, loading, showToast]);

  // 全屏阅读时锁定底层滚动并支持 Esc 退出
  useEffect(() => {
    if (readingMemoId === null) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setReadingMemoId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [readingMemoId]);

  const getTagLabel = useCallback(
    (tagKey: MemoTag) =>
      tagLabels[tagKey] || TAG_META[tagKey]?.label || TAG_META.chat.label,
    [tagLabels]
  );

  /** 同步编辑弹窗内的 contentEditable DOM */
  const syncEditEditorContent = useCallback(() => {
    const el = editEditorRef.current;
    if (!el) return;
    const serialized = serializeEditorDomToMemo(el);
    const plain = (el.innerText || '').replace(/\u200B/g, '').replace(/\n$/, '');
    setEditValue(serialized);
    setEditVisibleLength(plain.length);
  }, []);

  const syncEditToolbarState = useCallback(() => {
    const el = editEditorRef.current;
    if (!el || typeof window === 'undefined') return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !el.contains(sel.anchorNode)) return;

    try {
      setEditActiveMarks({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        strike: document.queryCommandState('strikeThrough'),
      });
    } catch {
      // 忽略部分浏览器不支持的查询
    }

    let cur: Node | null = sel.anchorNode;
    let foundSize: MemoFontSize = 'base';
    let foundColor: MemoFontColor = 'default';
    while (cur && cur !== el) {
      if (cur.nodeType === 1) {
        const elem = cur as HTMLElement;
        const sz = elem.getAttribute('data-memo-size') as MemoFontSize | null;
        if (sz && foundSize === 'base') foundSize = sz;
        const cl = elem.getAttribute('data-memo-color') as MemoFontColor | null;
        if (cl && foundColor === 'default') foundColor = cl;
      }
      cur = cur.parentNode;
    }
    setEditActiveFontSize(foundSize);
    setEditActiveFontColor(foundColor);
  }, []);

  const ensureSelectionInEditEditor = useCallback((): Range | null => {
    const el = editEditorRef.current;
    if (!el || typeof window === 'undefined') return null;
    el.focus();
    const sel = window.getSelection();
    if (!sel) return null;
    if (sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      return sel.getRangeAt(0);
    }
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  }, []);

  const execEditBasicFormat = useCallback(
    (command: 'bold' | 'italic' | 'underline' | 'strikeThrough') => {
      ensureSelectionInEditEditor();
      document.execCommand(command, false);
      if (editError) setEditError(null);
      syncEditEditorContent();
      syncEditToolbarState();
    },
    [ensureSelectionInEditEditor, editError, syncEditEditorContent, syncEditToolbarState]
  );

  const applyEditInlineStyleSpan = useCallback(
    (
      attrName: 'data-memo-size' | 'data-memo-color',
      attrValue: string,
      className: string,
      isReset: boolean
    ) => {
      const range = ensureSelectionInEditEditor();
      const sel = window.getSelection();
      if (!range || !sel) return;

      const unwrapSameAttr = (container: DocumentFragment) => {
        const nested = Array.from(container.querySelectorAll(`[${attrName}]`));
        for (const node of nested) {
          const parent = node.parentNode;
          if (!parent) continue;
          while (node.firstChild) {
            parent.insertBefore(node.firstChild, node);
          }
          parent.removeChild(node);
        }
      };

      if (!range.collapsed) {
        const frag = range.extractContents();
        unwrapSameAttr(frag);
        if (isReset) {
          const firstChild = frag.firstChild;
          const lastChild = frag.lastChild;
          range.insertNode(frag);
          if (firstChild && lastChild) {
            const nextRange = document.createRange();
            nextRange.setStartBefore(firstChild);
            nextRange.setEndAfter(lastChild);
            sel.removeAllRanges();
            sel.addRange(nextRange);
          }
        } else {
          const span = document.createElement('span');
          span.setAttribute(attrName, attrValue);
          span.className = className;
          span.appendChild(frag);
          range.insertNode(span);
          const nextRange = document.createRange();
          nextRange.selectNodeContents(span);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        }
      } else if (!isReset) {
        const span = document.createElement('span');
        span.setAttribute(attrName, attrValue);
        span.className = className;
        const zwsp = document.createTextNode('\u200B');
        span.appendChild(zwsp);
        range.insertNode(span);
        const nextRange = document.createRange();
        nextRange.setStart(zwsp, 1);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }

      if (editError) setEditError(null);
      syncEditEditorContent();
      syncEditToolbarState();
    },
    [ensureSelectionInEditEditor, editError, syncEditEditorContent, syncEditToolbarState]
  );

  const openEditModal = useCallback((memo: Memo) => {
    setEditingMemo(memo);
    setEditTag(memo.tag || 'chat');
    setEditValue(memo.content);
    setEditVisibleLength(stripMemoFormatting(memo.content).length);
    setEditError(null);
    setEditActiveMarks({ bold: false, italic: false, underline: false, strike: false });
    setEditActiveFontSize('base');
    setEditActiveFontColor('default');
  }, []);

  // 打开编辑弹窗时安全回填所见即所得 DOM，并锁定背景滚动与支持 Esc 关闭
  useEffect(() => {
    if (!editingMemo) return;
    const el = editEditorRef.current;
    if (el) {
      populateEditorDomFromMemo(el, editingMemo.content);
      syncEditEditorContent();
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editSubmitting) {
        setEditingMemo(null);
      }
    };
    document.addEventListener('selectionchange', syncEditToolbarState);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('selectionchange', syncEditToolbarState);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [editingMemo, editSubmitting, syncEditEditorContent, syncEditToolbarState]);

  const handleSaveEdit = async () => {
    if (!editingMemo || editSubmitting) return;
    const trimmed = editValue.trim();
    if (!trimmed) {
      setEditError('Write Chat 内容不能为空');
      return;
    }
    if (trimmed.length > MEMO_MAX_CONTENT_LENGTH) {
      setEditError(`内容超长，最多允许 ${MEMO_MAX_CONTENT_LENGTH} 个字符`);
      return;
    }

    setEditSubmitting(true);
    setEditError(null);
    try {
      const res = await fetch('/api/memos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingMemo.id,
          content: trimmed,
          tag: editTag,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.memo) {
        const updated: Memo = data.memo;
        setMemos((prev) =>
          sortMemos(prev.map((m) => (m.id === updated.id ? updated : m)))
        );
        setEditingMemo(null);
        showToast('Write Chat 已更新');
      } else {
        setEditError(data.error || '保存失败，请稍后再试');
      }
    } catch (e) {
      console.error('编辑 Write Chat 失败', e);
      setEditError('网络请求异常，请稍后再试');
    } finally {
      setEditSubmitting(false);
    }
  };

  // 添加 Write Chat
  const handleAddMemo = async () => {
    if (isComposeBlocked) return;
    const content = inputValue.trim();
    if (!content || isSubmitting || content.length > MEMO_MAX_CONTENT_LENGTH) return;

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const res = await fetch('/api/memos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content,
          tag: selectedTag,
          ...(replyTarget ? { replyToId: replyTarget.id } : {}),
        }),
      });

      const data = await res.json();

      if (res.ok) {
        if (editorRef.current) {
          editorRef.current.textContent = '';
        }
        setInputValue('');
        setVisibleLength(0);
        setReplyTarget(null);
        setActiveMarks({ bold: false, italic: false, underline: false, strike: false });
        setActiveFontSize('base');
        setActiveFontColor('default');
        setRecentPostTimes((prev) =>
          [...prev, Date.now()].slice(-Math.max(4, rateLimit.count + 2))
        );
        if (data.memo) {
          const created: Memo = data.memo;
          setMemos((prev) =>
            prev.some((m) => m.id === created.id)
              ? prev
              : sortMemos([created, ...prev])
          );
          setCurrentPage(1);
        } else {
          fetchMemos();
        }
        showToast('Write Chat已发布');
      } else {
        setErrorMessage(data.error || '添加失败，请稍后再试');
      }
    } catch (e) {
      console.error('添加失败', e);
      setErrorMessage('网络请求异常，请稍后再试');
    } finally {
      setIsSubmitting(false);
    }
  };

  // 更新便利贴（置顶 / 状态标记 / 表情回应）
  const handlePatchMemo = async (
    id: number,
    patch: {
      pinned?: boolean;
      status?: MemoStatus | null;
      toggleReaction?: MemoReactionKey;
    }
  ) => {
    try {
      const res = await fetch('/api/memos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...patch }),
      });
      const data = await res.json();
      if (res.ok && data.memo) {
        const updated: Memo = data.memo;
        setMemos((prev) =>
          sortMemos(prev.map((m) => (m.id === updated.id ? updated : m)))
        );
        if (patch.pinned !== undefined) {
          showToast(patch.pinned ? '已置顶Write Chat' : '已取消置顶');
        } else if (patch.status !== undefined) {
          showToast(
            patch.status === 'fulfilled'
              ? '已标记为「已补源」'
              : patch.status === 'resolved'
                ? '已标记为「已修复」'
                : '已清除状态标记'
          );
        }
      } else {
        showToast(data.error || '操作失败', 'error');
      }
    } catch (e) {
      console.error('更新失败', e);
      showToast('网络请求异常，请稍后再试', 'error');
    }
  };

  // 删除便利贴（两步确认防误触）
  const handleDeleteClick = async (id: number) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = setTimeout(() => setConfirmDeleteId(null), 3200);
      return;
    }

    setConfirmDeleteId(null);
    try {
      const res = await fetch('/api/memos', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });

      if (res.ok) {
        setMemos((prev) => prev.filter((m) => m.id !== id));
        showToast('Write Chat已删除');
      } else {
        const data = await res.json().catch(() => ({}));
        showToast(data.error || '删除失败', 'error');
      }
    } catch (e) {
      console.error('删除失败', e);
      showToast('网络请求异常，请稍后再试', 'error');
    }
  };

  const handleCopyUsername = async (username: string) => {
    try {
      await navigator.clipboard.writeText(username);
      setCopiedUser(username);
      showToast(`已复制用户名：${username}`);
      setTimeout(() => setCopiedUser(null), 1500);
    } catch {
      showToast('复制失败，请手动复制', 'error');
    }
  };

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const scrollToTop = () => {
    setCurrentPage(1);
    setPendingNewCount(0);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <PageLayout activePath="/memo">
      <div className="flex flex-col gap-5 pt-6 pb-16 px-4 sm:px-5 lg:px-[3rem] 2xl:px-20 max-w-6xl mx-auto min-h-[calc(100vh-80px)]">
        {/* 轻量 Toast 通知 */}
        {toast && (
          <div className="fixed top-5 right-5 z-50">
            <div
              className={`px-4 py-2.5 rounded-xl text-sm font-medium shadow-lg backdrop-blur-md border transition-all ${
                toast.tone === 'error'
                  ? 'bg-red-50/95 text-red-700 border-red-200 dark:bg-red-950/90 dark:text-red-200 dark:border-red-800'
                  : 'bg-gray-900/90 text-white border-gray-700 dark:bg-gray-100/95 dark:text-gray-900 dark:border-gray-300'
              }`}
            >
              {toast.message}
            </div>
          </div>
        )}

        {/* 向下翻阅时的新Write Chat悬浮提醒胶囊 */}
        {pendingNewCount > 0 && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40">
            <button
              onClick={scrollToTop}
              className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium shadow-lg transition-transform hover:scale-105 cursor-pointer"
            >
              <ArrowUp size={14} />
              收到 {pendingNewCount} 条新Write Chat ·{' '}
              {currentPage > 1 ? '回到第 1 页查看' : '点击查看'}
            </button>
          </div>
        )}

        {/* 输入区容器 */}
        <div className="w-full flex flex-col items-center z-20 mt-1">
          <div className="w-full max-w-4xl bg-white dark:bg-[#1E232D] rounded-3xl shadow-[0_8px_30px_rgb(0,0,0,0.06)] dark:shadow-[0_8px_30px_rgb(0,0,0,0.4)] border border-gray-100 dark:border-gray-800 p-3 sm:p-4 transition-all duration-300 focus-within:shadow-[0_8px_40px_rgb(0,0,0,0.12)] dark:focus-within:shadow-[0_8px_40px_rgb(0,0,0,0.6)]">
            {/* 顶部条：记录计数 + 实时连接呼吸灯 + 分类标签选择 */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2 border-b border-gray-100 dark:border-gray-800/80">
              <div className="flex items-center gap-3 select-none">
                <span className="text-xs sm:text-sm font-medium text-gray-500 dark:text-gray-400">
                  {memos.length} 条记录
                </span>
                <span className="inline-flex items-center gap-1.5 text-[11px] text-gray-400 dark:text-gray-500">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      streamStatus === 'connected'
                        ? 'bg-emerald-500 animate-pulse'
                        : streamStatus === 'reconnecting'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-gray-400'
                    }`}
                  />
                  {streamStatus === 'connected'
                    ? '实时同步'
                    : streamStatus === 'reconnecting'
                      ? '连接中'
                      : '本地模式'}
                </span>
                {selectedTag !== 'chat' && selectedTagLimit > 0 && (
                  <span
                    className={`text-[11px] font-mono px-2 py-0.5 rounded-full ${
                      isSelectedTagFull
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 font-semibold'
                        : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
                    }`}
                  >
                    {getTagLabel(selectedTag)} {selectedTagCount} / {selectedTagLimit}
                  </span>
                )}
              </div>

              {/* 发布分类标签 */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {TAG_ORDER.map((tagKey) => {
                  const meta = TAG_META[tagKey];
                  const active = selectedTag === tagKey;
                  return (
                    <button
                      key={tagKey}
                      type="button"
                      onClick={() => setSelectedTag(tagKey)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                        active
                          ? meta.activeClass
                          : `${meta.pillClass} opacity-75 hover:opacity-100`
                      }`}
                    >
                      {getTagLabel(tagKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 只读维护模式或非闲聊分类满额提示条 */}
            {isReadOnlyBlocked ? (
              <div className="mb-2.5 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
                <AlertCircle size={14} className="flex-shrink-0" />
                <span>当前站长已开启只读维护模式，暂不支持普通用户发布新内容。</span>
              </div>
            ) : isSelectedTagFull ? (
              <div className="mb-2.5 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
                <AlertCircle size={14} className="flex-shrink-0" />
                <span>
                  {isOwner
                    ? `「${getTagLabel(selectedTag)}」分类已达上限（${selectedTagCount} / ${selectedTagLimit}），站长账号不受限制仍可继续发布。`
                    : `「${getTagLabel(selectedTag)}」分类已达上限（${selectedTagCount} / ${selectedTagLimit}），暂不支持继续发布，请切换其他分类或联系站长清理旧记录。`}
                </span>
              </div>
            ) : null}

            {/* 单层回复引用预览条 */}
            {replyTarget && (
              <div className="flex items-center justify-between gap-2 mb-2 px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800/70 text-xs text-gray-600 dark:text-gray-300">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Reply size={13} className="flex-shrink-0 text-violet-500" />
                  <span className="font-medium flex-shrink-0">
                    回复 @{replyTarget.username || '匿名用户'}：
                  </span>
                  <span className="truncate opacity-80">{replyTarget.content}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyTarget(null)}
                  className="p-0.5 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 cursor-pointer"
                  title="取消回复"
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {/* 所见即所得文字格式化工具栏（onMouseDown preventDefault 防止丢失选区） */}
            <div className="flex flex-wrap items-center gap-1 pb-2 mb-2 border-b border-gray-100/80 dark:border-gray-800/60 select-none">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execBasicFormat('bold')}
                title="加粗 (Ctrl+B)"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  activeMarks.bold
                    ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                    : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                }`}
              >
                <Bold size={15} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execBasicFormat('italic')}
                title="倾斜 (Ctrl+I)"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  activeMarks.italic
                    ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                    : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                }`}
              >
                <Italic size={15} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execBasicFormat('underline')}
                title="下划线 (Ctrl+U)"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  activeMarks.underline
                    ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                    : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                }`}
              >
                <Underline size={15} />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execBasicFormat('strikeThrough')}
                title="删除线"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                  activeMarks.strike
                    ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                    : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                }`}
              >
                <Strikethrough size={15} />
              </button>

              <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />

              <div className="inline-flex items-center gap-1">
                <Type
                  size={14}
                  className="text-gray-400 dark:text-gray-500 mr-0.5"
                />
                {FONT_SIZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyFontSize(opt.value)}
                    title={`文字大小：${opt.label}`}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      activeFontSize === opt.value
                        ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                        : 'text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />

              <div className="inline-flex items-center gap-1.5">
                <Palette
                  size={14}
                  className="text-gray-400 dark:text-gray-500 mr-0.5"
                />
                {FONT_COLOR_OPTIONS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyFontColor(c.value)}
                    title={`文字颜色：${c.label}`}
                    aria-label={`文字颜色：${c.label}`}
                    className={`w-4 h-4 rounded-full transition-transform cursor-pointer hover:scale-110 ${c.swatchClass} ${
                      activeFontColor === c.value
                        ? 'ring-2 ring-offset-2 ring-violet-500 dark:ring-offset-[#1E232D]'
                        : 'opacity-80 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* 所见即所得富文本输入区 + 发布按钮 */}
            <div className="flex items-end gap-2">
              <div className="relative flex-1 min-w-0">
                {visibleLength === 0 && (
                  <div className="pointer-events-none absolute inset-0 py-2 px-1 text-base text-gray-400 dark:text-gray-500 truncate select-none">
                    {selectedTag === 'chat'
                      ? 'Write Chat...'
                      : `发布「${getTagLabel(selectedTag)}」Write Chat...`}
                  </div>
                )}
                <div
                  ref={editorRef}
                  contentEditable={!isComposeBlocked}
                  suppressContentEditableWarning
                  role="textbox"
                  aria-multiline="true"
                  aria-label="Write Chat输入框"
                  onInput={() => {
                    syncEditorContent();
                    if (errorMessage) setErrorMessage(null);
                  }}
                  onKeyUp={syncActiveToolbarState}
                  onMouseUp={syncActiveToolbarState}
                  onPaste={(e) => {
                    // 仅粘贴纯文本，防止外部网页带入脏 HTML 或内联样式
                    e.preventDefault();
                    const plainText = e.clipboardData.getData('text/plain');
                    if (plainText) {
                      document.execCommand('insertText', false, plainText);
                      syncEditorContent();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                      const k = e.key.toLowerCase();
                      if (k === 'b') {
                        e.preventDefault();
                        execBasicFormat('bold');
                        return;
                      }
                      if (k === 'i') {
                        e.preventDefault();
                        execBasicFormat('italic');
                        return;
                      }
                      if (k === 'u') {
                        e.preventDefault();
                        execBasicFormat('underline');
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleAddMemo();
                    }
                  }}
                  className="min-h-[42px] max-h-[180px] overflow-y-auto py-2 px-1 text-[15px] leading-relaxed text-gray-900 dark:text-gray-100 outline-none break-words whitespace-pre-wrap [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-gray-200 dark:[&::-webkit-scrollbar-thumb]:bg-gray-700 [&::-webkit-scrollbar-thumb]:rounded-full"
                />
              </div>

              <button
                onClick={handleAddMemo}
                disabled={
                  isComposeBlocked ||
                  !inputValue.trim() ||
                  isSubmitting ||
                  inputValue.length > MEMO_MAX_CONTENT_LENGTH
                }
                title={
                  isReadOnlyBlocked
                    ? '只读维护模式中'
                    : isSelectedTagFull && !isOwner
                      ? '当前分类已达上限'
                      : '发布记录'
                }
                className={`p-1 rounded-full transition-all duration-300 flex-shrink-0 ${
                  !isComposeBlocked &&
                  inputValue.trim() &&
                  !isSubmitting &&
                  inputValue.length <= MEMO_MAX_CONTENT_LENGTH
                    ? 'hover:scale-110 active:scale-95 opacity-100 drop-shadow-md cursor-pointer'
                    : 'opacity-40 grayscale cursor-not-allowed'
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/logo.png"
                  alt="Logo 保存"
                  className={`w-9 h-9 object-contain transition-transform ${isSubmitting ? 'animate-pulse' : ''}`}
                />
              </button>
            </div>
          </div>

          {/* 快捷键提示、冷却余量、错误反馈与字数统计 */}
          <div className="mt-2.5 w-full max-w-4xl flex flex-wrap justify-between items-center gap-2 px-3 text-[11px] text-gray-400 dark:text-gray-500 tracking-wide select-none">
            <div className="flex flex-wrap items-center gap-2.5">
              <span>
                按 <span className="font-semibold">Enter</span> 发布，
                <span className="font-semibold">Shift + Enter</span> 换行
              </span>
              {!rateLimit.exempt && remainingQuota === 0 && (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  {rateLimit.windowMinutes} 分钟内限发 {rateLimit.count} 条（冷却中）
                </span>
              )}
              {errorMessage && (
                <span className="flex items-center gap-1 text-red-500 font-medium">
                  <AlertCircle size={13} />
                  {errorMessage}
                </span>
              )}
            </div>
            <span
              className={`font-mono transition-colors duration-300 ${
                inputValue.length >= MEMO_MAX_CONTENT_LENGTH ? 'text-red-500 dark:text-red-400 font-bold' : 'opacity-70'
              }`}
            >
              {visibleLength} / {MEMO_MAX_CONTENT_LENGTH}
            </span>
          </div>
        </div>

        {/* 筛选与站内关键词过滤条 */}
        <div
          ref={listTopRef}
          className="w-full max-w-4xl mx-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 scroll-mt-4"
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setFilterTag('all')}
              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                filterTag === 'all'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-700'
              }`}
            >
              全部 ({memos.length})
            </button>
            {TAG_ORDER.map((tagKey) => {
              const count = memos.filter((m) => (m.tag || 'chat') === tagKey).length;
              const active = filterTag === tagKey;
              return (
                <button
                  key={tagKey}
                  type="button"
                  onClick={() => setFilterTag(tagKey)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? TAG_META[tagKey].activeClass
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-700'
                  }`}
                >
                  {getTagLabel(tagKey)}
                  {count > 0 ? ` (${count})` : ''}
                </button>
              );
            })}
          </div>

          <div className="relative sm:w-56">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选Write Chat或用户名..."
              className="w-full pl-8 pr-7 py-1.5 text-xs rounded-full bg-gray-100/90 dark:bg-[#1E232D] border border-transparent focus:border-violet-400 dark:focus:border-violet-500 text-gray-800 dark:text-gray-200 placeholder-gray-400 outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* 纵向逐条显示区 */}
        <div className="w-full max-w-4xl mx-auto">
          {loading ? (
            <div className="flex flex-col gap-4">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="bg-gray-100 dark:bg-gray-800/50 h-32 rounded-2xl animate-pulse"
                />
              ))}
            </div>
          ) : filteredMemos.length === 0 ? (
            <div className="text-center py-20">
              <span className="text-5xl mb-3 block opacity-30 grayscale filter">📝</span>
              <p className="text-gray-500 dark:text-gray-400 text-base font-medium">
                {memos.length === 0 ? 'Write Chat' : '当前筛选条件下暂无Write Chat'}
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-4">
              {paginatedMemos.map((memo) => {
                const tagKey: MemoTag = memo.tag || 'chat';
                const tagMeta = TAG_META[tagKey] || TAG_META.chat;
                const displayName = memo.username || memo.user_id || '匿名用户';
                const isFresh = freshIds.has(memo.id);
                const isExpanded = expandedIds.has(memo.id);
                const plainContent = stripMemoFormatting(memo.content);
                const isLong =
                  plainContent.length > FULLSCREEN_CHAR_THRESHOLD ||
                  plainContent.split('\n').length > FULLSCREEN_LINE_THRESHOLD;
                const playLinks = extractInternalPlayLinks(memo.content);
                const nextAdminStatus: MemoStatus | null =
                  memo.status
                    ? null
                    : tagKey === 'request'
                      ? 'fulfilled'
                      : 'resolved';

                return (
                  <div
                    key={memo.id}
                    className={`group relative bg-white dark:bg-[#1E232D] p-5 sm:p-6 rounded-2xl shadow-sm hover:shadow-md border transition-all duration-300 flex flex-col ${
                      memo.pinned
                        ? 'border-violet-300/80 dark:border-violet-500/40 ring-1 ring-violet-200/40 dark:ring-violet-500/20'
                        : isFresh
                          ? 'border-emerald-300 dark:border-emerald-600/60 bg-emerald-50/30 dark:bg-emerald-950/15'
                          : 'border-gray-100 dark:border-gray-700/50'
                    }`}
                  >
                    {/* 作者信息与徽章头部 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3 pb-2.5 border-b border-gray-100/70 dark:border-gray-700/40">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div
                          className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold ${getAvatarClass(displayName)}`}
                        >
                          {memo.username ? (
                            memo.username[0].toUpperCase()
                          ) : (
                            <User size={13} />
                          )}
                        </div>
                        <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
                          {displayName}
                        </span>

                        {memo.role === 'owner' && (
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300">
                            站长
                          </span>
                        )}
                        {memo.role === 'admin' && (
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300">
                            管理
                          </span>
                        )}

                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${tagMeta.pillClass}`}
                        >
                          {getTagLabel(tagKey)}
                        </span>

                        {memo.pinned && (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300">
                            <Pin size={10} />
                            置顶
                          </span>
                        )}

                        {memo.status === 'fulfilled' && (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                            <CheckCircle2 size={11} />
                            已补源
                          </span>
                        )}
                        {memo.status === 'resolved' && (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-100 text-teal-700 dark:bg-teal-950/70 dark:text-teal-300">
                            <CheckCircle2 size={11} />
                            已修复
                          </span>
                        )}
                      </div>

                      {/* 管理操作：站长编辑 + 管理员复制用户名 / 置顶 / 标记状态 */}
                      {isAdmin && (
                        <div className="flex items-center gap-1 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                          {isOwner && (
                            <button
                              type="button"
                              onClick={() => openEditModal(memo)}
                              title="编辑 Write Chat"
                              className="p-1.5 rounded-lg text-gray-400 hover:text-violet-600 dark:hover:text-violet-300 hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer transition-colors"
                            >
                              <Pencil size={14} />
                            </button>
                          )}
                          {memo.username && (
                            <button
                              type="button"
                              onClick={() =>
                                handleCopyUsername(memo.username || '')
                              }
                              title="复制用户名"
                              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer"
                            >
                              {copiedUser === memo.username ? (
                                <Check size={14} className="text-emerald-500" />
                              ) : (
                                <Copy size={14} />
                              )}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              handlePatchMemo(memo.id, { pinned: !memo.pinned })
                            }
                            title={memo.pinned ? '取消置顶' : '置顶Write Chat'}
                            className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                              memo.pinned
                                ? 'text-violet-600 bg-violet-50 dark:bg-violet-950/50 dark:text-violet-300'
                                : 'text-gray-400 hover:text-violet-600 hover:bg-gray-100 dark:hover:bg-gray-800'
                            }`}
                          >
                            <Pin size={14} />
                          </button>
                          {(tagKey === 'request' ||
                            tagKey === 'bug' ||
                            memo.status) && (
                            <button
                              type="button"
                              onClick={() =>
                                handlePatchMemo(memo.id, {
                                  status: nextAdminStatus,
                                })
                              }
                              title={
                                memo.status
                                  ? '清除状态标记'
                                  : tagKey === 'request'
                                    ? '标记为已补源'
                                    : '标记为已修复'
                              }
                              className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                                memo.status
                                  ? 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 dark:text-emerald-300'
                                  : 'text-gray-400 hover:text-emerald-600 hover:bg-gray-100 dark:hover:bg-gray-800'
                              }`}
                            >
                              <CheckCircle2 size={14} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 单层引用回复摘要 */}
                    {memo.reply_to && (
                      <div className="mb-3 px-3 py-2 rounded-xl bg-gray-50 dark:bg-gray-800/60 border-l-2 border-violet-400 text-xs text-gray-500 dark:text-gray-400">
                        <span className="font-medium text-gray-700 dark:text-gray-300">
                          回复 @{memo.reply_to.username}：
                        </span>
                        <span className="break-words">{memo.reply_to.excerpt}</span>
                      </div>
                    )}

                    {/* 正文内容（安全富文本 + 超 440 字 / 8 行折叠与全屏阅读入口） */}
                    <div className="mb-3">
                      <p
                        className={`text-gray-700 dark:text-gray-300 text-[15px] leading-relaxed break-words whitespace-pre-wrap ${
                          isLong && !isExpanded ? 'line-clamp-[8]' : ''
                        }`}
                      >
                        <MemoRichText content={memo.content} />
                      </p>
                      {isLong && (
                        <div className="mt-2 flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => toggleExpand(memo.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline cursor-pointer"
                          >
                            {isExpanded ? (
                              <>
                                收起
                                <ChevronUp size={13} />
                              </>
                            ) : (
                              <>
                                展开全文
                                <ChevronDown size={13} />
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => setReadingMemoId(memo.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-violet-50 hover:bg-violet-100 text-violet-700 dark:bg-violet-950/50 dark:hover:bg-violet-900/60 dark:text-violet-300 transition-colors cursor-pointer"
                            title="进入全屏阅读模式"
                          >
                            <Maximize2 size={12} />
                            全屏阅读
                          </button>
                        </div>
                      )}
                    </div>

                    {/* 站内 /play 链接自动识别迷你影片胶囊 */}
                    {playLinks.length > 0 && (
                      <div className="flex flex-wrap gap-2 mb-3">
                        {playLinks.map((pl) => (
                          <Link
                            key={pl.href}
                            href={pl.href}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/40 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300 text-xs font-medium border border-violet-200/60 dark:border-violet-800/50 transition-colors"
                          >
                            <Film size={13} />
                            <span className="max-w-[220px] truncate">{pl.title}</span>
                            <span className="opacity-70">· 前往观看</span>
                          </Link>
                        ))}
                      </div>
                    )}

                    {/* 底部：表情回应 + 相对时间 + 回复 & 删除 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 mt-auto pt-3 border-t border-gray-50 dark:border-gray-700/50">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {REACTION_LIST.map((r) => {
                          const count = memo.reaction_counts?.[r.key] ?? 0;
                          const reacted = Boolean(
                            memo.my_reactions?.includes(r.key)
                          );
                          return (
                            <button
                              key={r.key}
                              type="button"
                              onClick={() =>
                                handlePatchMemo(memo.id, { toggleReaction: r.key })
                              }
                              title={r.label}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors cursor-pointer ${
                                reacted
                                  ? 'bg-violet-50 border-violet-300 text-violet-700 dark:bg-violet-950/60 dark:border-violet-600 dark:text-violet-300'
                                  : 'bg-gray-50/80 border-gray-200/70 text-gray-500 hover:bg-gray-100 dark:bg-gray-800/50 dark:border-gray-700/60 dark:text-gray-400 dark:hover:bg-gray-800'
                              }`}
                            >
                              <span>{r.emoji}</span>
                              {count > 0 && (
                                <span className="font-mono text-[11px]">
                                  {count}
                                </span>
                              )}
                            </button>
                          );
                        })}

                        <span
                          title={formatExactDate(memo.created_at)}
                          className="ml-1 text-xs text-gray-400 dark:text-gray-500 font-mono"
                        >
                          {formatRelativeDate(memo.created_at, nowMs)}
                        </span>
                        {memo.updated_at && memo.updated_at > memo.created_at && (
                          <span
                            title={`编辑于 ${formatExactDate(memo.updated_at)}`}
                            className="text-[11px] text-gray-400 dark:text-gray-500"
                          >
                            · 已编辑
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTarget(memo);
                            editorRef.current?.focus();
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-gray-400 hover:text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/40 dark:hover:text-violet-300 transition-colors cursor-pointer"
                          title="回复这条Write Chat"
                        >
                          <Reply size={14} />
                          <span className="hidden sm:inline">回复</span>
                        </button>

                        {Boolean(memo.is_owner) && (
                          <button
                            type="button"
                            onClick={() => handleDeleteClick(memo.id)}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs transition-colors cursor-pointer ${
                              confirmDeleteId === memo.id
                                ? 'bg-red-600 text-white font-medium'
                                : 'text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10'
                            }`}
                            title="删除这条记录"
                          >
                            <Trash2 size={14} />
                            {confirmDeleteId === memo.id && <span>确认删除</span>}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              </div>

              {/* 底部分页条（每页 40 条，圆形左右翻页按钮，最多显示 9 个数字页码 + ...） */}
              {totalPages > 1 && (
                <div className="mt-8 flex flex-col items-center gap-2.5 select-none">
                  <nav
                    aria-label="Memo 分页导航"
                    className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => goToPage(currentPage - 1)}
                      disabled={currentPage <= 1}
                      aria-label="上一页"
                      title="上一页"
                      className={`w-9 h-9 rounded-full flex items-center justify-center border transition-all ${
                        currentPage <= 1
                          ? 'border-gray-200 dark:border-gray-800 text-gray-300 dark:text-gray-600 cursor-not-allowed'
                          : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1E232D] text-gray-700 dark:text-gray-200 hover:border-violet-400 hover:text-violet-600 dark:hover:border-violet-500 dark:hover:text-violet-300 shadow-sm cursor-pointer'
                      }`}
                    >
                      <ChevronLeft size={16} />
                    </button>

                    {paginationItems.map((item, idx) =>
                      item === 'ellipsis' ? (
                        <span
                          key={`ellipsis-${idx}`}
                          className="w-8 h-9 flex items-center justify-center text-sm text-gray-400 dark:text-gray-500 font-medium"
                        >
                          ...
                        </span>
                      ) : (
                        <button
                          key={item}
                          type="button"
                          onClick={() => goToPage(item)}
                          aria-current={item === currentPage ? 'page' : undefined}
                          className={`min-w-[36px] h-9 px-2.5 rounded-full text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                            item === currentPage
                              ? 'bg-violet-600 text-white shadow-sm'
                              : 'bg-white dark:bg-[#1E232D] text-gray-600 dark:text-gray-300 border border-gray-200/80 dark:border-gray-700/80 hover:border-violet-400 hover:text-violet-600 dark:hover:border-violet-500 dark:hover:text-violet-300'
                          }`}
                        >
                          {item}
                        </button>
                      )
                    )}

                    <button
                      type="button"
                      onClick={() => goToPage(currentPage + 1)}
                      disabled={currentPage >= totalPages}
                      aria-label="下一页"
                      title="下一页"
                      className={`w-9 h-9 rounded-full flex items-center justify-center border transition-all ${
                        currentPage >= totalPages
                          ? 'border-gray-200 dark:border-gray-800 text-gray-300 dark:text-gray-600 cursor-not-allowed'
                          : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-[#1E232D] text-gray-700 dark:text-gray-200 hover:border-violet-400 hover:text-violet-600 dark:hover:border-violet-500 dark:hover:text-violet-300 shadow-sm cursor-pointer'
                      }`}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </nav>
                  <span className="text-[11px] text-gray-400 dark:text-gray-500">
                    第 {currentPage} / {totalPages} 页 · 每页 {pageSize} 条 · 共{' '}
                    {filteredMemos.length} 条
                  </span>
                </div>
              )}
            </>
          )}
        </div>

        {/* 站长专属：Write Chat 所见即所得编辑弹窗 */}
        {editingMemo && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="编辑 Write Chat"
            className="fixed inset-0 z-[700] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div className="w-full max-w-3xl bg-white dark:bg-[#1E232D] rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-700/80 flex flex-col max-h-[88vh] overflow-hidden">
              {/* 弹窗头部 */}
              <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-gray-100 dark:border-gray-800">
                <div className="flex items-center gap-2 min-w-0">
                  <Pencil size={16} className="text-violet-600 dark:text-violet-400 flex-shrink-0" />
                  <h2 className="text-sm sm:text-base font-semibold text-gray-900 dark:text-gray-100 truncate">
                    编辑 Write Chat
                  </h2>
                  <span className="text-xs text-gray-400 dark:text-gray-500 truncate">
                    @{editingMemo.username || editingMemo.user_id || '匿名用户'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={editSubmitting}
                  onClick={() => setEditingMemo(null)}
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer"
                  title="关闭 (Esc)"
                >
                  <X size={16} />
                </button>
              </div>

              {/* 分类标签选择 + 所见即所得工具栏 */}
              <div className="px-5 pt-3.5 pb-2 border-b border-gray-100 dark:border-gray-800 space-y-2.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs text-gray-500 dark:text-gray-400 mr-1">
                    分类标签：
                  </span>
                  {TAG_ORDER.map((tagKey) => {
                    const meta = TAG_META[tagKey];
                    const active = editTag === tagKey;
                    return (
                      <button
                        key={tagKey}
                        type="button"
                        onClick={() => setEditTag(tagKey)}
                        className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                          active
                            ? meta.activeClass
                            : `${meta.pillClass} opacity-75 hover:opacity-100`
                        }`}
                      >
                        {getTagLabel(tagKey)}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1 select-none">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execEditBasicFormat('bold')}
                    title="加粗 (Ctrl+B)"
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      editActiveMarks.bold
                        ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                        : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Bold size={15} />
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execEditBasicFormat('italic')}
                    title="倾斜 (Ctrl+I)"
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      editActiveMarks.italic
                        ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                        : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Italic size={15} />
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execEditBasicFormat('underline')}
                    title="下划线 (Ctrl+U)"
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      editActiveMarks.underline
                        ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                        : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Underline size={15} />
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execEditBasicFormat('strikeThrough')}
                    title="删除线"
                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                      editActiveMarks.strike
                        ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                        : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800'
                    }`}
                  >
                    <Strikethrough size={15} />
                  </button>

                  <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />

                  <div className="inline-flex items-center gap-1">
                    <Type size={14} className="text-gray-400 dark:text-gray-500 mr-0.5" />
                    {FONT_SIZE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setEditActiveFontSize(opt.value);
                          applyEditInlineStyleSpan(
                            'data-memo-size',
                            opt.value,
                            FONT_SIZE_CLASS[opt.value],
                            opt.value === 'base'
                          );
                        }}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                          editActiveFontSize === opt.value
                            ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300'
                            : 'text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="w-px h-4 bg-gray-200 dark:bg-gray-700 mx-1" />

                  <div className="inline-flex items-center gap-1.5">
                    <Palette size={14} className="text-gray-400 dark:text-gray-500 mr-0.5" />
                    {FONT_COLOR_OPTIONS.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setEditActiveFontColor(c.value);
                          applyEditInlineStyleSpan(
                            'data-memo-color',
                            c.value,
                            FONT_COLOR_CLASS[c.value],
                            c.value === 'default'
                          );
                        }}
                        title={`文字颜色：${c.label}`}
                        className={`w-4 h-4 rounded-full transition-transform cursor-pointer hover:scale-110 ${c.swatchClass} ${
                          editActiveFontColor === c.value
                            ? 'ring-2 ring-offset-2 ring-violet-500 dark:ring-offset-[#1E232D]'
                            : 'opacity-80 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* 富文本编辑区 */}
              <div className="flex-1 overflow-y-auto px-5 py-3">
                <div
                  ref={editEditorRef}
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-multiline="true"
                  aria-label="编辑 Write Chat 内容"
                  onInput={() => {
                    syncEditEditorContent();
                    if (editError) setEditError(null);
                  }}
                  onKeyUp={syncEditToolbarState}
                  onMouseUp={syncEditToolbarState}
                  onPaste={(e) => {
                    e.preventDefault();
                    const plainText = e.clipboardData.getData('text/plain');
                    if (plainText) {
                      document.execCommand('insertText', false, plainText);
                      syncEditEditorContent();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                      const k = e.key.toLowerCase();
                      if (k === 'b') {
                        e.preventDefault();
                        execEditBasicFormat('bold');
                      } else if (k === 'i') {
                        e.preventDefault();
                        execEditBasicFormat('italic');
                      } else if (k === 'u') {
                        e.preventDefault();
                        execEditBasicFormat('underline');
                      }
                    }
                  }}
                  className="min-h-[180px] max-h-[48vh] overflow-y-auto py-2 px-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/40 dark:bg-gray-900/40 text-[15px] leading-relaxed text-gray-900 dark:text-gray-100 outline-none focus:border-violet-400 dark:focus:border-violet-500 break-words whitespace-pre-wrap"
                />
              </div>

              {/* 弹窗底部操作栏 */}
              <div className="px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3 text-xs">
                  <span
                    className={`font-mono ${
                      editValue.length > MEMO_MAX_CONTENT_LENGTH
                        ? 'text-red-500 font-bold'
                        : 'text-gray-400 dark:text-gray-500'
                    }`}
                  >
                    {editVisibleLength} / {MEMO_MAX_CONTENT_LENGTH}
                  </span>
                  {editError && (
                    <span className="flex items-center gap-1 text-red-500 font-medium">
                      <AlertCircle size={13} />
                      {editError}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={editSubmitting}
                    onClick={() => setEditingMemo(null)}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 transition-colors cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={
                      editSubmitting ||
                      !editValue.trim() ||
                      editValue.length > MEMO_MAX_CONTENT_LENGTH
                    }
                    onClick={handleSaveEdit}
                    className="px-4 py-1.5 rounded-lg text-xs font-medium bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white transition-colors cursor-pointer"
                  >
                    {editSubmitting ? '保存中...' : '保存修改'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 全屏阅读模式弹窗（z-[700] 覆盖底部导航栏，右上角固定退出按钮，支持 Esc 退出） */}
        {readingMemo && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="全屏阅读Write Chat"
            className="fixed inset-0 z-[700] bg-white/95 dark:bg-[#0F111A]/95 backdrop-blur-xl flex flex-col"
          >
            {/* 顶部栏：作者信息 + 右上角退出按钮 */}
            <div className="flex items-center justify-between gap-3 px-5 sm:px-8 py-4 border-b border-gray-200/80 dark:border-gray-800 flex-shrink-0">
              <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-semibold flex-shrink-0 ${getAvatarClass(readingMemo.username || readingMemo.user_id)}`}
                >
                  {readingMemo.username ? (
                    readingMemo.username[0].toUpperCase()
                  ) : (
                    <User size={14} />
                  )}
                </div>
                <span className="text-sm sm:text-base font-semibold text-gray-900 dark:text-gray-100 truncate">
                  {readingMemo.username || readingMemo.user_id || '匿名用户'}
                </span>
                {readingMemo.role === 'owner' && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300">
                    站长
                  </span>
                )}
                {readingMemo.role === 'admin' && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300">
                    管理
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                    (TAG_META[readingMemo.tag || 'chat'] || TAG_META.chat)
                      .pillClass
                  }`}
                >
                  {getTagLabel(readingMemo.tag || 'chat')}
                </span>
                <span
                  title={formatExactDate(readingMemo.created_at)}
                  className="text-xs text-gray-400 dark:text-gray-500 font-mono"
                >
                  {formatExactDate(readingMemo.created_at)}
                </span>
                {readingMemo.updated_at &&
                  readingMemo.updated_at > readingMemo.created_at && (
                    <span
                      title={`编辑于 ${formatExactDate(readingMemo.updated_at)}`}
                      className="text-xs text-gray-400 dark:text-gray-500"
                    >
                      · 已编辑
                    </span>
                  )}
              </div>

              <button
                type="button"
                onClick={() => setReadingMemoId(null)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 text-xs sm:text-sm font-medium transition-colors flex-shrink-0 cursor-pointer"
                title="退出全屏 (Esc)"
              >
                <X size={16} />
                <span>退出全屏</span>
              </button>
            </div>

            {/* 正文全屏滚动阅读区 */}
            <div className="flex-1 overflow-y-auto px-5 sm:px-10 py-6 sm:py-8">
              <div className="max-w-4xl mx-auto">
                {readingMemo.reply_to && (
                  <div className="mb-5 px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border-l-2 border-violet-400 text-xs sm:text-sm text-gray-500 dark:text-gray-400">
                    <span className="font-medium text-gray-700 dark:text-gray-300">
                      回复 @{readingMemo.reply_to.username}：
                    </span>
                    <span className="break-words">
                      {readingMemo.reply_to.excerpt}
                    </span>
                  </div>
                )}

                <div className="text-gray-800 dark:text-gray-200 text-base sm:text-[17px] leading-8 break-words whitespace-pre-wrap">
                  <MemoRichText content={readingMemo.content} />
                </div>

                {(() => {
                  const fullPlayLinks = extractInternalPlayLinks(
                    readingMemo.content
                  );
                  if (fullPlayLinks.length === 0) return null;
                  return (
                    <div className="mt-6 flex flex-wrap gap-2">
                      {fullPlayLinks.map((pl) => (
                        <Link
                          key={pl.href}
                          href={pl.href}
                          onClick={() => setReadingMemoId(null)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/50 dark:hover:bg-violet-900/60 text-violet-700 dark:text-violet-300 text-xs sm:text-sm font-medium border border-violet-200/60 dark:border-violet-800/50 transition-colors"
                        >
                          <Film size={14} />
                          <span>{pl.title}</span>
                          <span className="opacity-70">· 前往观看</span>
                        </Link>
                      ))}
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* 底部互动栏 */}
            <div className="px-5 sm:px-8 py-3.5 border-t border-gray-200/80 dark:border-gray-800 flex items-center justify-between flex-shrink-0">
              <div className="flex items-center gap-2 flex-wrap">
                {REACTION_LIST.map((r) => {
                  const count = readingMemo.reaction_counts?.[r.key] ?? 0;
                  const reacted = Boolean(
                    readingMemo.my_reactions?.includes(r.key)
                  );
                  return (
                    <button
                      key={r.key}
                      type="button"
                      onClick={() =>
                        handlePatchMemo(readingMemo.id, {
                          toggleReaction: r.key,
                        })
                      }
                      title={r.label}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs border transition-colors cursor-pointer ${
                        reacted
                          ? 'bg-violet-50 border-violet-300 text-violet-700 dark:bg-violet-950/60 dark:border-violet-600 dark:text-violet-300'
                          : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100 dark:bg-gray-800/60 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800'
                      }`}
                    >
                      <span>{r.emoji}</span>
                      {count > 0 && (
                        <span className="font-mono text-[11px]">{count}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              <span className="text-xs text-gray-400 dark:text-gray-500">
                共 {stripMemoFormatting(readingMemo.content).length} 字 · 按 Esc 退出
              </span>
            </div>
          </div>
        )}
      </div>
    </PageLayout>
  );
}

export default function MemoPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center min-h-screen bg-gray-50 dark:bg-[#0F111A]">
          <div className="w-16 h-16 border-4 border-gray-900 dark:border-white border-t-transparent rounded-full animate-spin"></div>
        </div>
      }
    >
      <MemoPageClient />
    </Suspense>
  );
}

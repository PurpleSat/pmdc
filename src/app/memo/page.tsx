/* eslint-disable no-console */
'use client';

import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Film,
  Pin,
  Reply,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Memo, MemoReactionKey, MemoStatus, MemoTag } from '@/lib/types';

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
    label: '推剧',
    pillClass:
      'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    activeClass: 'bg-emerald-600 text-white',
  },
  request: {
    label: '求片',
    pillClass:
      'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
    activeClass: 'bg-violet-600 text-white',
  },
  bug: {
    label: '报错',
    pillClass:
      'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    activeClass: 'bg-amber-600 text-white',
  },
};

const TAG_ORDER: MemoTag[] = ['chat', 'recommend', 'request', 'bug'];

const REACTION_LIST: Array<{ key: MemoReactionKey; emoji: string; label: string }> = [
  { key: 'like', emoji: '👍', label: '赞同' },
  { key: 'fire', emoji: '🔥', label: '热门' },
  { key: 'movie', emoji: '🎬', label: '想看' },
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
  const [inputValue, setInputValue] = useState('');
  const [selectedTag, setSelectedTag] = useState<MemoTag>('chat');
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

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
            return sortMemos([incoming, ...prev].slice(0, 100));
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
            if (typeof window !== 'undefined' && window.scrollY > 220) {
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
      if (window.scrollY <= 120) {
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

  // 根据内容自动调整 textarea 高度
  useEffect(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
    }
  }, [inputValue]);

  const remainingQuota = useMemo(() => {
    const cutoff = nowMs - 10 * 60 * 1000;
    const recent = recentPostTimes.filter((t) => t > cutoff);
    return Math.max(0, 2 - recent.length);
  }, [recentPostTimes, nowMs]);

  const filteredMemos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memos.filter((m) => {
      const mTag: MemoTag = m.tag || 'chat';
      if (filterTag !== 'all' && mTag !== filterTag) return false;
      if (!q) return true;
      return (
        m.content.toLowerCase().includes(q) ||
        (m.username || '').toLowerCase().includes(q) ||
        (m.reply_to?.excerpt || '').toLowerCase().includes(q)
      );
    });
  }, [memos, filterTag, searchQuery]);

  // 添加便利贴
  const handleAddMemo = async () => {
    const content = inputValue.trim();
    if (!content || isSubmitting || content.length > 25600) return;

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
        setInputValue('');
        setReplyTarget(null);
        setRecentPostTimes((prev) => [...prev, Date.now()].slice(-4));
        if (data.memo) {
          const created: Memo = data.memo;
          setMemos((prev) =>
            prev.some((m) => m.id === created.id)
              ? prev
              : sortMemos([created, ...prev].slice(0, 100))
          );
        } else {
          fetchMemos();
        }
        showToast('留言已发布');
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
          showToast(patch.pinned ? '已置顶留言' : '已取消置顶');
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
        showToast('留言已删除');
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

        {/* 向下翻阅时的新留言悬浮提醒胶囊 */}
        {pendingNewCount > 0 && (
          <div className="fixed top-16 left-1/2 -translate-x-1/2 z-40">
            <button
              onClick={scrollToTop}
              className="flex items-center gap-1.5 px-4 py-2 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-medium shadow-lg transition-transform hover:scale-105 cursor-pointer"
            >
              <ArrowUp size={14} />
              收到 {pendingNewCount} 条新留言 · 点击查看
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
                      {meta.label}
                    </button>
                  );
                })}
              </div>
            </div>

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

            {/* 文本输入 + 发布按钮 */}
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                rows={1}
                maxLength={25600}
                className="flex-1 max-h-[160px] bg-transparent border-0 focus:ring-0 focus:border-transparent outline-none resize-none py-2 px-1 text-base text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-gray-200 dark:[&::-webkit-scrollbar-thumb]:bg-gray-700 [&::-webkit-scrollbar-thumb]:rounded-full"
                placeholder={
                  selectedTag === 'request'
                    ? '写下想看的片名 / 年份，站长看到后会补源...'
                    : selectedTag === 'bug'
                      ? '描述问题影片或线路，方便站长快速定位...'
                      : selectedTag === 'recommend'
                        ? '推荐一部好剧，粘贴本站 /play 链接可生成影片卡片...'
                        : '想说点儿啥？留个言...'
                }
                value={inputValue}
                onChange={(e) => {
                  setInputValue(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleAddMemo();
                  }
                }}
              />

              <button
                onClick={handleAddMemo}
                disabled={!inputValue.trim() || isSubmitting || inputValue.length > 25600}
                title="发布记录"
                className={`p-1 rounded-full transition-all duration-300 flex-shrink-0 ${
                  inputValue.trim() && !isSubmitting && inputValue.length <= 25600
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
              {remainingQuota === 0 && (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  10 分钟内限发 2 条（冷却中）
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
                inputValue.length >= 25600 ? 'text-red-500 dark:text-red-400 font-bold' : 'opacity-70'
              }`}
            >
              {inputValue.length} / 25600
            </span>
          </div>
        </div>

        {/* 筛选与站内关键词过滤条 */}
        <div className="w-full max-w-4xl mx-auto flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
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
                  {TAG_META[tagKey].label}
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
              placeholder="筛选留言或用户名..."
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
                {memos.length === 0 ? '给紫月留言' : '当前筛选条件下暂无留言'}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {filteredMemos.map((memo) => {
                const tagKey: MemoTag = memo.tag || 'chat';
                const tagMeta = TAG_META[tagKey] || TAG_META.chat;
                const displayName = memo.username || memo.user_id || '匿名用户';
                const isFresh = freshIds.has(memo.id);
                const isExpanded = expandedIds.has(memo.id);
                const isLong =
                  memo.content.length > 260 || memo.content.split('\n').length > 6;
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
                          {tagMeta.label}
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

                      {/* 管理员快捷操作：复制用户名 / 置顶 / 标记状态 */}
                      {isAdmin && (
                        <div className="flex items-center gap-1 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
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
                            title={memo.pinned ? '取消置顶' : '置顶留言'}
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

                    {/* 正文内容（纯文本 + 长文折叠替代内嵌滚动条） */}
                    <div className="mb-3">
                      <p
                        className={`text-gray-700 dark:text-gray-300 text-[15px] leading-relaxed break-words whitespace-pre-wrap ${
                          isLong && !isExpanded ? 'line-clamp-6' : ''
                        }`}
                      >
                        {memo.content}
                      </p>
                      {isLong && (
                        <button
                          type="button"
                          onClick={() => toggleExpand(memo.id)}
                          className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-violet-600 dark:text-violet-400 hover:underline cursor-pointer"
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
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTarget(memo);
                            textareaRef.current?.focus();
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-gray-400 hover:text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/40 dark:hover:text-violet-300 transition-colors cursor-pointer"
                          title="回复这条留言"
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
          )}
        </div>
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

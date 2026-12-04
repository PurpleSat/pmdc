/* eslint-disable @typescript-eslint/no-explicit-any, no-console */
import { createClient, RedisClientType } from 'redis';

import { Memo, MemoReactionKey } from '@/lib/types';

export const MEMO_PUBSUB_CHANNEL = 'global:memos:events';
export const MAX_SSE_CONNECTIONS_PER_USER = 3;
export const MAX_SSE_CONNECTIONS_TOTAL = 500;

const REACTION_KEYS: MemoReactionKey[] = ['like', 'fire', 'movie'];

export type MemoBroadcastEvent =
  | { type: 'added'; memo: Memo }
  | { type: 'updated'; memo: Memo }
  | { type: 'deleted'; id: number };

type MemoListener = (event: MemoBroadcastEvent) => void;

interface MemoEventHubState {
  listeners: Set<MemoListener>;
  activeTotal: number;
  activePerUser: Map<string, number>;
  subscriberClient: RedisClientType | null;
  subscriberInitializing: boolean;
}

const HUB_KEY = Symbol.for('__PURPLEMOON_MEMO_EVENT_HUB__');

function getHub(): MemoEventHubState {
  const g = globalThis as Record<symbol, MemoEventHubState | undefined>;
  const existing = g[HUB_KEY];
  if (existing) return existing;
  const created: MemoEventHubState = {
    listeners: new Set<MemoListener>(),
    activeTotal: 0,
    activePerUser: new Map<string, number>(),
    subscriberClient: null,
    subscriberInitializing: false,
  };
  g[HUB_KEY] = created;
  return created;
}

/**
 * 将服务端存储的 Memo 按当前查看者身份脱敏格式化：
 * - 剥离原始 reactions 用户名列表，仅下发 reaction_counts 与当前用户的 my_reactions
 * - 按查看者用户名与管理权限动态计算 is_owner
 */
export function formatMemoForViewer(
  raw: Memo,
  viewerUsername?: string,
  isAdmin = false
): Memo {
  const reactionCounts: Partial<Record<MemoReactionKey, number>> = {};
  const myReactions: MemoReactionKey[] = [];

  for (const key of REACTION_KEYS) {
    const users = raw.reactions?.[key];
    if (Array.isArray(users) && users.length > 0) {
      reactionCounts[key] = users.length;
      if (viewerUsername && users.includes(viewerUsername)) {
        myReactions.push(key);
      }
    }
  }

  const { reactions: _omit, ...rest } = raw;
  void _omit;

  return {
    ...rest,
    tag: raw.tag || 'chat',
    pinned: Boolean(raw.pinned),
    status: raw.status ?? null,
    reply_to: raw.reply_to ?? null,
    reaction_counts: reactionCounts,
    my_reactions: myReactions,
    is_owner: Boolean(viewerUsername && (raw.username === viewerUsername || isAdmin)),
  };
}

/** 仅在测试中重置内存态连接计数与监听器 */
export function resetMemoEventHubForTests(): void {
  const hub = getHub();
  hub.listeners.clear();
  hub.activeTotal = 0;
  hub.activePerUser.clear();
}

/** 扇出事件给本进程内全部在线 SSE 监听器 */
export function dispatchMemoEvent(event: MemoBroadcastEvent): void {
  const hub = getHub();
  hub.listeners.forEach((listener) => {
    try {
      listener(event);
    } catch (err) {
      console.error('Memo SSE listener error:', err);
    }
  });
}

function parseMemoEventMessage(raw: string): MemoBroadcastEvent | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      (parsed.type === 'added' || parsed.type === 'updated') &&
      parsed.memo &&
      typeof parsed.memo === 'object'
    ) {
      const m = parsed.memo as Memo;
      if (
        typeof m.id === 'number' &&
        typeof m.content === 'string' &&
        typeof m.created_at === 'number'
      ) {
        return {
          type: parsed.type,
          memo: m,
        };
      }
    }
    if (parsed.type === 'deleted' && typeof parsed.id === 'number') {
      return { type: 'deleted', id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 惰性初始化进程级单例 Redis 订阅连接（全进程仅占 1 条 Redis 连接，绝不为每个浏览器新建连接）。
 */
function ensureRedisSubscriber(): void {
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  if (process.env.NODE_ENV === 'test') return;
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') return;

  const hub = getHub();
  if (hub.subscriberClient || hub.subscriberInitializing) return;
  hub.subscriberInitializing = true;

  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const sub: RedisClientType = createClient({
    url: redisUrl,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries: number) => Math.min((retries + 1) * 500, 5000),
    },
  });

  sub.on('error', (err) => {
    console.error('Memo Redis Subscriber Error:', err);
  });

  sub
    .connect()
    .then(async () => {
      await sub.subscribe(MEMO_PUBSUB_CHANNEL, (message: string) => {
        const event = parseMemoEventMessage(message);
        if (event) {
          dispatchMemoEvent(event);
        }
      });
      hub.subscriberClient = sub;
    })
    .catch((err) => {
      console.error('Failed to start Memo Redis Pub/Sub subscriber:', err);
      hub.subscriberClient = null;
    })
    .finally(() => {
      hub.subscriberInitializing = false;
    });
}

/**
 * 申请一个 SSE 长连接名额（限制单用户与进程总连接上限，防恶意占坑耗尽内存/FD）。
 * 返回幂等的释放函数；超限时返回 null。
 */
export function acquireMemoStreamSlot(
  username: string,
  limits: { maxPerUser?: number; maxTotal?: number } = {}
): (() => void) | null {
  const maxPerUser = limits.maxPerUser ?? MAX_SSE_CONNECTIONS_PER_USER;
  const maxTotal = limits.maxTotal ?? MAX_SSE_CONNECTIONS_TOTAL;
  const hub = getHub();

  if (hub.activeTotal >= maxTotal) {
    return null;
  }
  const userCount = hub.activePerUser.get(username) ?? 0;
  if (userCount >= maxPerUser) {
    return null;
  }

  hub.activeTotal += 1;
  hub.activePerUser.set(username, userCount + 1);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    hub.activeTotal = Math.max(0, hub.activeTotal - 1);
    const cur = hub.activePerUser.get(username) ?? 0;
    if (cur <= 1) {
      hub.activePerUser.delete(username);
    } else {
      hub.activePerUser.set(username, cur - 1);
    }
  };
}

/** 订阅留言变更广播，返回幂等退订函数 */
export function subscribeMemoEvents(listener: MemoListener): () => void {
  const hub = getHub();
  hub.listeners.add(listener);
  ensureRedisSubscriber();

  let unsubscribed = false;
  return () => {
    if (unsubscribed) return;
    unsubscribed = true;
    hub.listeners.delete(listener);
  };
}

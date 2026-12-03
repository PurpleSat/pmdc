import { ApiSite } from '@/lib/config';
import { db } from '@/lib/db';
import { searchFromApi } from '@/lib/downstream';
import { SearchResult } from '@/lib/types';

// ============================================================================
// 多源并发搜索引擎
// ============================================================================

export const SEARCH_CONCURRENCY = 8;
export const GLOBAL_SEARCH_CONCURRENCY = 24;
export const SEARCH_DEADLINE_MS = 8000;

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 300;

const cache = new Map<string, { at: number; data: SearchResult[] }>();
// 🚀 2.8.13：同词同源 Single-Flight 去重表，消除多用户并发冷搜热词时的上游请求放大
const inFlightSearches = new Map<string, Promise<SearchResult[]>>();

// 🛡️ 2.8.13：进程级全局出站并发信号量，防止多请求叠加打满出口连接与 DNS 队列
let activeGlobalSearches = 0;
const globalSearchWaiters: Array<() => void> = [];

function acquireGlobalSearchSlot(
  signal?: AbortSignal,
  deadline?: number
): Promise<(() => void) | null> {
  if (signal?.aborted || (deadline !== undefined && Date.now() >= deadline)) {
    return Promise.resolve(null);
  }
  const makeRelease = () => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const nextWaiter = globalSearchWaiters.shift();
      if (nextWaiter) {
        nextWaiter();
      } else {
        activeGlobalSearches = Math.max(0, activeGlobalSearches - 1);
      }
    };
  };

  if (activeGlobalSearches < GLOBAL_SEARCH_CONCURRENCY) {
    activeGlobalSearches++;
    return Promise.resolve(makeRelease());
  }

  return new Promise<(() => void) | null>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onCancel);
    };

    const onGrant = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(makeRelease());
    };

    const onCancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const idx = globalSearchWaiters.indexOf(onGrant);
      if (idx !== -1) globalSearchWaiters.splice(idx, 1);
      resolve(null);
    };

    globalSearchWaiters.push(onGrant);
    signal?.addEventListener('abort', onCancel, { once: true });
    if (deadline !== undefined) {
      const waitMs = Math.max(1, deadline - Date.now());
      timer = setTimeout(onCancel, waitMs);
    }
  });
}

function awaitWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  deadline?: number
): Promise<T | null> {
  if (signal?.aborted || (deadline !== undefined && Date.now() >= deadline)) {
    return Promise.resolve(null);
  }
  return new Promise<T | null>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onCancel);
    };

    const onCancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    };

    signal?.addEventListener('abort', onCancel, { once: true });
    if (deadline !== undefined) {
      timer = setTimeout(onCancel, Math.max(1, deadline - Date.now()));
    }

    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      }
    );
  });
}

const FAILURE_COOLDOWN_MS = 45 * 1000;
const failedUntil = new Map<string, number>();

export function clearSearchCache() {
  cache.clear();
  failedUntil.clear();
  inFlightSearches.clear();
}

function isCoolingDown(siteKey: string): boolean {
  const until = failedUntil.get(siteKey);
  if (until === undefined) return false;
  if (Date.now() >= until) {
    failedUntil.delete(siteKey);
    return false;
  }
  return true;
}

/**
 * 读取进程内 5 分钟搜索缓存，并强制使用当前请求上下文的 `siteName` 重写 `source_name`：
 * - 防止管理员先搜索后，5 分钟内普通用户命中缓存拿到真实资源站名（脱敏绕过）
 * - 防止普通用户先搜索后，管理员命中缓存拿到「线路 N」或不同分组间「线路 N」序号互串
 */
function cacheGet(key: string, siteName: string): SearchResult[] | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.data.map((item) => ({ ...item, source_name: siteName }));
}

function cacheSet(key: string, data: SearchResult[]) {
  if (data.length === 0) return;
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, {
    at: Date.now(),
    data: data.map((item) => ({ ...item })),
  });
}

// ---------------------------------------------------------------------------
// 限流（/api/search、/api/search/stream、/api/search/one、/api/detail 等按 bucket 隔离）
// 🛡️ 安全加固 (SEC-08 / SEC-NEW-09 / 2.8.10)：
// 1. 按 bucket + IP 隔离，防止不同限流阈值的接口互相串扰
// 2. 有界容量（MAX_RATE_ENTRIES）+ FIFO 淘汰，防止恶意伪造 IP 耗尽内存
// ---------------------------------------------------------------------------
const MAX_RATE_ENTRIES = 10000;
const rateMap = new Map<string, { count: number; expiresAt: number }>();

export function resetSearchRateLimit() {
  rateMap.clear();
}

export function checkSearchRateLimit(
  ip: string,
  maxRequests = 30,
  windowMs = 60000,
  bucket = 'search'
): boolean {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const entry = rateMap.get(key);

  if (entry && now < entry.expiresAt) {
    if (entry.count >= maxRequests) return false;
    entry.count++;
    return true;
  }

  // 惰性清理过期条目（按各自 expiresAt 判定，避免不同 windowMs 桶互相误清），达上限时 FIFO 淘汰
  if (rateMap.size >= MAX_RATE_ENTRIES) {
    for (const [k, v] of rateMap) {
      if (now >= v.expiresAt) {
        rateMap.delete(k);
      }
      if (rateMap.size < MAX_RATE_ENTRIES) break;
    }
    while (rateMap.size >= MAX_RATE_ENTRIES) {
      const oldest = rateMap.keys().next().value;
      if (oldest === undefined) break;
      rateMap.delete(oldest);
    }
  }

  rateMap.set(key, { count: 1, expiresAt: now + windowMs });
  return true;
}

/**
 * 分布式限流（Redis 模式下使用全局滑动窗口 ZSET，多副本不放大配额；异常时安全回退进程内限流）
 */
export async function checkDistributedRateLimit(
  ip: string,
  maxRequests = 30,
  windowMs = 60000,
  bucket = 'search'
): Promise<boolean> {
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return checkSearchRateLimit(ip, maxRequests, windowMs, bucket);
  }
  try {
    return await db.checkRateLimit(`rate_limit:${bucket}:${ip}`, maxRequests, windowMs);
  } catch {
    return checkSearchRateLimit(ip, maxRequests, windowMs, bucket);
  }
}

export interface SourceChunk {
  source: string;
  results: SearchResult[];
}

export interface SourceCompleteInfo {
  source: string;
  completedSources: number;
  totalSources: number;
}

export interface RunSearchOptions {
  /** 每当某个源有新结果（首页 / 后续页 / 缓存命中）时回调 */
  onChunk?: (chunk: SourceChunk) => void;
  /** 每当某个源完成检索（含缓存、熔断、空结果或成功）时回调 */
  onSourceComplete?: (info: SourceCompleteInfo) => void;
  /** 调用方断开连接时中止，不再发起新的上游请求 */
  signal?: AbortSignal;
  deadlineMs?: number;
  concurrency?: number;
}

/**
 * 并发搜索全部资源站。返回值按资源站配置顺序排列（与旧实现一致），
 * 与完成先后无关，因此结果顺序是确定的。
 */
export async function runSearch(
  sites: ApiSite[],
  query: string,
  opts: RunSearchOptions = {}
): Promise<SearchResult[]> {
  const deadline = Date.now() + (opts.deadlineMs ?? SEARCH_DEADLINE_MS);
  const concurrency = Math.max(
    1,
    Math.min(opts.concurrency ?? SEARCH_CONCURRENCY, sites.length || 1)
  );
  const perSite: SearchResult[][] = sites.map(() => []);
  const normalizedQuery = query.trim().toLowerCase();
  const totalSources = sites.length;
  let completedSources = 0;
  let next = 0;

  const markSiteComplete = (sourceKey: string) => {
    completedSources += 1;
    opts.onSourceComplete?.({
      source: sourceKey,
      completedSources,
      totalSources,
    });
  };

  const worker = async () => {
    for (;;) {
      if (opts.signal?.aborted || Date.now() >= deadline) return;
      const index = next++;
      if (index >= sites.length) return;
      const site = sites[index];
      const key = `${site.key}|${site.api}|${normalizedQuery}`;

      const cached = cacheGet(key, site.name);
      if (cached) {
        perSite[index] = cached;
        if (cached.length) opts.onChunk?.({ source: site.key, results: cached });
        markSiteComplete(site.key);
        continue;
      }

      if (isCoolingDown(site.key)) {
        markSiteComplete(site.key);
        continue;
      }

      const existingFlight = inFlightSearches.get(key);
      if (existingFlight) {
        const shared = await awaitWithAbort(existingFlight, opts.signal, deadline);
        if (shared) {
          const remapped = shared.map((item) => ({
            ...item,
            source_name: site.name,
          }));
          perSite[index] = remapped;
          if (remapped.length) {
            opts.onChunk?.({ source: site.key, results: remapped });
          }
        }
        markSiteComplete(site.key);
        continue;
      }

      // 🛡️ 并发修复：flight 的创建与登记必须在任何 await 之前同步完成，
      // 否则并发同词搜索会一起错过上面的在途表检查、各自重复抓取（检查-注册竞态）。
      // 全局信号量槽位改在 flight 内部获取，跟随者等待 flight 时不占用槽位；
      // 槽位获取失败（中止/超截止）时 flight 以空结果完成，语义与原跳过分支一致。
      // 共享 flight 与单个请求方的 opts.signal 解耦：仅受 deadline 约束，
      // 防止首个发起者关闭页面/取消搜索时中止共享抓取、误伤同词并发的跟随者。
      let firstCount = 0;
      const flightPromise = (async () => {
        let releaseSlot: (() => void) | null = null;
        try {
          releaseSlot = await acquireGlobalSearchSlot(undefined, deadline);
          if (!releaseSlot) return [];
          const all = await searchFromApi(site, query, {
            deadline,
            onFailure: () =>
              failedUntil.set(site.key, Date.now() + FAILURE_COOLDOWN_MS),
            onFirstPage: (first) => {
              if (opts.signal?.aborted) return;
              firstCount = first.length;
              if (first.length)
                opts.onChunk?.({ source: site.key, results: first });
            },
          });
          cacheSet(key, all);
          return all;
        } finally {
          inFlightSearches.delete(key);
          releaseSlot?.();
        }
      })();
      inFlightSearches.set(key, flightPromise);

      const all = (await awaitWithAbort(flightPromise, opts.signal, deadline)) ?? [];
      perSite[index] = all;
      if (!opts.signal?.aborted && all.length > firstCount) {
        opts.onChunk?.({ source: site.key, results: all.slice(firstCount) });
      }
      markSiteComplete(site.key);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  return perSite.flat();
}

import type { AdminConfig, MemoConfig } from '@/lib/admin.types';
import type { MemoTag, MemoTagLabels, NonChatMemoTag, NonChatTagLimits } from '@/lib/types';

export const MEMO_MAX_CONTENT_LENGTH = 35000;
export const MEMO_MIN_TOTAL_LIMIT = 50;
export const MEMO_MAX_TOTAL_LIMIT = 5000;
export const MEMO_DEFAULT_MAX_TOTAL = 500;
export const MEMO_PAGE_SIZE = 20;
export const MEMO_MIN_PAGE_SIZE = 10;
export const MEMO_MAX_PAGE_SIZE = 50;
export const MEMO_TAG_LABEL_MAX_LENGTH = 8;
export const MEMO_DEFAULT_NON_CHAT_LIMIT = 200;
export const MEMO_MAX_NON_CHAT_LIMIT = 2000;

export const NON_CHAT_MEMO_TAG_KEYS: readonly NonChatMemoTag[] = [
  'recommend',
  'request',
  'bug',
  'favorite',
] as const;

export const DEFAULT_NON_CHAT_TAG_LIMITS: NonChatTagLimits = {
  recommend: MEMO_DEFAULT_NON_CHAT_LIMIT,
  request: MEMO_DEFAULT_NON_CHAT_LIMIT,
  bug: MEMO_DEFAULT_NON_CHAT_LIMIT,
  favorite: MEMO_DEFAULT_NON_CHAT_LIMIT,
};

export const MEMO_TAG_KEYS: readonly MemoTag[] = [
  'chat',
  'recommend',
  'request',
  'bug',
  'favorite',
] as const;

export const DEFAULT_MEMO_TAG_LABELS: MemoTagLabels = {
  chat: '闲聊',
  recommend: '长文',
  request: '精选',
  bug: '公告',
  favorite: '收藏',
};

export const DEFAULT_MEMO_CONFIG: MemoConfig = {
  MaxMemos: MEMO_DEFAULT_MAX_TOTAL,
  PageSize: MEMO_PAGE_SIZE,
  UserRateLimitWindowMinutes: 10,
  UserRateLimitCount: 2,
  AdminRateLimitWindowMinutes: 10,
  AdminRateLimitCount: 2,
  ReadOnlyForUsers: false,
  TagLabels: { ...DEFAULT_MEMO_TAG_LABELS },
  NonChatTagLimits: { ...DEFAULT_NON_CHAT_TAG_LIMITS },
};

export interface EffectiveMemoRateLimit {
  exempt: boolean;
  count: number;
  windowMinutes: number;
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.floor(n), min), max);
}

/** 解析 5 个分类标签显示名称（空值或非法值安全回退默认值，长度限制 1~8 字） */
export function resolveMemoTagLabels(
  raw?: Partial<Record<MemoTag, unknown>> | null
): MemoTagLabels {
  const result: MemoTagLabels = { ...DEFAULT_MEMO_TAG_LABELS };
  if (!raw || typeof raw !== 'object') return result;

  for (const key of MEMO_TAG_KEYS) {
    const val = raw[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        result[key] = trimmed.slice(0, MEMO_TAG_LABEL_MAX_LENGTH);
      }
    }
  }
  return result;
}

/** 解析非闲聊 4 个分类各自独立上限（0 表示不限制，安全范围 0~2000） */
export function resolveNonChatTagLimits(
  raw?: Partial<Record<NonChatMemoTag, unknown>> | null
): NonChatTagLimits {
  const result: NonChatTagLimits = { ...DEFAULT_NON_CHAT_TAG_LIMITS };
  if (!raw || typeof raw !== 'object') return result;

  for (const key of NON_CHAT_MEMO_TAG_KEYS) {
    result[key] = clampInt(
      raw[key],
      MEMO_DEFAULT_NON_CHAT_LIMIT,
      0,
      MEMO_MAX_NON_CHAT_LIMIT
    );
  }
  return result;
}

/** 解析完整的 Write Chat（Memo）管理配置（缺省字段安全回退至默认值） */
export function resolveMemoConfig(config?: AdminConfig | null): MemoConfig {
  const raw = config?.MemoConfig;
  if (!raw) {
    return {
      ...DEFAULT_MEMO_CONFIG,
      TagLabels: { ...DEFAULT_MEMO_TAG_LABELS },
      NonChatTagLimits: { ...DEFAULT_NON_CHAT_TAG_LIMITS },
    };
  }
  return {
    MaxMemos: clampInt(
      raw.MaxMemos,
      DEFAULT_MEMO_CONFIG.MaxMemos,
      MEMO_MIN_TOTAL_LIMIT,
      MEMO_MAX_TOTAL_LIMIT
    ),
    PageSize: clampInt(
      raw.PageSize,
      MEMO_PAGE_SIZE,
      MEMO_MIN_PAGE_SIZE,
      MEMO_MAX_PAGE_SIZE
    ),
    UserRateLimitWindowMinutes: clampInt(
      raw.UserRateLimitWindowMinutes,
      DEFAULT_MEMO_CONFIG.UserRateLimitWindowMinutes,
      0,
      1440
    ),
    UserRateLimitCount: clampInt(
      raw.UserRateLimitCount,
      DEFAULT_MEMO_CONFIG.UserRateLimitCount,
      0,
      1000
    ),
    AdminRateLimitWindowMinutes: clampInt(
      raw.AdminRateLimitWindowMinutes,
      DEFAULT_MEMO_CONFIG.AdminRateLimitWindowMinutes,
      0,
      1440
    ),
    AdminRateLimitCount: clampInt(
      raw.AdminRateLimitCount,
      DEFAULT_MEMO_CONFIG.AdminRateLimitCount,
      0,
      1000
    ),
    ReadOnlyForUsers: Boolean(raw.ReadOnlyForUsers),
    TagLabels: resolveMemoTagLabels(raw.TagLabels),
    NonChatTagLimits: resolveNonChatTagLimits(raw.NonChatTagLimits),
  };
}

/** 按角色解析生效的发帖频控规则：站长始终豁免，管理员/普通用户按后台配置生效（任一项为 0 表示不限制） */
export function resolveMemoRateLimitForRole(
  memoCfg: MemoConfig,
  role: string | null | undefined
): EffectiveMemoRateLimit {
  if (role === 'owner') {
    return { exempt: true, count: 0, windowMinutes: 0 };
  }
  if (role === 'admin') {
    const count = memoCfg.AdminRateLimitCount;
    const windowMinutes = memoCfg.AdminRateLimitWindowMinutes;
    return {
      exempt: count <= 0 || windowMinutes <= 0,
      count,
      windowMinutes,
    };
  }
  const count = memoCfg.UserRateLimitCount;
  const windowMinutes = memoCfg.UserRateLimitWindowMinutes;
  return {
    exempt: count <= 0 || windowMinutes <= 0,
    count,
    windowMinutes,
  };
}

export type PaginationItem = number | 'ellipsis';

/**
 * 构建分页按钮序列：
 * - 总页数 <= 9：显示全部 1..totalPages
 * - 总页数 > 9：最多显示 9 个数字页码，超过部分以 '...' 省略，翻页至第 9 页之后时平滑滑动窗口
 */
export function buildPaginationItems(
  currentPage: number,
  totalPages: number
): PaginationItem[] {
  if (totalPages <= 1) return [1];
  if (totalPages <= 9) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  if (currentPage <= 8) {
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 'ellipsis'];
  }
  const end = Math.min(totalPages, currentPage + 2);
  const start = Math.max(1, end - 8);
  const items: PaginationItem[] = [];
  if (start > 1) items.push('ellipsis');
  for (let p = start; p <= end; p++) {
    items.push(p);
  }
  if (end < totalPages) items.push('ellipsis');
  return items;
}

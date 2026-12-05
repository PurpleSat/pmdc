/* eslint-disable @typescript-eslint/no-explicit-any, no-console */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { logSecurityAudit } from '@/lib/audit-log';
import { getVerifiedAuthUser } from '@/lib/auth-server';
import { getClientIp } from '@/lib/client-ip';
import {
  commitConfigCache,
  getConfig,
  withConfigConflictRetry,
} from '@/lib/config';
import { readLimitedJson } from '@/lib/cookies';
import { checkCsrf } from '@/lib/csrf-guard';
import { db, getStorage } from '@/lib/db';
import {
  MEMO_MAX_NON_CHAT_LIMIT,
  MEMO_MAX_PAGE_SIZE,
  MEMO_MAX_TOTAL_LIMIT,
  MEMO_MIN_PAGE_SIZE,
  MEMO_MIN_TOTAL_LIMIT,
  MEMO_PAGE_SIZE,
  MEMO_TAG_LABEL_MAX_LENGTH,
  resolveMemoTagLabels,
  resolveNonChatTagLimits,
} from '@/lib/memo-config';
import { IStorage } from '@/lib/types';

const memoConfigSchema = z.object({
  MaxMemos: z
    .number()
    .int('总条数上限必须是整数')
    .min(MEMO_MIN_TOTAL_LIMIT, `总条数上限不能小于 ${MEMO_MIN_TOTAL_LIMIT}`)
    .max(MEMO_MAX_TOTAL_LIMIT, `总条数上限不能超过 ${MEMO_MAX_TOTAL_LIMIT}`),
  PageSize: z
    .number()
    .int('每页显示条数必须是整数')
    .min(MEMO_MIN_PAGE_SIZE, `每页显示条数不能小于 ${MEMO_MIN_PAGE_SIZE}`)
    .max(MEMO_MAX_PAGE_SIZE, `每页显示条数不能超过 ${MEMO_MAX_PAGE_SIZE}`)
    .optional(),
  UserRateLimitWindowMinutes: z
    .number()
    .int('时间窗口必须是整数')
    .min(0, '时间窗口不能为负')
    .max(1440, '时间窗口不能超过 1440 分钟'),
  UserRateLimitCount: z
    .number()
    .int('允许条数必须是整数')
    .min(0, '允许条数不能为负')
    .max(1000, '允许条数不能超过 1000'),
  AdminRateLimitWindowMinutes: z
    .number()
    .int('时间窗口必须是整数')
    .min(0, '时间窗口不能为负')
    .max(1440, '时间窗口不能超过 1440 分钟'),
  AdminRateLimitCount: z
    .number()
    .int('允许条数必须是整数')
    .min(0, '允许条数不能为负')
    .max(1000, '允许条数不能超过 1000'),
  ReadOnlyForUsers: z.boolean(),
  TagLabels: z
    .object({
      chat: z
        .string()
        .trim()
        .min(1, '分类标签名称不能为空')
        .max(MEMO_TAG_LABEL_MAX_LENGTH, `分类标签名称最多 ${MEMO_TAG_LABEL_MAX_LENGTH} 个字符`),
      recommend: z
        .string()
        .trim()
        .min(1, '分类标签名称不能为空')
        .max(MEMO_TAG_LABEL_MAX_LENGTH, `分类标签名称最多 ${MEMO_TAG_LABEL_MAX_LENGTH} 个字符`),
      request: z
        .string()
        .trim()
        .min(1, '分类标签名称不能为空')
        .max(MEMO_TAG_LABEL_MAX_LENGTH, `分类标签名称最多 ${MEMO_TAG_LABEL_MAX_LENGTH} 个字符`),
      bug: z
        .string()
        .trim()
        .min(1, '分类标签名称不能为空')
        .max(MEMO_TAG_LABEL_MAX_LENGTH, `分类标签名称最多 ${MEMO_TAG_LABEL_MAX_LENGTH} 个字符`),
      favorite: z
        .string()
        .trim()
        .min(1, '分类标签名称不能为空')
        .max(MEMO_TAG_LABEL_MAX_LENGTH, `分类标签名称最多 ${MEMO_TAG_LABEL_MAX_LENGTH} 个字符`),
    })
    .optional(),
  NonChatTagLimits: z
    .object({
      recommend: z
        .number()
        .int('分类上限必须是整数')
        .min(0, '分类上限不能为负')
        .max(MEMO_MAX_NON_CHAT_LIMIT, `非闲聊分类上限不能超过 ${MEMO_MAX_NON_CHAT_LIMIT}`),
      request: z
        .number()
        .int('分类上限必须是整数')
        .min(0, '分类上限不能为负')
        .max(MEMO_MAX_NON_CHAT_LIMIT, `非闲聊分类上限不能超过 ${MEMO_MAX_NON_CHAT_LIMIT}`),
      bug: z
        .number()
        .int('分类上限必须是整数')
        .min(0, '分类上限不能为负')
        .max(MEMO_MAX_NON_CHAT_LIMIT, `非闲聊分类上限不能超过 ${MEMO_MAX_NON_CHAT_LIMIT}`),
      favorite: z
        .number()
        .int('分类上限必须是整数')
        .min(0, '分类上限不能为负')
        .max(MEMO_MAX_NON_CHAT_LIMIT, `非闲聊分类上限不能超过 ${MEMO_MAX_NON_CHAT_LIMIT}`),
    })
    .optional(),
});

export async function POST(request: NextRequest) {
  const csrf = checkCsrf(request);
  if (!csrf.ok) return csrf.response;

  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return NextResponse.json(
      { error: '不支持本地存储进行管理员配置' },
      { status: 400 }
    );
  }

  try {
    const authUser = await getVerifiedAuthUser(request, {
      requiredRole: 'owner',
    });
    if (!authUser || authUser.username !== process.env.USERNAME) {
      return NextResponse.json(
        { error: '仅站长可管理 Memo 配置' },
        { status: 403 }
      );
    }

    const parsedBody = await readLimitedJson(request, 16 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const parsed = memoConfigSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const nextMemoConfig = {
      ...parsed.data,
      PageSize: parsed.data.PageSize ?? MEMO_PAGE_SIZE,
      TagLabels: resolveMemoTagLabels(parsed.data.TagLabels),
      NonChatTagLimits: resolveNonChatTagLimits(parsed.data.NonChatTagLimits),
    };

    return await withConfigConflictRetry(async () => {
      const adminConfig = await getConfig();
      const storage: IStorage | null = getStorage();

      adminConfig.MemoConfig = nextMemoConfig;

      if (storage && typeof (storage as any).setAdminConfig === 'function') {
        await (storage as any).setAdminConfig(adminConfig);
      }
      commitConfigCache(adminConfig);

      // 调低总条数上限时立即按新上限裁剪非置顶旧记录
      const trimmedCount = await db
        .trimMemos(nextMemoConfig.MaxMemos)
        .catch(() => 0);

      logSecurityAudit({
        event: 'admin_memo_config_update',
        outcome: 'success',
        actor: authUser.username,
        ip: getClientIp(request),
        detail: `max=${nextMemoConfig.MaxMemos},pageSize=${nextMemoConfig.PageSize},user=${nextMemoConfig.UserRateLimitCount}/${nextMemoConfig.UserRateLimitWindowMinutes}m,admin=${nextMemoConfig.AdminRateLimitCount}/${nextMemoConfig.AdminRateLimitWindowMinutes}m,ro=${nextMemoConfig.ReadOnlyForUsers},trimmed=${trimmedCount}`,
      });

      return NextResponse.json(
        { ok: true, trimmedCount },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    });
  } catch (error) {
    console.error('更新 Memo 配置失败:', error);
    return NextResponse.json(
      { error: '更新 Memo 配置失败' },
      { status: 500 }
    );
  }
}

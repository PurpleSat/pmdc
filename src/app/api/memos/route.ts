/* eslint-disable @typescript-eslint/no-explicit-any, no-console */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { logSecurityAudit } from '@/lib/audit-log';
import { getVerifiedAuthUser } from '@/lib/auth-server';
import { getClientIp } from '@/lib/client-ip';
import { readLimitedJson } from '@/lib/cookies';
import { checkCsrf } from '@/lib/csrf-guard';
import { db } from '@/lib/db';
import { stripMemoFormatting } from '@/lib/memo-format';
import { rejectIfLocalStorageMode } from '@/lib/storage-mode';
import { MemoReplyRef } from '@/lib/types';

const TAG_ENUM = z.enum(['chat', 'recommend', 'request', 'bug']);
const STATUS_ENUM = z.enum(['resolved', 'fulfilled']);
const REACTION_ENUM = z.enum(['like', 'fire', 'movie']);

const postSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, '内容不能为空')
    .max(25600, '内容超长，最多允许 25600 个字符'),
  tag: TAG_ENUM.optional(),
  replyToId: z.number().int().positive().optional(),
});

const patchSchema = z.object({
  id: z.union([
    z.string().min(1, '缺少ID').max(100, 'ID 长度异常'),
    z.number(),
  ]),
  pinned: z.boolean().optional(),
  status: STATUS_ENUM.nullable().optional(),
  toggleReaction: REACTION_ENUM.optional(),
});

const deleteSchema = z.object({
  id: z.union([
    z.string().min(1, '缺少ID').max(100, 'ID 长度异常'),
    z.number(),
  ]),
});

export async function GET(request: NextRequest) {
  const localModeReject = rejectIfLocalStorageMode();
  if (localModeReject) return localModeReject;

  const authUser = await getVerifiedAuthUser(request);
  if (!authUser || !authUser.username) {
    return NextResponse.json({ error: '未授权' }, { status: 401 });
  }

  try {
    const isAdmin = authUser.role === 'admin' || authUser.role === 'owner';
    const memos = await db.getMemos(authUser.username, isAdmin);
    return NextResponse.json({ memos, isAdmin, currentRole: authUser.role });
  } catch (error) {
    console.error('获取便签失败:', error);
    return NextResponse.json({ error: '获取失败' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const localModeReject = rejectIfLocalStorageMode();
  if (localModeReject) return localModeReject;

  const csrf = checkCsrf(request);
  if (!csrf.ok) return csrf.response;

  const authUser = await getVerifiedAuthUser(request);
  if (!authUser || !authUser.username) {
    return NextResponse.json({ error: '未授权' }, { status: 401 });
  }

  try {
    const parsedBody = await readLimitedJson(request, 50 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const rawData = parsedBody.data as Record<string, unknown> | null;
    if (!rawData || typeof rawData.content !== 'string') {
      return NextResponse.json({ error: '内容不能为空' }, { status: 400 });
    }

    const parsed = postSchema.safeParse(rawData);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const { content, tag, replyToId } = parsed.data;
    const isAdmin = authUser.role === 'admin' || authUser.role === 'owner';
    const role: 'owner' | 'admin' | 'user' =
      authUser.role === 'owner'
        ? 'owner'
        : authUser.role === 'admin'
          ? 'admin'
          : 'user';

    let replyTo: MemoReplyRef | null = null;
    if (replyToId !== undefined) {
      const existing = await db.getMemos(authUser.username, isAdmin);
      const target = existing.find((m) => m.id === replyToId);
      if (target) {
        const cleanExcerpt = stripMemoFormatting(target.content).replace(/\s+/g, ' ').trim();
        replyTo = {
          id: target.id,
          username: target.username || target.user_id || '匿名用户',
          excerpt:
            cleanExcerpt.length > 80
              ? `${cleanExcerpt.slice(0, 80)}…`
              : cleanExcerpt,
        };
      }
    }

    const memo = await db.addMemo(authUser.username, content, {
      role,
      tag: tag || 'chat',
      reply_to: replyTo,
    });
    return NextResponse.json({ success: true, memo });
  } catch (error: any) {
    console.error('添加便签失败:', error);

    const isRateLimited = error?.message?.includes('频繁') || error?.status === 429;
    if (isRateLimited) {
      return NextResponse.json(
        { error: '发布过于频繁，10 分钟内最多只能发布 2 条留言。' },
        { status: 429 }
      );
    }

    const isValidation =
      error?.message?.includes('不能为空') || error?.message?.includes('不能超过');
    if (isValidation) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json(
      { error: '添加失败，请稍后重试' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const localModeReject = rejectIfLocalStorageMode();
  if (localModeReject) return localModeReject;

  const csrf = checkCsrf(request);
  if (!csrf.ok) return csrf.response;

  const authUser = await getVerifiedAuthUser(request);
  if (!authUser || !authUser.username) {
    return NextResponse.json({ error: '未授权' }, { status: 401 });
  }

  try {
    const parsedBody = await readLimitedJson(request, 10 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const parsed = patchSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const { id, pinned, status, toggleReaction } = parsed.data;
    const memoId = Number(id);
    if (!Number.isFinite(memoId)) {
      return NextResponse.json({ error: '无效的便签 ID 格式' }, { status: 400 });
    }

    if (
      pinned === undefined &&
      status === undefined &&
      toggleReaction === undefined
    ) {
      return NextResponse.json({ error: '缺少更新字段' }, { status: 400 });
    }

    const isAdmin = authUser.role === 'admin' || authUser.role === 'owner';
    if ((pinned !== undefined || status !== undefined) && !isAdmin) {
      return NextResponse.json(
        { error: '仅管理员或站长可执行置顶与状态标记' },
        { status: 403 }
      );
    }

    const updated = await db.updateMemo(
      authUser.username,
      memoId,
      { pinned, status, toggleReaction },
      isAdmin
    );
    if (!updated) {
      return NextResponse.json({ error: '未找到该便签' }, { status: 404 });
    }

    if (pinned !== undefined || status !== undefined) {
      logSecurityAudit({
        event: 'admin_memo_moderate',
        outcome: 'success',
        actor: authUser.username,
        target: String(memoId),
        ip: getClientIp(request),
        detail: `pinned=${pinned ?? 'unchanged'},status=${status === undefined ? 'unchanged' : String(status)}`,
      });
    }

    return NextResponse.json({ success: true, memo: updated });
  } catch (error: any) {
    console.error('更新便签失败:', error);
    if (error?.message?.includes('频繁')) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    if (error?.message?.includes('权限不足')) {
      return NextResponse.json({ error: error.message }, { status: 403 });
    }
    return NextResponse.json(
      { error: '更新失败，请稍后重试' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const localModeReject = rejectIfLocalStorageMode();
  if (localModeReject) return localModeReject;

  const csrf = checkCsrf(request);
  if (!csrf.ok) return csrf.response;

  const authUser = await getVerifiedAuthUser(request);
  if (!authUser || !authUser.username) {
    return NextResponse.json({ error: '未授权' }, { status: 401 });
  }

  try {
    const parsedBody = await readLimitedJson(request, 10 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const rawData = parsedBody.data as Record<string, unknown> | null;
    if (!rawData || rawData.id === undefined || rawData.id === null) {
      return NextResponse.json({ error: '缺少ID' }, { status: 400 });
    }

    const parsed = deleteSchema.safeParse(rawData);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const { id } = parsed.data;
    const memoId = Number(id);

    if (!Number.isFinite(memoId)) {
      return NextResponse.json({ error: '无效的便签 ID 格式' }, { status: 400 });
    }

    const isAdmin = authUser.role === 'admin' || authUser.role === 'owner';
    const deleted = await db.deleteMemo(authUser.username, memoId, isAdmin);
    if (!deleted) {
      return NextResponse.json(
        { error: '未找到该便签，或你无权删除它' },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error('删除便签失败:', error);
    return NextResponse.json(
      { error: '删除失败，请稍后重试' },
      { status: 500 }
    );
  }
}

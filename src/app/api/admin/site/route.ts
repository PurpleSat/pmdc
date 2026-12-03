/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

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
import { getStorage } from '@/lib/db';

const siteConfigSchema = z.object({
  SiteName: z.string().min(1, '站点名称不能为空').max(100, '站点名称过长'),
  Announcement: z.string().max(5000, '公告内容过长'),
  SearchDownstreamMaxPage: z.number().int('页数必须是整数').min(1, '页数不能小于1').max(5, '最大搜索页数不能超过 5 页'),
  SiteInterfaceCacheTime: z.number().int('缓存时间必须是整数').min(0, '缓存时间不能为负').max(86400 * 7, '缓存时间不能超过 7 天（604800 秒）'),
  ImageProxy: z
    .string()
    .max(200, '代理地址过长')
    .refine((v) => v === '' || /^https?:\/\/[^\s<>"']+$/i.test(v), {
      message: '图片代理地址必须是合法的 http/https URL',
    })
    .optional()
    .or(z.literal('')),
});

export async function POST(request: NextRequest) {
  const csrf = checkCsrf(request);
  if (!csrf.ok) return csrf.response;

  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType === 'localstorage') {
    return NextResponse.json({ error: '不支持本地存储进行管理员配置' }, { status: 400 });
  }

  try {
    const authUser = await getVerifiedAuthUser(request, { requiredRole: 'admin' });
    if (!authUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const username = authUser.username;

    const parsedBody = await readLimitedJson(request, 50 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }

    const parsed = siteConfigSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }

    const {
      SiteName,
      Announcement,
      SearchDownstreamMaxPage,
      SiteInterfaceCacheTime,
      ImageProxy,
    } = parsed.data;

    return await withConfigConflictRetry(async () => {
      const adminConfig = await getConfig();
      const storage = getStorage();

      // 权限校验
      if (username !== process.env.USERNAME) {
        const user = adminConfig.UserConfig.Users.find((u) => u.username === username);
        if (!user || user.role !== 'admin') {
          return NextResponse.json({ error: '权限不足' }, { status: 401 });
        }
      }

      adminConfig.SiteConfig = {
        SiteName,
        Announcement,
        SearchDownstreamMaxPage,
        SiteInterfaceCacheTime,
        ImageProxy: ImageProxy || '',
      };

      if (storage && typeof (storage as any).setAdminConfig === 'function') {
        await (storage as any).setAdminConfig(adminConfig);
      }
      commitConfigCache(adminConfig);
      logSecurityAudit({ event: 'admin_site_update', outcome: 'success', actor: username, ip: getClientIp(request) });

      return NextResponse.json(
        { ok: true },
        {
          headers: {
            'Cache-Control': 'no-store',
          },
        }
      );
    });
  } catch (error: any) {
    console.error('更新站点配置失败 (服务端日志):', error);
    return NextResponse.json(
      {
        error: '更新站点配置失败，请联系站长检查服务端日志',
      },
      { status: 500 }
    );
  }
}

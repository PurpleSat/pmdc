/* eslint-disable no-console,@typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';

import { logSecurityAudit } from '@/lib/audit-log';
import { getClientIp, UNKNOWN_IP } from '@/lib/client-ip';
import { getConfig, invalidateConfigCache } from '@/lib/config';
import {
  buildAuthCookieValue,
  clearAuthCookies,
  hasDeviceTrust,
  readLimitedJson,
  setAuthCookies,
  setDeviceTrustCookie,
} from '@/lib/cookies';
import { checkCsrf } from '@/lib/csrf-guard';
import { db } from '@/lib/db';
import { timingSafeEqual, verifyPasswordDummy } from '@/lib/password';
import {
  isTurnstileRequiredForScene,
  resolveTurnstileConfig,
  verifyTurnstileToken,
} from '@/lib/turnstile';

const STORAGE_TYPE =
  (process.env.NEXT_PUBLIC_STORAGE_TYPE as
    | 'localstorage'
    | 'redis'
    | undefined) || 'localstorage';

// =========== 防刷机制 (Rate Limiter) ===========
const MAX_LOCAL_RATE_ENTRIES = 10000;
const localRateLimitMap = new Map<string, { count: number; timestamp: number }>();

function checkLocalRateLimit(ip: string, maxPerMin = 10): boolean {
  const now = Date.now();
  const limitData = localRateLimitMap.get(ip);

  if (limitData && now - limitData.timestamp < 60000) {
    if (limitData.count >= maxPerMin) return false;
    limitData.count++;
    return true;
  }

  // 有界容量 + FIFO 淘汰，防止内存无限增长
  if (localRateLimitMap.size >= MAX_LOCAL_RATE_ENTRIES) {
    for (const [k, v] of localRateLimitMap) {
      if (now - v.timestamp > 60000) localRateLimitMap.delete(k);
      if (localRateLimitMap.size < MAX_LOCAL_RATE_ENTRIES) break;
    }
    while (localRateLimitMap.size >= MAX_LOCAL_RATE_ENTRIES) {
      const oldest = localRateLimitMap.keys().next().value;
      if (oldest === undefined) break;
      localRateLimitMap.delete(oldest);
    }
  }

  localRateLimitMap.set(ip, { count: 1, timestamp: now });
  return true;
}

async function checkRateLimit(req: NextRequest): Promise<boolean> {
  const ip = getClientIp(req);
  // 若未配置可信代理导致落在 unknown_ip 共享桶，适当放宽单桶分钟阈值，由下方的按账号限流兜底
  const maxPerMin = ip === UNKNOWN_IP ? 60 : 10;

  if (STORAGE_TYPE === 'localstorage') {
    return checkLocalRateLimit(ip, maxPerMin);
  }

  try {
    const key = `rate_limit:login:${ip}`;
    return await db.checkRateLimit(key, maxPerMin, 60000);
  } catch (err) {
    console.error('分布式限流存储异常，已安全降级至本地内存限流:', err);
    return checkLocalRateLimit(ip, maxPerMin);
  }
}

const PAIR_LIMIT = 20;
const ACCOUNT_CEILING = STORAGE_TYPE === 'localstorage' ? 60 : 200;
const ACCOUNT_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOCAL_COUNTERS = 10000;
const localCounters = new Map<string, { count: number; resetAt: number }>();

function normalizeAccount(username: string): string {
  return username.toLowerCase().slice(0, 64);
}

function pairKey(username: string, ip: string): string {
  return `rate_limit:login_pair:${normalizeAccount(username)}:${ip}`;
}

function accountKey(username: string): string {
  return `rate_limit:login_acct:${normalizeAccount(username)}`;
}

// 2.8.10：移除 size > 10000 时的 Fail-Open（return true），改为惰性清理 + FIFO 淘汰最旧键
function checkLocalCounter(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const cur = localCounters.get(key);
  if (cur && now <= cur.resetAt) {
    cur.count++;
    return cur.count <= limit;
  }

  if (localCounters.size >= MAX_LOCAL_COUNTERS) {
    for (const [k, v] of localCounters) {
      if (now > v.resetAt) localCounters.delete(k);
      if (localCounters.size < MAX_LOCAL_COUNTERS) break;
    }
    while (localCounters.size >= MAX_LOCAL_COUNTERS) {
      const oldest = localCounters.keys().next().value;
      if (oldest === undefined) break;
      localCounters.delete(oldest);
    }
  }

  localCounters.set(key, { count: 1, resetAt: now + windowMs });
  return true;
}

async function checkKeyLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
  if (STORAGE_TYPE === 'localstorage') return checkLocalCounter(key, limit, windowMs);
  try {
    return await db.checkRateLimit(key, limit, windowMs);
  } catch (err) {
    console.error('登录限流存储异常，已降级至本地内存限流:', err);
    return checkLocalCounter(key, limit, windowMs);
  }
}

async function checkLoginAttemptLimits(
  username: string,
  ip: string,
  trustedDevice = false
): Promise<boolean> {
  if (
    ip !== UNKNOWN_IP &&
    !(await checkKeyLimit(pairKey(username, ip), PAIR_LIMIT, ACCOUNT_WINDOW_MS))
  ) {
    return false;
  }
  if (trustedDevice && ip !== UNKNOWN_IP) return true;
  return checkKeyLimit(accountKey(username), ACCOUNT_CEILING, ACCOUNT_WINDOW_MS);
}

async function resetLoginAttemptLimits(username: string, ip: string): Promise<void> {
  for (const key of [pairKey(username, ip), accountKey(username)]) {
    localCounters.delete(key);
    if (STORAGE_TYPE === 'localstorage') continue;
    try {
      await db.resetRateLimit(key);
    } catch (err) {
      console.error('清除登录限流计数失败（计数将自然过期）:', err);
    }
  }
}

export async function POST(req: NextRequest) {
  // 🛡️ 安全修复 (SEC-NEW-04)：拦截跨站登录请求（Login CSRF）
  const csrf = checkCsrf(req);
  if (!csrf.ok) return csrf.response;

  try {
    if (!(await checkRateLimit(req))) {
      logSecurityAudit({ event: 'login_rate_limited', outcome: 'denied', ip: getClientIp(req) });
      return NextResponse.json({ error: '尝试登录过于频繁，请 1 分钟后再试' }, { status: 429 });
    }

    if (STORAGE_TYPE === 'localstorage') {
      const envPassword = process.env.PASSWORD;

      if (!envPassword) {
        const response = NextResponse.json({ ok: true });
        clearAuthCookies(response, req);
        return response;
      }

      const parsedBody = await readLimitedJson(req, 16 * 1024);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const { password } = parsedBody.data || {};
      if (typeof password !== 'string') {
        return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
      }

      if (
        !(await checkLoginAttemptLimits(
          'admin',
          getClientIp(req),
          await hasDeviceTrust(req, 'admin')
        ))
      ) {
        return NextResponse.json(
          { error: '尝试登录过于频繁，请 15 分钟后再试' },
          { status: 429 }
        );
      }

      if (!timingSafeEqual(password, envPassword)) {
        return NextResponse.json(
          { ok: false, error: '密码错误' },
          { status: 401 }
        );
      }

      const response = NextResponse.json({ ok: true });
      const cookieValue = await buildAuthCookieValue('admin', 'admin');
      setAuthCookies(response, req, cookieValue, 'admin', 'admin');
      await setDeviceTrustCookie(response, req, 'admin');
      await resetLoginAttemptLimits('admin', getClientIp(req));

      return response;
    }

    const parsedBody = await readLimitedJson(req, 16 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const { username, password, turnstileToken } = parsedBody.data || {};

    if (!username || typeof username !== 'string' || username.length > 64) {
      return NextResponse.json({ error: '用户名不能为空' }, { status: 400 });
    }
    if (!password || typeof password !== 'string' || password.length > 200) {
      return NextResponse.json({ error: '密码不能为空' }, { status: 400 });
    }

    const clientIp = getClientIp(req);
    const config = await getConfig();

    // Cloudflare Turnstile 登录环境人机验证
    if (isTurnstileRequiredForScene(config, 'login')) {
      const tc = resolveTurnstileConfig(config);
      const turnstileRes = await verifyTurnstileToken({
        token: turnstileToken,
        secretKey: tc.SecretKey,
        remoteIp: clientIp,
      });
      if (!turnstileRes.ok) {
        return NextResponse.json(
          { error: turnstileRes.error },
          { status: 400 }
        );
      }
    }

    if (
      !(await checkLoginAttemptLimits(
        username,
        clientIp,
        await hasDeviceTrust(req, username)
      ))
    ) {
      return NextResponse.json(
        { error: '该账号尝试登录过于频繁，请 15 分钟后再试' },
        { status: 429 }
      );
    }

    const ownerUsername = process.env.USERNAME || '';
    const ownerPassword = process.env.PASSWORD || '';
    const isOwnerUser = Boolean(ownerUsername && timingSafeEqual(username, ownerUsername));
    const isOwnerPass = Boolean(ownerPassword && timingSafeEqual(password, ownerPassword));

    if (isOwnerUser && isOwnerPass) {
      logSecurityAudit({ event: 'login_success', outcome: 'success', actor: username, ip: clientIp, detail: 'owner' });
      const response = NextResponse.json({ ok: true });
      const cookieValue = await buildAuthCookieValue(username, 'admin');
      setAuthCookies(response, req, cookieValue, username, 'admin');
      await setDeviceTrustCookie(response, req, username);
      await resetLoginAttemptLimits(username, clientIp);

      return response;
    } else if (isOwnerUser) {
      await verifyPasswordDummy(password);
      logSecurityAudit({ event: 'login_failure', outcome: 'failure', actor: username, ip: clientIp, detail: 'owner_bad_password' });
      return NextResponse.json({ error: '用户名或密码错误' }, { status: 401 });
    }

    try {
      const pass = await db.verifyUser(username, password);
      if (!pass) {
        logSecurityAudit({ event: 'login_failure', outcome: 'failure', actor: username, ip: clientIp });
        return NextResponse.json(
          { error: '用户名或密码错误' },
          { status: 401 }
        );
      }

      // 2.8.10：密码校验通过后强制读取最新配置，消除 5 秒缓存窗口内刚被封禁/降权用户仍能签发 Cookie 的竞态
      invalidateConfigCache();
      const freshConfig = await getConfig();
      const user = freshConfig.UserConfig.Users.find((u) => u.username === username);
      if (user && user.banned) {
        logSecurityAudit({ event: 'login_blocked_ban', outcome: 'denied', actor: username, ip: clientIp });
        return NextResponse.json({ error: '用户被封禁' }, { status: 401 });
      }

      const sessionRole = user && user.role === 'admin' ? 'admin' : 'user';
      logSecurityAudit({ event: 'login_success', outcome: 'success', actor: username, ip: clientIp, detail: sessionRole });

      const response = NextResponse.json({ ok: true });
      const cookieValue = await buildAuthCookieValue(username, sessionRole);
      setAuthCookies(response, req, cookieValue, username, sessionRole);
      await setDeviceTrustCookie(response, req, username);
      await resetLoginAttemptLimits(username, clientIp);

      return response;
    } catch (err) {
      console.error('数据库验证失败', err);
      return NextResponse.json({ error: '数据库错误' }, { status: 500 });
    }
  } catch (error) {
    console.error('登录接口异常', error);
    return NextResponse.json({ error: '服务器错误' }, { status: 500 });
  }
}

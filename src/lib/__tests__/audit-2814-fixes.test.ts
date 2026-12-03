/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { webcrypto } from 'crypto';
import dns from 'dns';
import { TextDecoder, TextEncoder } from 'util';

import { logSecurityAudit } from '../audit-log';
import { signAuthPayload, verifyAuthSignature } from '../auth';
import { readLimitedJson } from '../cookies';
import { db } from '../db';
import { extractEpisodesAndTitles } from '../downstream';
import {
  checkDistributedRateLimit,
  checkSearchRateLimit,
  resetSearchRateLimit,
} from '../search-engine';
import { checkUpstreamDnsSafety } from '../ssrf-guard';
import { resolveTurnstileConfig } from '../turnstile';

(globalThis as any).crypto ??= webcrypto;
(globalThis as any).TextEncoder ??= TextEncoder;
(globalThis as any).TextDecoder ??= TextDecoder;

describe('P0/P1 安全与逻辑修补回归测试', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    resetSearchRateLimit();
  });

  test('checkUpstreamDnsSafety 返回已校验的公网 resolvedIp 与 resolvedFamily 供 IP 固定', async () => {
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as any);
    const res = await checkUpstreamDnsSafety('https://public.example.com/api');
    expect(res.ok).toBe(true);
    expect(res.resolvedIp).toBe('93.184.216.34');
    expect(res.resolvedFamily).toBe(4);
  });

  test('readLimitedJson 对无 Content-Length 的 chunked 流式超大请求提前拦截返回 413', async () => {
    const encoder = new TextEncoder();
    let reads = 0;
    let canceled = false;
    const fakeReq: any = {
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => {
            reads++;
            if (reads > 5) return { done: true, value: undefined };
            return { done: false, value: encoder.encode('a'.repeat(50)) };
          },
          cancel: async () => {
            canceled = true;
          },
        }),
      },
    };
    const res = await readLimitedJson(fakeReq, 100);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(413);
    }
    expect(canceled).toBe(true);
    expect(reads).toBeLessThanOrEqual(3);
  });

  test('extractEpisodesAndTitles 保留 m3u8 查询参数并同步去重标题防止错位', () => {
    const raw =
      '第1集$https://cdn.example.com/1.m3u8?token=abc#第1集重复$https://cdn.example.com/1.m3u8?token=abc#第2集$https://cdn.example.com/2.m3u8?token=xyz';
    const { episodes, episodes_titles } = extractEpisodesAndTitles(raw);
    expect(episodes).toEqual([
      'https://cdn.example.com/1.m3u8?token=abc',
      'https://cdn.example.com/2.m3u8?token=xyz',
    ]);
    expect(episodes_titles).toEqual(['第1集', '第2集']);
  });

  test('checkSearchRateLimit 不同 windowMs 的 bucket 按各自 expiresAt 独立过期', () => {
    expect(checkSearchRateLimit('1.2.3.4', 1, 60000, 'long_bucket')).toBe(true);
    expect(checkSearchRateLimit('1.2.3.4', 1, 60000, 'long_bucket')).toBe(false);
    expect(checkSearchRateLimit('1.2.3.4', 1, 10, 'short_bucket')).toBe(true);
  });

  test('resolveTurnstileConfig 在存储为空串时回退环境变量密钥', () => {
    const prevSite = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    const prevSecret = process.env.TURNSTILE_SECRET_KEY;
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'env-site-key';
    process.env.TURNSTILE_SECRET_KEY = 'env-secret-key';
    try {
      const cfg = resolveTurnstileConfig({
        TurnstileConfig: {
          Enabled: true,
          EnableLogin: true,
          EnableRegister: true,
          SiteKey: '',
          SecretKey: '   ',
        },
      } as any);
      expect(cfg.SiteKey).toBe('env-site-key');
      expect(cfg.SecretKey).toBe('env-secret-key');
    } finally {
      if (prevSite === undefined) delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
      else process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = prevSite;
      if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = prevSecret;
    }
  });

  test('signAuthPayload 与 verifyAuthSignature 在缓存 CryptoKey 后保持签名一致', async () => {
    const ts = Date.now();
    const sig1 = await signAuthPayload('tester', ts, 'user');
    const sig2 = await signAuthPayload('tester', ts, 'user');
    expect(sig1).toBe(sig2);
    expect(await verifyAuthSignature('tester', ts, 'user', sig1)).toBe(true);
  });

  test('checkDistributedRateLimit 在 redis 模式下优先走 Redis 滑动窗口，异常时安全降级本地限流', async () => {
    const prevStorage = process.env.NEXT_PUBLIC_STORAGE_TYPE;
    process.env.NEXT_PUBLIC_STORAGE_TYPE = 'redis';
    try {
      const spy = jest.spyOn(db, 'checkRateLimit').mockResolvedValueOnce(false);
      await expect(checkDistributedRateLimit('9.9.9.9', 30, 60000, 'search')).resolves.toBe(false);
      expect(spy).toHaveBeenCalledWith('rate_limit:search:9.9.9.9', 30, 60000);

      spy.mockRejectedValue(new Error('redis down'));
      await expect(checkDistributedRateLimit('9.9.9.9', 1, 60000, 'search')).resolves.toBe(true);
      await expect(checkDistributedRateLimit('9.9.9.9', 1, 60000, 'search')).resolves.toBe(false);
    } finally {
      if (prevStorage === undefined) delete process.env.NEXT_PUBLIC_STORAGE_TYPE;
      else process.env.NEXT_PUBLIC_STORAGE_TYPE = prevStorage;
    }
  });

  test('logSecurityAudit 输出包含 type=security_audit 与标准字段的结构化 JSON', () => {
    const spy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    logSecurityAudit({
      event: 'login_success',
      outcome: 'success',
      actor: 'alice',
      ip: '1.2.3.4',
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const [prefix, jsonStr] = spy.mock.calls[0];
    expect(prefix).toBe('[AUDIT]');
    const parsed = JSON.parse(jsonStr);
    expect(parsed.type).toBe('security_audit');
    expect(parsed.event).toBe('login_success');
    expect(parsed.outcome).toBe('success');
    expect(parsed.actor).toBe('alice');
    expect(parsed.ip).toBe('1.2.3.4');
    expect(typeof parsed.ts).toBe('string');
  });
});

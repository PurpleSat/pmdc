/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { webcrypto } from 'crypto';
import dns from 'dns';
import { TextDecoder, TextEncoder } from 'util';

import { sanitizePosterUrl } from '../downstream';
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '../password';
import {
  checkSearchRateLimit,
  resetSearchRateLimit,
} from '../search-engine';
import { checkUpstreamDnsSafety, isIpNonPublic } from '../ssrf-guard';

(globalThis as any).crypto ??= webcrypto;
(globalThis as any).TextEncoder ??= TextEncoder;
(globalThis as any).TextDecoder ??= TextDecoder;

describe('2.8.10 DNS 层 SSRF 校验', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('isIpNonPublic 拦截 IPv4/IPv6 私有与回环地址，放行公网地址', () => {
    expect(isIpNonPublic('127.0.0.1')).toBe(true);
    expect(isIpNonPublic('169.254.169.254')).toBe(true);
    expect(isIpNonPublic('172.17.0.2')).toBe(true);
    expect(isIpNonPublic('::1')).toBe(true);
    expect(isIpNonPublic('::ffff:10.0.0.1')).toBe(true);
    expect(isIpNonPublic('93.184.216.34')).toBe(false);
    expect(isIpNonPublic('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  test('域名解析到内网 IP 时被拦截', async () => {
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '172.17.0.2', family: 4 }] as any);
    const res = await checkUpstreamDnsSafety('https://evil.example.com/api');
    expect(res.ok).toBe(false);
  });

  test('域名解析到公网 IP 时放行', async () => {
    jest
      .spyOn(dns.promises, 'lookup')
      .mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as any);
    const res = await checkUpstreamDnsSafety('https://public.example.com/api');
    expect(res.ok).toBe(true);
  });
});

describe('2.8.10 密码强哈希与透明升级', () => {
  test('新哈希采用 pbkdf2_sha256$600000 格式且无需重哈希', async () => {
    const h = await hashPassword('S3cur3P@ss!');
    expect(h.startsWith('pbkdf2_sha256$600000$')).toBe(true);
    expect(needsPasswordRehash(h)).toBe(false);
    expect(await verifyPassword('S3cur3P@ss!', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });

  test('兼容旧明文并标记 needsPasswordRehash', async () => {
    expect(needsPasswordRehash('legacyplain')).toBe(true);
    expect(await verifyPassword('legacyplain', 'legacyplain')).toBe(true);
    expect(needsPasswordRehash('00112233445566778899aabbccddeeff:' + 'a'.repeat(64))).toBe(true);
  });
});

describe('2.8.10 限流按桶隔离与封面 URL 清洗', () => {
  beforeEach(() => {
    resetSearchRateLimit();
  });

  test('不同端点 bucket 互不串扰', () => {
    for (let i = 0; i < 3; i++) {
      expect(checkSearchRateLimit('1.2.3.4', 3, 60000, 'search')).toBe(true);
    }
    expect(checkSearchRateLimit('1.2.3.4', 3, 60000, 'search')).toBe(false);
    // 同 IP 访问 detail 桶不受 search 桶耗尽影响
    expect(checkSearchRateLimit('1.2.3.4', 3, 60000, 'detail')).toBe(true);
  });

  test('sanitizePosterUrl 拒绝危险协议', () => {
    expect(sanitizePosterUrl('https://img.example.com/a.jpg')).toBe('https://img.example.com/a.jpg');
    expect(sanitizePosterUrl('javascript:alert(1)')).toBe('');
    expect(sanitizePosterUrl('data:image/svg+xml,<svg/>')).toBe('');
    expect(sanitizePosterUrl(null)).toBe('');
  });
});

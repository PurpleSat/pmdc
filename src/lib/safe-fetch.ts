/* eslint-disable @typescript-eslint/no-explicit-any */
import { checkUpstreamDnsSafety } from './ssrf-guard';

const MAX_REDIRECTS = 3;
const DEFAULT_FETCH_TIMEOUT_MS = 15000;

type UndiciAgentLike = {
  close?: () => Promise<void>;
};

/**
 * 构造绑定到指定已校验公网 IP 的 undici Agent（保留原 Host 头与 TLS SNI），
 * 消除 checkUpstreamDnsSafety 与 fetch() 两次独立 DNS 查询之间的 TOCTOU DNS Rebinding 窗口。
 */
function createPinnedIpDispatcher(
  ip: string,
  family: 4 | 6
): UndiciAgentLike | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Agent: UndiciAgent } = require('undici') as typeof import('undici');
    return new UndiciAgent({
      connect: {
        lookup: (
          _hostname: string,
          options: any,
          cb?: any
        ) => {
          const callback = typeof options === 'function' ? options : cb;
          if (!callback) return;
          if (typeof options === 'object' && options && (options as { all?: boolean }).all) {
            callback(null, [{ address: ip, family }]);
          } else {
            callback(null, ip, family);
          }
        },
      },
    });
  } catch {
    return undefined;
  }
}

/** 跨源重定向时剥离敏感认证请求头，避免凭据泄露给第三方目标 */
function buildRedirectInit(
  init: RequestInit,
  prevUrl: string,
  nextUrl: string,
  status: number
): RequestInit {
  const nextInit: RequestInit = { ...init };

  // 301 / 302 / 303 重定向按 RFC 语义将非 GET/HEAD 降级为 GET 并移除 body
  const method = (init.method || 'GET').toUpperCase();
  if (
    (status === 303 || ((status === 301 || status === 302) && method === 'POST')) &&
    method !== 'GET' &&
    method !== 'HEAD'
  ) {
    nextInit.method = 'GET';
    delete nextInit.body;
  }

  try {
    const prevOrigin = new URL(prevUrl).origin;
    const nextOrigin = new URL(nextUrl).origin;
    if (prevOrigin !== nextOrigin && init.headers) {
      const sanitized = new Headers(init.headers);
      sanitized.delete('authorization');
      sanitized.delete('cookie');
      sanitized.delete('proxy-authorization');
      nextInit.headers = sanitized;
    }
  } catch {
    // ignore URL parse error; caller validates nextUrl
  }

  return nextInit;
}

/**
 * 出站请求封装：逐跳执行字面量 + DNS 解析层 SSRF 校验，支持默认超时与重定向安全处理。
 *
 * 原生 fetch 会自动跟随 3xx，恶意上游可返回 `302 Location: http://169.254.169.254/...`
 * 或通过自定义域名 DNS 指向内网 IP 绕过入口校验。
 * 这里手动跟随重定向，每一跳都重新做字面量 + DNS 解析校验，释放 3xx 响应体防套接字泄漏。
 */
export async function safeFetch(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  let current = url;
  let currentInit: RequestInit = { ...init };

  // 2.8.10：若调用方未提供 signal，自动附加 15s 默认超时，防止慢连接无限挂起
  let fallbackController: AbortController | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  if (!currentInit.signal) {
    fallbackController = new AbortController();
    fallbackTimer = setTimeout(() => fallbackController?.abort(), DEFAULT_FETCH_TIMEOUT_MS);
    currentInit.signal = fallbackController.signal;
  }

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const dnsSafety = await checkUpstreamDnsSafety(current);
      if (!dnsSafety.ok) {
        throw new Error(`拒绝访问不安全的上游地址: ${dnsSafety.reason}`);
      }

      const dispatcher =
        dnsSafety.resolvedIp && dnsSafety.resolvedFamily
          ? createPinnedIpDispatcher(dnsSafety.resolvedIp, dnsSafety.resolvedFamily)
          : undefined;

      let res: Response;
      try {
        const fetchOpts: RequestInit & { dispatcher?: UndiciAgentLike } = {
          ...currentInit,
          redirect: 'manual',
          ...(dispatcher ? { dispatcher } : {}),
        };
        res = await fetch(current, fetchOpts);
      } catch (err) {
        void dispatcher?.close?.().catch(() => undefined);
        throw err;
      }

      // undici Agent.close() 会等待当前响应体读取完毕后再优雅释放连接池
      void dispatcher?.close?.().catch(() => undefined);

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return res;

        // 释放 3xx 响应体，避免 undici 连接池套接字泄漏
        await res.body?.cancel?.().catch(() => undefined);

        let nextUrl: string;
        try {
          nextUrl = new URL(location, current).toString();
        } catch {
          throw new Error('上游返回了无效的重定向地址');
        }
        currentInit = buildRedirectInit(currentInit, current, nextUrl, res.status);
        current = nextUrl;
        continue;
      }

      return res;
    }

    throw new Error('上游重定向次数过多');
  } finally {
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
    }
  }
}

/** 上游响应体上限：资源站的列表/详情 JSON 通常远小于此值 */
export const MAX_UPSTREAM_BYTES = 4 * 1024 * 1024;

/**
 * 🛡️ 安全修复 (S-06)：按字节上限读取上游响应体。
 * 以前直接 response.json()/text()，恶意或被攻陷的资源站可以返回超大响应占满内存。
 * 先看 Content-Length，再流式累计字节，超限立即取消读取并抛错。
 */
export async function readTextLimited(
  res: Response,
  maxBytes = MAX_UPSTREAM_BYTES
): Promise<string> {
  const declared = Number(res.headers.get('content-length') || '0');
  if (declared > maxBytes) {
    await res.body?.cancel?.().catch(() => undefined);
    throw new Error('上游响应体过大');
  }
  if (!res.body) return await res.text();

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('上游响应体过大');
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function readJsonLimited(
  res: Response,
  maxBytes = MAX_UPSTREAM_BYTES
): Promise<any> {
  return JSON.parse(await readTextLimited(res, maxBytes));
}

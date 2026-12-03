/* eslint-disable no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie, verifyAuthSignature } from '@/lib/auth';

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function buildContentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com`,
    "style-src 'self' 'unsafe-inline'",
    'img-src * blob: data:',
    'media-src * blob: data:',
    'connect-src *',
    "font-src 'self' data: https:",
    "worker-src 'self' blob:",
    "frame-src 'self' https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

function applySecurityHeaders(
  response: NextResponse,
  cspHeader: string
): NextResponse {
  response.headers.set('Content-Security-Policy', cspHeader);
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const nonce = generateCspNonce();
  const cspHeader = buildContentSecurityPolicy(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', cspHeader);

  const passNext = () =>
    applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      cspHeader
    );

  // 跳过不需要认证的路径（含 /login，但仍为其下发每请求 nonce CSP）
  if (shouldSkipAuth(pathname)) {
    return passNext();
  }

  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  const isAdminPath = pathname.startsWith('/admin') || pathname.startsWith('/api/admin');

  // 🛡️ 安全修复 (SEC-02)：管理后台与管理 API 路由绝不因 localstorage 无密码而放行
  if (!isAdminPath && storageType === 'localstorage' && !process.env.PASSWORD) {
    return passNext();
  }

  // 从cookie获取认证信息
  const authInfo = getAuthInfoFromCookie(request);

  if (!authInfo) {
    return applySecurityHeaders(handleAuthFailure(request, pathname), cspHeader);
  }

  // 强制校验 username、signature、timestamp 和 role 是否完整
  if (!authInfo.username || !authInfo.signature || !authInfo.timestamp || !authInfo.role) {
    return applySecurityHeaders(handleAuthFailure(request, pathname), cspHeader);
  }

  // ================= 防 Cookie 伪造与重放攻击 =================
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000; // 7天的毫秒数
  if (Date.now() - authInfo.timestamp > SEVEN_DAYS_MS) {
    console.warn(`拦截到过期的 Cookie，用户: ${authInfo.username}`);
    return applySecurityHeaders(handleAuthFailure(request, pathname), cspHeader);
  }
  // =========================================================================

  // 调用 lib/auth.ts 中标准的高强度验签逻辑
  const isValidSignature = await verifyAuthSignature(
    authInfo.username,
    authInfo.timestamp,
    authInfo.role,
    authInfo.signature
  );

  // 签名验证通过
  if (isValidSignature) {
    // ================= 严格越权访问拦截 =================
    if (isAdminPath) {
      if (authInfo.role !== 'admin' && authInfo.role !== 'owner') {
        console.warn(`越权拦截: 普通用户 ${authInfo.username} 尝试访问后台 ${pathname}`);

        if (pathname.startsWith('/api/')) {
          return applySecurityHeaders(
            NextResponse.json(
              { error: '越权拦截：权限不足，仅管理员或站长可操作' },
              { status: 403 }
            ),
            cspHeader
          );
        }
        // cookie 里的角色可能是被提权之前签发的旧会话。middleware 无法读取配置
        // （Edge 限制），因此对 /admin 页面导航交给刷新接口：由它按最新配置
        // 重新签发 cookie，真是管理员则放行，否则回首页。
        if (pathname.startsWith('/admin') && storageType !== 'localstorage') {
          return applySecurityHeaders(
            NextResponse.redirect(new URL('/api/auth/refresh', request.url)),
            cspHeader
          );
        }
        return applySecurityHeaders(
          NextResponse.redirect(new URL('/', request.url)),
          cspHeader
        );
      }
    }
    // ==================================================================

    return passNext();
  }

  // 签名验证失败
  console.warn(`拦截到非法篡改的 Cookie 负载，用户: ${authInfo.username}`);
  return applySecurityHeaders(handleAuthFailure(request, pathname), cspHeader);
}

// 处理认证失败的情况
function handleAuthFailure(
  request: NextRequest,
  pathname: string
): NextResponse {
  if (pathname.startsWith('/api')) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  const loginUrl = new URL('/login', request.url);
  const fullUrl = `${pathname}${request.nextUrl.search}`;
  loginUrl.searchParams.set('redirect', fullUrl);
  return NextResponse.redirect(loginUrl);
}

// 判断是否需要跳过认证的路径
function shouldSkipAuth(pathname: string): boolean {
  const skipPaths = [
    '/_next',
    '/favicon.ico',
    '/robots.txt',
    '/manifest.json',
    '/icons/',
    '/logo.png',
    '/screenshot.png',
    '/login',
  ];

  return skipPaths.some((path) => pathname.startsWith(path));
}

// 配置middleware匹配规则（/login 纳入匹配以注入每请求 nonce CSP，认证阶段由 shouldSkipAuth 放行）
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/login|api/register|api/logout|api/cron|api/server-config).*)',
  ],
};

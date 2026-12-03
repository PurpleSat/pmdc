import { NextRequest, NextResponse } from 'next/server';

import { logSecurityAudit } from '@/lib/audit-log';
import { getAuthInfoFromCookie } from '@/lib/auth';
import { getClientIp } from '@/lib/client-ip';
import { clearAuthCookies } from '@/lib/cookies';
import { checkCsrf } from '@/lib/csrf-guard';

// 登出改变了会话状态，仅允许 POST 请求，并执行 CSRF 校验
export async function POST(request: NextRequest) {
  // 🛡️ 安全加固 (SEC-10)：防范跨站注销 (Logout CSRF)
  const csrf = checkCsrf(request, { requireJsonContentType: false });
  if (!csrf.ok) return csrf.response;

  const actor = getAuthInfoFromCookie(request)?.username;
  logSecurityAudit({ event: 'logout', outcome: 'success', actor, ip: getClientIp(request) });
  const response = NextResponse.json({ ok: true });
  clearAuthCookies(response, request);
  return response;
}

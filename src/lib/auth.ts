/* eslint-disable no-console */
import { NextRequest } from 'next/server';

export interface AuthPayload {
  username?: string;
  role?: string;       // 角色字段
  signature?: string;
  timestamp?: number;
}

// 从cookie获取认证信息 (服务端使用)
export function getAuthInfoFromCookie(request: NextRequest): AuthPayload | null {
  const authCookie = request.cookies.get('auth');

  if (!authCookie) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(authCookie.value);
    const authData = JSON.parse(decoded);
    return sanitizeAuthPayload(authData);
  } catch (error) {
    return null;
  }
}

/**
 * 🛡️ 安全修复 (S-05)：Cookie 载荷是客户端可构造的 JSON，字段类型必须严格校验。
 * 签名是对 `${username}:${timestamp}:${role}` 字符串做的，数组/对象等会被隐式转成字符串后
 * 仍然通过验签（例如 role:["admin"]），后续的严格比较会因类型不同而表现不一致。
 * 只接受：username/role/signature 为非空字符串，timestamp 为有限数字，且用户名/角色不含用于拼接的 ':'。
 */
export function sanitizeAuthPayload(data: unknown): AuthPayload | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  const { username, role, signature, timestamp } = d;
  if (typeof username !== 'string' || !username || username.length > 128) return null;
  if (typeof role !== 'string' || !role || role.length > 32) return null;
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return null;
  if (username.includes(':') || role.includes(':')) return null;
  return { username, role, signature, timestamp };
}

// 从cookie获取认证信息 (客户端使用)
export function getAuthInfoFromBrowserCookie(): AuthPayload | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    // 解析 document.cookie
    const cookies = document.cookie.split(';').reduce((acc, cookie) => {
      const trimmed = cookie.trim();
      const firstEqualIndex = trimmed.indexOf('=');

      if (firstEqualIndex > 0) {
        const key = trimmed.substring(0, firstEqualIndex);
        const value = trimmed.substring(firstEqualIndex + 1);
        if (key && value) {
          acc[key] = value;
        }
      }

      return acc;
    }, {} as Record<string, string>);

    // 【核心修改】：客户端只读取非 HttpOnly 的 user_info Cookie
    const userInfoCookie = cookies['user_info'];
    if (!userInfoCookie) {
      return null;
    }

    // 处理可能的双重编码
    let decoded = decodeURIComponent(userInfoCookie);

    // 如果解码后仍然包含 %，说明是双重编码，需要再次解码
    if (decoded.includes('%')) {
      decoded = decodeURIComponent(decoded);
    }

    const authData = JSON.parse(decoded);
    return authData;
  } catch (error) {
    return null;
  }
}

// ============================================================================
// 【核心安全升级】：防篡改签名机制 (Web Crypto，Node 与 Edge 通用)
// ============================================================================

// 获取用于签名的安全密钥
//
// 🛡️ 安全修复 (SEC-01)：彻底移除硬编码的兜底及向 PASSWORD 回退的逻辑，
// 强制使用独立的 AUTH_SECRET，防止访问密码知情者伪造签名提权。
function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (secret && secret.trim().length >= 16) {
    return secret.trim();
  }
  if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
    return secret?.trim() || 'purplemoon-dev-secret-key-32-chars-long!';
  }
  throw new Error(
    'FATAL: 未配置强度的 AUTH_SECRET 环境变量（必须至少 16 字符，推荐 32 字符以上）。严禁回退至普通访问密码 PASSWORD，以防凭据被伪造与特权提升。'
  );
}

let cachedKeySecret: string | null = null;
let cachedCryptoKeyPromise: Promise<CryptoKey> | null = null;

async function getCryptoKey(): Promise<CryptoKey> {
  const secret = getAuthSecret();
  if (cachedKeySecret === secret && cachedCryptoKeyPromise) {
    return cachedCryptoKeyPromise;
  }
  const enc = new TextEncoder();
  cachedKeySecret = secret;
  cachedCryptoKeyPromise = crypto.subtle
    .importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign', 'verify']
    )
    .catch((err) => {
      if (cachedKeySecret === secret) {
        cachedKeySecret = null;
        cachedCryptoKeyPromise = null;
      }
      throw err;
    });
  return cachedCryptoKeyPromise;
}

// 将 Buffer 转换为 Hex 字符串
function bufferToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// 恒定时间比较两个等长 Hex 字符串，避免时序侧信道泄露签名信息
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

/**
 * 生成覆盖 username:timestamp:role 的防篡改签名
 */
export async function signAuthPayload(username: string, timestamp: number, role: string): Promise<string> {
  const key = await getCryptoKey();
  const data = `${username}:${timestamp}:${role}`;
  const signatureBuffer = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return bufferToHex(signatureBuffer);
}

/**
 * 验证签名的合法性
 */
export async function verifyAuthSignature(
  username: string,
  timestamp: number,
  role: string,
  providedSignature: string
): Promise<boolean> {
  try {
    const expectedSignature = await signAuthPayload(username, timestamp, role);
    return timingSafeEqualHex(expectedSignature, providedSignature);
  } catch (error) {
    console.error('鉴权密钥未正确配置，拒绝所有需要签名校验的请求:', error);
    return false;
  }
}

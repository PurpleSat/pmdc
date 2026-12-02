// 2.8.10：新密码采用 OWASP 2023+ 推荐的 600,000 次 PBKDF2-HMAC-SHA256，
// 同时向后兼容历史 100,000 次 `<salt>:<hash>` 格式与早期明文密码（登录成功时由存储层透明升级）。
const CURRENT_ITERATIONS = 600000;
const LEGACY_ITERATIONS = 100000;
const HASH_BYTES = 32;
const SALT_BYTES = 16;
const HASH_PREFIX = 'pbkdf2_sha256';

function buf2hex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hex2buf(hex: string): ArrayBuffer {
  const buffer = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    buffer[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return buffer.buffer;
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

async function derivePbkdf2Hex(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const hash = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as unknown as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    key,
    HASH_BYTES * 8
  );

  return buf2hex(hash);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hashHex = await derivePbkdf2Hex(password, salt, CURRENT_ITERATIONS);
  return `${HASH_PREFIX}$${CURRENT_ITERATIONS}$${buf2hex(salt.buffer)}$${hashHex}`;
}

/**
 * 判断存储的密码哈希是否需要透明升级（早期明文或旧版低迭代次数格式）
 */
export function needsPasswordRehash(storedValue: string): boolean {
  if (!storedValue) return false;
  if (storedValue.startsWith(`${HASH_PREFIX}$`)) {
    const parts = storedValue.split('$');
    if (parts.length !== 4) return true;
    const iters = Number(parts[1]);
    return !Number.isFinite(iters) || iters < CURRENT_ITERATIONS;
  }
  return true;
}

export async function verifyPassword(password: string, storedValue: string): Promise<boolean> {
  if (!storedValue) return false;

  // 新格式：pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>
  if (storedValue.startsWith(`${HASH_PREFIX}$`)) {
    const parts = storedValue.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const originalHashHex = parts[3];
    if (
      !Number.isInteger(iterations) ||
      iterations < 10000 ||
      iterations > 2000000 ||
      !saltHex ||
      !originalHashHex ||
      saltHex.length % 2 !== 0
    ) {
      return false;
    }
    const derived = await derivePbkdf2Hex(
      password,
      new Uint8Array(hex2buf(saltHex)),
      iterations
    );
    return timingSafeEqual(derived, originalHashHex);
  }

  // 历史明文兼容分支（验证通过后由调用方透明升级为强哈希）
  if (!storedValue.includes(':')) {
    return timingSafeEqual(password, storedValue);
  }

  // 旧版格式：<saltHex>:<hashHex>（100,000 次迭代）
  const [saltHex, originalHashHex] = storedValue.split(':');
  if (!saltHex || !originalHashHex || saltHex.length % 2 !== 0) return false;

  const derived = await derivePbkdf2Hex(
    password,
    new Uint8Array(hex2buf(saltHex)),
    LEGACY_ITERATIONS
  );
  return timingSafeEqual(derived, originalHashHex);
}

// 🛡️ 安全修复 (S-04)：用户不存在时也要做一次同等代价的 PBKDF2，
// 否则“不存在 → 立即返回、存在 → 计算哈希”的耗时差可被用来枚举用户名。
const DUMMY_STORED_HASH = `${HASH_PREFIX}$${CURRENT_ITERATIONS}$00112233445566778899aabbccddeeff$${'0'.repeat(64)}`;

export async function verifyPasswordDummy(password: string): Promise<false> {
  await verifyPassword(password, DUMMY_STORED_HASH);
  return false;
}

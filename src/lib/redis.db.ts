/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */

import { createClient, RedisClientType } from 'redis';

import { AdminConfig } from './admin.types';
import { ConfigConflictError, UserExistsError } from './config-errors';
import {
  MEMO_DEFAULT_MAX_TOTAL,
  MEMO_MAX_CONTENT_LENGTH,
  MEMO_MAX_TOTAL_LIMIT,
  MEMO_MIN_TOTAL_LIMIT,
} from './memo-config';
import {
  dispatchMemoEvent,
  formatMemoForViewer,
  MEMO_PUBSUB_CHANNEL,
  MemoBroadcastEvent,
} from './memo-events';
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
  verifyPasswordDummy,
} from './password';
import { AddMemoOptions, Favorite, IStorage, Memo, PlayRecord, SkipConfig, UpdateMemoPatch } from './types';

// 🛡️ 逻辑修复 (LOG-07)：前后端统一搜索历史最大条数为 40 条
const SEARCH_HISTORY_LIMIT = 40;
// 批量 MGET 分片大小，避免单次命令参数过长
const MGET_BATCH_SIZE = 200;
// 用户索引 Set 键名（避免每 5 秒全库 SCAN u:*:pwd）
const USERS_INDEX_KEY = 'sys:users';
const USERS_INDEX_INIT_KEY = 'sys:users:initialized';
const CRON_CURSOR_KEY = 'sys:cron:user_cursor';

// 🛡️ 安全加固 (SEC-07 / SEC-NEW-06)：转义 Redis Glob 通配符，防止跨租户键名遍历注入
function escapeRedisPattern(str: string): string {
  return str.replace(/([*?[\]\\])/g, '\\$1');
}

// Memo全站最大条数限制
const MEMO_LIMIT = MEMO_DEFAULT_MAX_TOTAL;

// 2.8.13：原子条件 SREM Lua 脚本——仅当对应值键确实不存在时才从索引 Set 移除成员，
// 彻底消除“清空记录/自愈清理”与“同一条记录并发重写”交错导致的永久隐身（ABA 竞态）
const SREM_IF_VALUE_MISSING_LUA = `
  local idxKey = KEYS[1]
  local valuePrefix = ARGV[1]
  local removed = 0
  for i = 2, #ARGV do
    local member = ARGV[i]
    if redis.call('EXISTS', valuePrefix .. member) == 0 then
      removed = removed + redis.call('SREM', idxKey, member)
    end
  end
  return removed
`;

// 2.8.10：单条原子 Lua CAS 脚本替代单例连接上的 WATCH/MULTI/EXEC，彻底消除并发覆盖与超发竞态
const SET_ADMIN_CONFIG_CAS_LUA = `
  local key = KEYS[1]
  local expectedVersion = tonumber(ARGV[1])
  local payload = ARGV[2]

  local raw = redis.call('GET', key)
  local currentVersion = 0
  if raw then
    local ok, parsed = pcall(cjson.decode, raw)
    if ok and type(parsed) == 'table' and type(parsed['configVersion']) == 'number' then
      currentVersion = parsed['configVersion']
    end
  end

  if currentVersion ~= expectedVersion then
    return 0
  end

  redis.call('SET', key, payload)
  return 1
`;

/**
 * 防御性 JSON 解析，防止脏数据导致进程崩溃
 */
function safeJsonParse<T>(val: string | null): T | null {
  if (!val) return null;
  try {
    return JSON.parse(val) as T;
  } catch (err) {
    console.error('Failed to parse JSON from Redis:', err);
    return null;
  }
}

export class RedisStorage implements IStorage {
  private client: RedisClientType;

  constructor() {
    this.client = getRedisClient();
  }

  /** 分批 MGET 读取多个键，将 N 次串行 RTT 合并为 ceil(N/200) 次批量请求 */
  private async batchGetValues(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    const results: (string | null)[] = [];
    const hasMGet = typeof (this.client as any).mGet === 'function';

    for (let i = 0; i < keys.length; i += MGET_BATCH_SIZE) {
      const chunk = keys.slice(i, i + MGET_BATCH_SIZE);
      if (hasMGet) {
        const vals = (await (this.client as any).mGet(chunk)) as (string | null)[];
        results.push(...vals);
      } else {
        const vals = await Promise.all(chunk.map((k) => this.client.get(k)));
        results.push(...vals);
      }
    }
    return results;
  }

  // ---------- 播放记录 ----------
  private prKey(user: string, key: string) {
    return `u:${user}:pr:${key}`; // u:username:pr:source+id
  }

  private prIdxKey(user: string) {
    return `u:${user}:pridx`; // 播放记录索引 Set：成员为 prKey 的 key 部分（source+id）
  }

  private favIdxKey(user: string) {
    return `u:${user}:favidx`; // 收藏索引 Set：成员为 favKey 的 key 部分（source+id）
  }

  private skipIdxKey(user: string) {
    return `u:${user}:skipidx`; // 跳过片头片尾配置索引 Set：成员为 skipKey 的 key 部分（source+id）
  }

  private idxKey(user: string, kind: 'pr' | 'fav' | 'skip') {
    if (kind === 'pr') return this.prIdxKey(user);
    if (kind === 'fav') return this.favIdxKey(user);
    return this.skipIdxKey(user);
  }

  private idxInitKey(user: string, kind: 'pr' | 'fav' | 'skip') {
    if (kind === 'pr') return `u:${user}:pridx:init`;
    if (kind === 'fav') return `u:${user}:favidx:init`;
    return `u:${user}:skipidx:init`;
  }

  /** 分批 SADD，避免单次命令参数过长 */
  private async batchSetAdd(key: string, members: string[]): Promise<void> {
    for (let i = 0; i < members.length; i += MGET_BATCH_SIZE) {
      await (this.client as any).sAdd(key, members.slice(i, i + MGET_BATCH_SIZE));
    }
  }

  /** 分批 SREM，避免单次命令参数过长 */
  private async batchSetRem(key: string, members: string[]): Promise<void> {
    for (let i = 0; i < members.length; i += MGET_BATCH_SIZE) {
      await (this.client as any).sRem(key, members.slice(i, i + MGET_BATCH_SIZE));
    }
  }

  /**
   * 分批原子条件 SREM：仅当对应值键当前不存在时才移除索引成员。
   * 客户端不支持 eval 时降级为普通分批 SREM。
   */
  private async batchSetRemIfMissing(
    idxKey: string,
    valuePrefix: string,
    members: string[]
  ): Promise<void> {
    const hasEval = typeof (this.client as any).eval === 'function';
    for (let i = 0; i < members.length; i += MGET_BATCH_SIZE) {
      const chunk = members.slice(i, i + MGET_BATCH_SIZE);
      if (hasEval) {
        await this.client.eval(SREM_IF_VALUE_MISSING_LUA, {
          keys: [idxKey],
          arguments: [valuePrefix, ...chunk],
        });
      } else {
        await (this.client as any).sRem(idxKey, chunk);
      }
    }
  }

  /** 分批 DEL，避免单次命令参数过长 */
  private async batchDelKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += MGET_BATCH_SIZE) {
      await this.client.del(keys.slice(i, i + MGET_BATCH_SIZE));
    }
  }

  /** 当前客户端是否具备索引所需的 Set 命令（与 getAllUsers 的能力探测保持一致） */
  private hasIndexSetOps(): boolean {
    const c = this.client as any;
    return (
      typeof c.sMembers === 'function' &&
      typeof c.sAdd === 'function' &&
      typeof c.sRem === 'function' &&
      typeof c.sCard === 'function' &&
      typeof c.exists === 'function'
    );
  }

  /**
   * 🛡️ 性能与可靠性修复 (PERF-SCAN / 2.8.11)：确保每用户播放记录/收藏/跳过配置索引已回填。
   * 仅在全部 SADD 分片写入成功后才置位 initKey，若任一分片失败则返回 false 回退 SCAN 等待下次重试，
   * 彻底杜绝瞬时失败后强置 initKey=1 导致历史数据永久隐身的风险。
   */
  private async ensureUserIndex(
    userName: string,
    kind: 'pr' | 'fav' | 'skip',
    valuePrefix: string
  ): Promise<boolean> {
    if (!this.hasIndexSetOps()) return false;
    const initKey = this.idxInitKey(userName, kind);
    const initialized = await this.client.exists(initKey);
    if (initialized === 1) return true;

    const safeUser = escapeRedisPattern(userName);
    const keys = await this.scanKeys(`u:${safeUser}:${kind}:*`);
    const members = keys
      .filter((k) => k.startsWith(valuePrefix))
      .map((k) => k.slice(valuePrefix.length));
    try {
      if (members.length > 0) {
        await this.batchSetAdd(this.idxKey(userName, kind), members);
      }
      await this.client.set(initKey, '1');
      return true;
    } catch {
      return false;
    }
  }

  async getPlayRecord(
    userName: string,
    key: string
  ): Promise<PlayRecord | null> {
    const val = await this.client.get(this.prKey(userName, key));
    return safeJsonParse<PlayRecord>(val);
  }

  /**
   * 🛡️ 逻辑修复 (L-08)：用 SCAN 迭代代替 KEYS。KEYS 是 O(N) 的阻塞命令，库大了会卡住整个 Redis 实例。
   * SCAN 分批返回、不阻塞；同一个键可能被重复返回，这里去重。
   */
  private async scanKeys(pattern: string): Promise<string[]> {
    const found = new Set<string>();
    if (typeof (this.client as any).scan === 'function') {
      let cursor = 0;
      do {
        const reply: { cursor: number | string; keys: string[] } = await (
          this.client as any
        ).scan(cursor, {
          MATCH: pattern,
          COUNT: 200,
        });
        cursor = Number(reply?.cursor ?? 0);
        for (const k of reply?.keys || []) {
          found.add(String(k));
        }
      } while (cursor !== 0);
      return Array.from(found);
    }
    for await (const key of this.client.scanIterator({
      MATCH: pattern,
      COUNT: 200,
    })) {
      found.add(key as unknown as string);
    }
    return Array.from(found);
  }

  async setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void> {
    await this.client.set(this.prKey(userName, key), JSON.stringify(record));
    // 同步维护每用户索引 Set（失败不影响写入本身，索引可由回填/自愈修复）
    if (typeof (this.client as any).sAdd === 'function') {
      await (this.client as any)
        .sAdd(this.prIdxKey(userName), key)
        .catch(() => undefined);
    }
  }

  async getAllPlayRecords(
    userName: string
  ): Promise<Record<string, PlayRecord>> {
    const prefix = `u:${userName}:pr:`;

    // 🛡️ 性能修复 (PERF-SCAN)：优先走每用户索引 Set，避免全库 SCAN
    if (await this.ensureUserIndex(userName, 'pr', prefix)) {
      const members = (await (this.client as any).sMembers(
        this.prIdxKey(userName)
      )) as string[];
      if (!Array.isArray(members) || members.length === 0) return {};

      const keys = members.map((m) => prefix + m);
      const values = await this.batchGetValues(keys);
      const result: Record<string, PlayRecord> = {};
      const stale: string[] = [];
      for (let i = 0; i < members.length; i++) {
        const parsed = safeJsonParse<PlayRecord>(values[i]);
        if (parsed) {
          result[members[i]] = parsed;
        } else if (values[i] === null) {
          // 索引成员对应的值已不存在 → 顺手清掉该成员（自愈）
          stale.push(members[i]);
        }
      }
      if (stale.length > 0) {
        await this.batchSetRemIfMissing(
          this.prIdxKey(userName),
          prefix,
          stale
        ).catch(() => undefined);
      }
      return result;
    }

    const safeUser = escapeRedisPattern(userName);
    const pattern = `u:${safeUser}:pr:*`;
    const keys: string[] = await this.scanKeys(pattern);
    if (keys.length === 0) return {};

    const values = await this.batchGetValues(keys);
    const result: Record<string, PlayRecord> = {};
    for (let i = 0; i < keys.length; i++) {
      const fullKey = keys[i];
      const parsed = safeJsonParse<PlayRecord>(values[i]);
      if (parsed && fullKey.startsWith(prefix)) {
        const keyPart = fullKey.slice(prefix.length);
        result[keyPart] = parsed;
      }
    }
    return result;
  }

  async countPlayRecords(userName: string): Promise<number> {
    const prefix = `u:${userName}:pr:`;
    // 🛡️ 性能修复 (PERF-SCAN)：索引可用时直接 SCARD，不再全库 SCAN
    if (await this.ensureUserIndex(userName, 'pr', prefix)) {
      return (await (this.client as any).sCard(
        this.prIdxKey(userName)
      )) as number;
    }
    const safeUser = escapeRedisPattern(userName);
    const keys = await this.scanKeys(`u:${safeUser}:pr:*`);
    return keys.length;
  }

  async deletePlayRecord(userName: string, key: string): Promise<void> {
    await this.client.del(this.prKey(userName, key));
    if (typeof (this.client as any).sRem === 'function') {
      // 🛡️ 并发修复：改走原子条件 SREM——值键已被并发重写时保留索引成员，堵单删 ABA 残余
      await this.batchSetRemIfMissing(
        this.prIdxKey(userName),
        `u:${userName}:pr:`,
        [key]
      ).catch(() => undefined);
    }
  }

  async deleteAllPlayRecords(userName: string): Promise<void> {
    const prefix = `u:${userName}:pr:`;
    // 🛡️ 性能与并发修复 (2.8.11)：仅按快照成员分批删值键与 SREM，避免整键 DEL 误伤并发新写入的索引成员
    if (await this.ensureUserIndex(userName, 'pr', prefix)) {
      const members = (await (this.client as any).sMembers(
        this.prIdxKey(userName)
      )) as string[];
      if (Array.isArray(members) && members.length > 0) {
        const keys = members.map((m) => prefix + m);
        await this.batchDelKeys(keys);
        await this.batchSetRemIfMissing(
          this.prIdxKey(userName),
          prefix,
          members
        ).catch(() => undefined);
      }
      return;
    }
    const safeUser = escapeRedisPattern(userName);
    const keys = await this.scanKeys(`u:${safeUser}:pr:*`);
    if (keys.length > 0) {
      await this.batchDelKeys(keys);
    }
  }

  // ---------- 收藏 ----------
  private favKey(user: string, key: string) {
    return `u:${user}:fav:${key}`;
  }

  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    const val = await this.client.get(this.favKey(userName, key));
    return safeJsonParse<Favorite>(val);
  }

  async setFavorite(
    userName: string,
    key: string,
    favorite: Favorite
  ): Promise<void> {
    await this.client.set(this.favKey(userName, key), JSON.stringify(favorite));
    // 同步维护每用户收藏索引 Set（与播放记录同一套 PERF-SCAN 修复）
    if (typeof (this.client as any).sAdd === 'function') {
      await (this.client as any)
        .sAdd(this.favIdxKey(userName), key)
        .catch(() => undefined);
    }
  }

  async getAllFavorites(userName: string): Promise<Record<string, Favorite>> {
    const prefix = `u:${userName}:fav:`;

    // 🛡️ 性能修复 (PERF-SCAN)：优先走每用户索引 Set，避免全库 SCAN
    if (await this.ensureUserIndex(userName, 'fav', prefix)) {
      const members = (await (this.client as any).sMembers(
        this.favIdxKey(userName)
      )) as string[];
      if (!Array.isArray(members) || members.length === 0) return {};

      const keys = members.map((m) => prefix + m);
      const values = await this.batchGetValues(keys);
      const result: Record<string, Favorite> = {};
      const stale: string[] = [];
      for (let i = 0; i < members.length; i++) {
        const parsed = safeJsonParse<Favorite>(values[i]);
        if (parsed) {
          result[members[i]] = parsed;
        } else if (values[i] === null) {
          // 索引成员对应的值已不存在 → 顺手清掉该成员（自愈）
          stale.push(members[i]);
        }
      }
      if (stale.length > 0) {
        await this.batchSetRemIfMissing(
          this.favIdxKey(userName),
          prefix,
          stale
        ).catch(() => undefined);
      }
      return result;
    }

    const safeUser = escapeRedisPattern(userName);
    const pattern = `u:${safeUser}:fav:*`;
    const keys: string[] = await this.scanKeys(pattern);
    if (keys.length === 0) return {};

    const values = await this.batchGetValues(keys);
    const result: Record<string, Favorite> = {};
    for (let i = 0; i < keys.length; i++) {
      const fullKey = keys[i];
      const parsed = safeJsonParse<Favorite>(values[i]);
      if (parsed && fullKey.startsWith(prefix)) {
        const keyPart = fullKey.slice(prefix.length);
        result[keyPart] = parsed;
      }
    }
    return result;
  }

  async countFavorites(userName: string): Promise<number> {
    const prefix = `u:${userName}:fav:`;
    // 🛡️ 性能修复 (PERF-SCAN)：索引可用时直接 SCARD，不再全库 SCAN
    if (await this.ensureUserIndex(userName, 'fav', prefix)) {
      return (await (this.client as any).sCard(
        this.favIdxKey(userName)
      )) as number;
    }
    const safeUser = escapeRedisPattern(userName);
    const keys = await this.scanKeys(`u:${safeUser}:fav:*`);
    return keys.length;
  }

  async deleteFavorite(userName: string, key: string): Promise<void> {
    await this.client.del(this.favKey(userName, key));
    if (typeof (this.client as any).sRem === 'function') {
      // 🛡️ 并发修复：改走原子条件 SREM——值键已被并发重写时保留索引成员，堵单删 ABA 残余
      await this.batchSetRemIfMissing(
        this.favIdxKey(userName),
        `u:${userName}:fav:`,
        [key]
      ).catch(() => undefined);
    }
  }

  async deleteAllFavorites(userName: string): Promise<void> {
    const prefix = `u:${userName}:fav:`;
    // 🛡️ 性能与并发修复 (2.8.11)：仅按快照成员分批删值键与 SREM，避免整键 DEL 误伤并发新写入的索引成员
    if (await this.ensureUserIndex(userName, 'fav', prefix)) {
      const members = (await (this.client as any).sMembers(
        this.favIdxKey(userName)
      )) as string[];
      if (Array.isArray(members) && members.length > 0) {
        const keys = members.map((m) => prefix + m);
        await this.batchDelKeys(keys);
        await this.batchSetRemIfMissing(
          this.favIdxKey(userName),
          prefix,
          members
        ).catch(() => undefined);
      }
      return;
    }
    const safeUser = escapeRedisPattern(userName);
    const keys = await this.scanKeys(`u:${safeUser}:fav:*`);
    if (keys.length > 0) {
      await this.batchDelKeys(keys);
    }
  }

  // ---------- 用户注册 / 登录 ----------
  private userPwdKey(user: string) {
    return `u:${user}:pwd`;
  }

  private userLowerLockKey(userName: string): string {
    return `u_lc:${userName.toLowerCase()}`;
  }

  async registerUser(userName: string, password: string): Promise<void> {
    const hashedPassword = await hashPassword(password);
    // 大小写无关的原子占位锁：防止并发同时注册 Alice 与 alice 绕过不区分大小写唯一性约束
    const lowerKey = this.userLowerLockKey(userName);
    const lowerClaimed = await this.client.set(lowerKey, userName, { NX: true });
    if (lowerClaimed === null) {
      throw new UserExistsError();
    }
    // 原子判重：SET NX 只会让同名并发注册中的第一个成功，其余收到 null
    const created = await this.client.set(
      this.userPwdKey(userName),
      hashedPassword,
      { NX: true }
    );
    if (created === null) {
      if (typeof (this.client as any).del === 'function') {
        await this.client.del(lowerKey).catch(() => undefined);
      }
      throw new UserExistsError();
    }
    // 同步维护用户索引 Set
    if (typeof (this.client as any).sAdd === 'function') {
      await (this.client as any).sAdd(USERS_INDEX_KEY, userName).catch(() => undefined);
    }
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    const stored = await this.client.get(this.userPwdKey(userName));
    if (stored === null) return await verifyPasswordDummy(password);
    const ok = await verifyPassword(password, stored);
    // 2.8.10：验证通过且为历史明文或旧版低迭代哈希时，透明升级为 600k PBKDF2-SHA256
    if (ok && needsPasswordRehash(stored)) {
      try {
        const upgraded = await hashPassword(password);
        await this.client.set(this.userPwdKey(userName), upgraded);
      } catch (err) {
        console.warn(`透明升级用户 ${userName} 密码哈希失败（不影响本次登录）:`, err);
      }
    }
    return ok;
  }

  async checkUserExist(userName: string): Promise<boolean> {
    const exists = await this.client.exists(this.userPwdKey(userName));
    return exists === 1;
  }

  async changePassword(userName: string, newPassword: string): Promise<void> {
    const hashedPassword = await hashPassword(newPassword);
    await this.client.set(this.userPwdKey(userName), hashedPassword);
  }

  async deleteUser(userName: string): Promise<void> {
    await this.client.del(this.userPwdKey(userName));
    await this.client.del(this.userLowerLockKey(userName));
    await this.client.del(this.shKey(userName));
    await this.client.del(`memo:rate:${userName}`);
    if (typeof (this.client as any).sRem === 'function') {
      await (this.client as any).sRem(USERS_INDEX_KEY, userName).catch(() => undefined);
    }

    // 🛡️ 性能与清理修复 (2.8.11)：一并删除每用户 pr/fav/skip 索引 Set 与回填标记键，并分片删除值键
    await this.client.del(this.prIdxKey(userName));
    await this.client.del(this.idxInitKey(userName, 'pr'));
    await this.client.del(this.favIdxKey(userName));
    await this.client.del(this.idxInitKey(userName, 'fav'));
    await this.client.del(this.skipIdxKey(userName));
    await this.client.del(this.idxInitKey(userName, 'skip'));

    // 🛡️ 安全修复 (SEC-NEW-06)：转义 userName 中的 Glob 通配符，防止删除含特殊字符的历史账号时误删全库
    const safeUser = escapeRedisPattern(userName);

    const playRecordKeys = await this.scanKeys(`u:${safeUser}:pr:*`);
    if (playRecordKeys.length > 0) {
      await this.batchDelKeys(playRecordKeys);
    }

    const favoriteKeys = await this.scanKeys(`u:${safeUser}:fav:*`);
    if (favoriteKeys.length > 0) {
      await this.batchDelKeys(favoriteKeys);
    }

    const skipKeys = await this.scanKeys(`u:${safeUser}:skip:*`);
    if (skipKeys.length > 0) {
      await this.batchDelKeys(skipKeys);
    }

    // 清理全员共享Write Chat中该用户发布的所有记录
    const rawList = await this.client.lRange(this.memosKey(), 0, -1);
    if (rawList && rawList.length > 0) {
      for (const itemStr of rawList) {
        const memo = safeJsonParse<Memo>(itemStr);
        if (memo && memo.username === userName) {
          await this.client.lRem(this.memosKey(), 0, itemStr);
          await this.publishMemoEvent({ type: 'deleted', id: memo.id });
        }
      }
    }
  }

  // ---------- 搜索历史 ----------
  private shKey(user: string) {
    return `u:${user}:sh`;
  }

  async getSearchHistory(userName: string): Promise<string[]> {
    return await this.client.lRange(this.shKey(userName), 0, SEARCH_HISTORY_LIMIT - 1);
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    const key = this.shKey(userName);
    await this.client.lRem(key, 0, keyword);
    await this.client.lPush(key, keyword);
    await this.client.lTrim(key, 0, SEARCH_HISTORY_LIMIT - 1);
  }

  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    const key = this.shKey(userName);
    if (keyword) {
      await this.client.lRem(key, 0, keyword);
    } else {
      await this.client.del(key);
    }
  }

  // ---------- 获取全部用户（2.8.10：优先使用 sys:users 索引 Set，首次冷启动自动回填） ----------
  async getAllUsers(): Promise<string[]> {
    const hasSetOps =
      typeof (this.client as any).sMembers === 'function' &&
      typeof (this.client as any).sAdd === 'function' &&
      typeof (this.client as any).exists === 'function';

    if (hasSetOps) {
      const initialized = await this.client.exists(USERS_INDEX_INIT_KEY);
      if (initialized === 1) {
        const members = (await (this.client as any).sMembers(USERS_INDEX_KEY)) as string[];
        return Array.isArray(members) ? members : [];
      }
      // 首次从历史数据回填索引 Set（仅执行一次全库 SCAN）
      const keys = await this.scanKeys('u:*:pwd');
      const users = keys
        .map((k) => {
          const match = k.match(/^u:(.+?):pwd$/);
          return match ? match[1] : undefined;
        })
        .filter((u): u is string => typeof u === 'string');

      if (users.length > 0) {
        await (this.client as any).sAdd(USERS_INDEX_KEY, users).catch(() => undefined);
      }
      await this.client.set(USERS_INDEX_INIT_KEY, '1').catch(() => undefined);
      return users;
    }

    const keys = await this.scanKeys('u:*:pwd');
    return keys
      .map((k) => {
        const match = k.match(/^u:(.+?):pwd$/);
        return match ? match[1] : undefined;
      })
      .filter((u): u is string => typeof u === 'string');
  }

  // ---------- 管理员配置 ----------
  private adminConfigKey() {
    return 'admin:config';
  }

  async getAdminConfig(): Promise<AdminConfig | null> {
    const val = await this.client.get(this.adminConfigKey());
    return safeJsonParse<AdminConfig>(val);
  }

  async setAdminConfig(config: AdminConfig): Promise<void> {
    const key = this.adminConfigKey();
    const expectedVersion = config.configVersion ?? 0;
    const newVersion = expectedVersion + 1;
    const newConfig = { ...config, configVersion: newVersion };
    const payload = JSON.stringify(newConfig);

    // 2.8.10：单条原子 Lua CAS 脚本，避免共享单例连接上 WATCH/UNWATCH 并发互冲
    const ok = await this.client.eval(SET_ADMIN_CONFIG_CAS_LUA, {
      keys: [key],
      arguments: [String(expectedVersion), payload],
    });

    if (Number(ok) !== 1) {
      throw new ConfigConflictError();
    }

    config.configVersion = newVersion;
  }

  // ---------- Cron 轮转游标 ----------
  async getCronCursor(): Promise<number> {
    const val = await this.client.get(CRON_CURSOR_KEY);
    const n = Number(val);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  async setCronCursor(cursor: number): Promise<void> {
    await this.client.set(CRON_CURSOR_KEY, String(Math.max(0, Math.floor(cursor))));
  }

  async acquireCronLock(token: string, ttlMs: number): Promise<boolean> {
    const ok = await this.client.set('cron:lock', token, {
      NX: true,
      PX: Math.max(5000, Math.floor(ttlMs)),
    });
    return ok !== null;
  }

  async releaseCronLock(token: string): Promise<void> {
    const lua = `
      if redis.call('GET', KEYS[1]) == ARGV[1] then
        return redis.call('DEL', KEYS[1])
      end
      return 0
    `;
    if (typeof (this.client as any).eval === 'function') {
      await this.client.eval(lua, { keys: ['cron:lock'], arguments: [token] });
    }
  }

  // =========================================================================
  // 跳过片头片尾配置 (SkipConfig)
  // =========================================================================

  private skipKey(user: string, key: string) {
    return `u:${user}:skip:${key}`;
  }

  async getSkipConfig(userName: string, key: string): Promise<SkipConfig | null> {
    const val = await this.client.get(this.skipKey(userName, key));
    return safeJsonParse<SkipConfig>(val);
  }

  async setSkipConfig(
    userName: string,
    key: string,
    config: SkipConfig
  ): Promise<void> {
    await this.client.set(this.skipKey(userName, key), JSON.stringify(config));
    if (typeof (this.client as any).sAdd === 'function') {
      await (this.client as any)
        .sAdd(this.skipIdxKey(userName), key)
        .catch(() => undefined);
    }
  }

  async getAllSkipConfigs(userName: string): Promise<Record<string, SkipConfig>> {
    const prefix = `u:${userName}:skip:`;

    // 🛡️ 性能修复 (2.8.11)：跳过配置纳入每用户 Set 索引，避免切源保存/读取触发全库 SCAN
    if (await this.ensureUserIndex(userName, 'skip', prefix)) {
      const members = (await (this.client as any).sMembers(
        this.skipIdxKey(userName)
      )) as string[];
      if (!Array.isArray(members) || members.length === 0) return {};

      const keys = members.map((m) => prefix + m);
      const values = await this.batchGetValues(keys);
      const result: Record<string, SkipConfig> = {};
      const stale: string[] = [];
      for (let i = 0; i < members.length; i++) {
        const parsed = safeJsonParse<SkipConfig>(values[i]);
        if (parsed) {
          result[members[i]] = parsed;
        } else if (values[i] === null) {
          stale.push(members[i]);
        }
      }
      if (stale.length > 0) {
        await this.batchSetRemIfMissing(
          this.skipIdxKey(userName),
          prefix,
          stale
        ).catch(() => undefined);
      }
      return result;
    }

    const safeUser = escapeRedisPattern(userName);
    const pattern = `u:${safeUser}:skip:*`;
    const keys: string[] = await this.scanKeys(pattern);
    if (keys.length === 0) return {};

    const values = await this.batchGetValues(keys);
    const result: Record<string, SkipConfig> = {};
    for (let i = 0; i < keys.length; i++) {
      const fullKey = keys[i];
      const parsed = safeJsonParse<SkipConfig>(values[i]);
      if (parsed && fullKey.startsWith(prefix)) {
        const keyPart = fullKey.slice(prefix.length);
        result[keyPart] = parsed;
      }
    }
    return result;
  }

  async countSkipConfigs(userName: string): Promise<number> {
    const prefix = `u:${userName}:skip:`;
    if (await this.ensureUserIndex(userName, 'skip', prefix)) {
      return (await (this.client as any).sCard(
        this.skipIdxKey(userName)
      )) as number;
    }
    const safeUser = escapeRedisPattern(userName);
    const keys = await this.scanKeys(`u:${safeUser}:skip:*`);
    return keys.length;
  }

  async deleteSkipConfig(userName: string, key: string): Promise<void> {
    await this.client.del(this.skipKey(userName, key));
    if (typeof (this.client as any).sRem === 'function') {
      // 🛡️ 并发修复：改走原子条件 SREM——值键已被并发重写时保留索引成员，堵单删 ABA 残余
      await this.batchSetRemIfMissing(
        this.skipIdxKey(userName),
        `u:${userName}:skip:`,
        [key]
      ).catch(() => undefined);
    }
  }

  // =========================================================================
  // 全员共享Write Chat (Memos)
  // =========================================================================

  private memosKey() {
    return 'global:memos';
  }

  async getMemos(userName?: string, isAdmin = false): Promise<Memo[]> {
    const rawList = await this.client.lRange(this.memosKey(), 0, -1);
    if (!rawList || rawList.length === 0) return [];

    const parsed = rawList.flatMap((itemStr) => {
      const memo = safeJsonParse<Memo>(itemStr);
      if (!memo) return [];
      return [formatMemoForViewer(memo, userName, isAdmin)];
    });

    const pinned = parsed.filter((m) => m.pinned);
    const regular = parsed.filter((m) => !m.pinned);
    return [...pinned, ...regular];
  }

  private async publishMemoEvent(event: MemoBroadcastEvent): Promise<void> {
    if (typeof (this.client as any).publish === 'function') {
      try {
        await (this.client as any).publish(
          MEMO_PUBSUB_CHANNEL,
          JSON.stringify(event)
        );
        return;
      } catch (err) {
        console.warn('发布 Memo Redis Pub/Sub 事件失败，降级为本进程扇出:', err);
      }
    }
    dispatchMemoEvent(event);
  }

  /**
   * 仅按上限滚动裁剪「闲聊 (chat)」分类记录，优先保护该分类下的置顶（pinned）记录，
   * 绝不清理非闲聊分类（长文 / 精选 / 公告 / 收藏）的任何历史数据。
   */
  async trimMemos(maxChatMemos: number): Promise<number> {
    const safeLimit = Math.min(
      Math.max(Math.floor(maxChatMemos || MEMO_LIMIT), MEMO_MIN_TOTAL_LIMIT),
      MEMO_MAX_TOTAL_LIMIT
    );
    const rawList = await this.client.lRange(this.memosKey(), 0, -1);
    if (!rawList || rawList.length === 0) return 0;

    const chatEntries: Array<{ idx: number; raw: string; memo: Memo | null }> = [];
    rawList.forEach((raw, idx) => {
      const memo = safeJsonParse<Memo>(raw);
      const tag = memo?.tag || 'chat';
      if (tag === 'chat') {
        chatEntries.push({ idx, raw, memo });
      }
    });

    if (chatEntries.length <= safeLimit) return 0;

    // 在 chat 分类内：先保留所有置顶记录，再按最新优先保留非置顶记录，直至达到 safeLimit
    const keepChatIndices = new Set<number>();
    for (const entry of chatEntries) {
      if (entry.memo?.pinned) {
        keepChatIndices.add(entry.idx);
      }
    }
    for (const entry of chatEntries) {
      if (keepChatIndices.size >= safeLimit) break;
      if (!keepChatIndices.has(entry.idx)) {
        keepChatIndices.add(entry.idx);
      }
    }

    const removed: Array<{ raw: string; id?: number }> = [];
    for (let i = chatEntries.length - 1; i >= 0; i--) {
      const entry = chatEntries[i];
      if (!keepChatIndices.has(entry.idx)) {
        removed.push({ raw: entry.raw, id: entry.memo?.id });
      }
    }

    if (removed.length === 0) return 0;

    for (const item of removed) {
      await this.client.lRem(this.memosKey(), 1, item.raw);
      if (typeof item.id === 'number') {
        await this.publishMemoEvent({ type: 'deleted', id: item.id });
      }
    }
    return removed.length;
  }

  async addMemo(
    userName: string,
    content: string,
    options?: AddMemoOptions
  ): Promise<Memo> {
    const trimmed = content?.trim();
    if (!trimmed || trimmed.length === 0) {
      throw new Error('Write Chat内容不能为空');
    }
    if (trimmed.length > MEMO_MAX_CONTENT_LENGTH) {
      throw new Error(`Write Chat内容不能超过 ${MEMO_MAX_CONTENT_LENGTH} 个字符`);
    }

    const rateLimit = options?.rateLimit ?? {
      exempt: options?.role === 'owner',
      count: 2,
      windowMinutes: 10,
    };

    if (!rateLimit.exempt && rateLimit.count > 0 && rateLimit.windowMinutes > 0) {
      const windowMs = rateLimit.windowMinutes * 60 * 1000;
      const isAllowed = await this.checkRateLimit(
        `memo:rate:${userName}`,
        rateLimit.count,
        windowMs
      );
      if (!isAllowed) {
        throw new Error(
          `发布过于频繁，${rateLimit.windowMinutes} 分钟内最多只能发布 ${rateLimit.count} 条Write Chat。`
        );
      }
    }

    const memoData: Memo = {
      id: Date.now() * 1000 + Math.floor(Math.random() * 1000),
      username: userName,
      role: options?.role || 'user',
      content: trimmed,
      created_at: Date.now(),
      tag: options?.tag || 'chat',
      pinned: false,
      status: null,
      reply_to: options?.reply_to ?? null,
      reactions: {},
    };
    const jsonStr = JSON.stringify(memoData);

    const targetTag = memoData.tag || 'chat';
    if (
      targetTag !== 'chat' &&
      !options?.bypassTagLimit &&
      typeof options?.tagLimit === 'number' &&
      options.tagLimit > 0
    ) {
      // Lua 原子校验该非闲聊分类当前条数 < 上限再写入，杜绝并发超发且不删除旧记录
      const atomicTagPushLua = `
        local key = KEYS[1]
        local targetTag = ARGV[1]
        local limit = tonumber(ARGV[2])
        local newVal = ARGV[3]
        local items = redis.call('LRANGE', key, 0, -1)
        local count = 0
        for i = 1, #items do
          local ok, obj = pcall(cjson.decode, items[i])
          if ok and type(obj) == 'table' and obj.tag == targetTag then
            count = count + 1
          end
        end
        if count >= limit then
          return 0
        end
        redis.call('LPUSH', key, newVal)
        return 1
      `;
      const pushRes = await this.client.eval(atomicTagPushLua, {
        keys: [this.memosKey()],
        arguments: [targetTag, options.tagLimit.toString(), jsonStr],
      });
      if (Number(pushRes) !== 1) {
        const label = options?.tagLabel || targetTag;
        throw new Error(
          `「${label}」分类已达上限（${options.tagLimit} 条），暂不支持继续发布，请联系站长清理旧记录或调高上限`
        );
      }
    } else {
      await this.client.lPush(this.memosKey(), jsonStr);
      if (targetTag === 'chat') {
        await this.trimMemos(options?.maxMemos ?? MEMO_LIMIT);
      }
    }
    await this.publishMemoEvent({ type: 'added', memo: memoData });

    return formatMemoForViewer(memoData, userName, true);
  }

  async updateMemo(
    userName: string,
    memoId: number,
    patch: UpdateMemoPatch,
    isAdmin = false,
    isOwner = false
  ): Promise<Memo | null> {
    const wantsAdminField =
      patch.pinned !== undefined || patch.status !== undefined;
    if (wantsAdminField && !isAdmin) {
      throw new Error('权限不足，仅管理员或站长可执行置顶与状态标记');
    }

    const wantsOwnerField =
      patch.content !== undefined || patch.tag !== undefined;
    if (wantsOwnerField && !isOwner) {
      throw new Error('权限不足，仅站长可编辑 Write Chat 内容与分类标签');
    }

    let trimmedEditContent: string | undefined;
    if (patch.content !== undefined) {
      trimmedEditContent = patch.content.trim();
      if (!trimmedEditContent || trimmedEditContent.length === 0) {
        throw new Error('Write Chat 内容不能为空');
      }
      if (trimmedEditContent.length > MEMO_MAX_CONTENT_LENGTH) {
        throw new Error(
          `Write Chat 内容不能超过 ${MEMO_MAX_CONTENT_LENGTH} 个字符`
        );
      }
    }

    if (patch.toggleReaction) {
      const ok = await this.checkRateLimit(`memo:react:${userName}`, 30, 60000);
      if (!ok) {
        throw new Error('互动操作过于频繁，请稍后再试');
      }
    }

    // 原子 CAS 写回 Lua 脚本：
    // 1. 优先校验原下标是否仍为读取时的精确旧 JSON；
    // 2. 若并发 lPush/lRem 引起下标漂移，则在 Lua 内原子重新定位精确旧 JSON；
    // 3. 仅当精确旧值仍存在时执行 LSET，彻底杜绝并发覆盖丢失互动或下标错位串改他人Write Chat。
    const casUpdateLua = `
      local key = KEYS[1]
      local expectedIdx = tonumber(ARGV[1])
      local expectedOld = ARGV[2]
      local newVal = ARGV[3]

      if redis.call('LINDEX', key, expectedIdx) == expectedOld then
        redis.call('LSET', key, expectedIdx, newVal)
        return 1
      end

      local items = redis.call('LRANGE', key, 0, -1)
      for i = 1, #items do
        if items[i] == expectedOld then
          redis.call('LSET', key, i - 1, newVal)
          return 1
        end
      end

      return 0
    `;

    const MAX_CAS_RETRIES = 12;
    const key = this.memosKey();

    for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt++) {
      const rawList = await this.client.lRange(key, 0, -1);
      if (!rawList || rawList.length === 0) return null;

      let targetIdx = -1;
      let targetRaw = '';
      let targetMemo: Memo | null = null;

      for (let idx = 0; idx < rawList.length; idx++) {
        const memo = safeJsonParse<Memo>(rawList[idx]);
        if (memo && memo.id === memoId) {
          targetIdx = idx;
          targetRaw = rawList[idx];
          targetMemo = memo;
          break;
        }
      }

      if (targetIdx < 0 || !targetMemo) {
        return null;
      }

      const updated: Memo = {
        ...targetMemo,
        reactions: targetMemo.reactions ? { ...targetMemo.reactions } : {},
      };

      if (patch.pinned !== undefined) {
        updated.pinned = Boolean(patch.pinned);
      }
      if (patch.status !== undefined) {
        updated.status = patch.status;
      }
      if (trimmedEditContent !== undefined) {
        updated.content = trimmedEditContent;
        updated.updated_at = Date.now();
      }
      if (patch.tag !== undefined) {
        updated.tag = patch.tag;
        updated.updated_at = Date.now();
      }
      if (patch.toggleReaction) {
        const reactionKey = patch.toggleReaction;
        const currentUsers = Array.isArray(updated.reactions?.[reactionKey])
          ? [...(updated.reactions?.[reactionKey] || [])]
          : [];
        const existingIdx = currentUsers.indexOf(userName);
        if (existingIdx >= 0) {
          currentUsers.splice(existingIdx, 1);
        } else if (currentUsers.length < 500) {
          currentUsers.push(userName);
        }
        if (updated.reactions) {
          updated.reactions[reactionKey] = currentUsers;
        }
      }

      const nextRaw = JSON.stringify(updated);
      const casResult = await this.client.eval(casUpdateLua, {
        keys: [key],
        arguments: [targetIdx.toString(), targetRaw, nextRaw],
      });

      if (Number(casResult) === 1) {
        await this.publishMemoEvent({ type: 'updated', memo: updated });
        return formatMemoForViewer(updated, userName, isAdmin);
      }

      // 发生并发写冲突（同条Write Chat被他人同时点赞/修改），短暂抖动退避后重读合并重试
      await new Promise((resolve) =>
        setTimeout(resolve, 4 + Math.floor(Math.random() * 12))
      );
    }

    throw new Error('当前互动并发较高，请稍后重试');
  }

  async deleteMemo(userName: string, memoId: number, isAdmin = false): Promise<boolean> {
    const key = this.memosKey();
    const MAX_DELETE_RETRIES = 6;

    for (let attempt = 0; attempt < MAX_DELETE_RETRIES; attempt++) {
      const rawList = await this.client.lRange(key, 0, -1);
      if (!rawList || rawList.length === 0) return false;

      let matchedRaw: string | null = null;
      let foundTarget = false;

      for (const itemStr of rawList) {
        const memo = safeJsonParse<Memo>(itemStr);
        if (memo && memo.id === memoId) {
          foundTarget = true;
          if (memo.username === userName || isAdmin) {
            matchedRaw = itemStr;
          }
          break;
        }
      }

      if (!foundTarget || !matchedRaw) return false;

      const removed = await this.client.lRem(key, 1, matchedRaw);
      if (Number(removed) > 0) {
        await this.publishMemoEvent({ type: 'deleted', id: memoId });
        return true;
      }

      // 并发点赞改写了 JSON 导致 lRem 返回 0，重新读取最新快照后重试删除
      await new Promise((resolve) =>
        setTimeout(resolve, 4 + Math.floor(Math.random() * 8))
      );
    }

    return false;
  }

  // =========================================================================
  // 全局分布式限流 (Rate Limiter) - 基于 Redis ZSET 滑动窗口 (Lua 原子脚本)
  // =========================================================================
  async checkRateLimit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const clearBefore = now - windowMs;
    const memberId = `${now}:${Math.random().toString(36).substring(2, 7)}`;

    const luaScript = `
      local key = KEYS[1]
      local clearBefore = tonumber(ARGV[1])
      local limit = tonumber(ARGV[2])
      local now = tonumber(ARGV[3])
      local memberId = ARGV[4]
      local windowMs = tonumber(ARGV[5])

      -- 1. 移除时间窗口外的过期记录
      redis.call('ZREMRANGEBYSCORE', key, '-inf', clearBefore)

      -- 2. 统计当前窗口内的请求数
      local currentCount = redis.call('ZCARD', key)

      -- 3. 判断是否超出限制
      if currentCount < limit then
          redis.call('ZADD', key, now, memberId)
          redis.call('PEXPIRE', key, windowMs)
          return 1
      else
          return 0
      end
    `;

    const result = await this.client.eval(luaScript, {
      keys: [key],
      arguments: [
        clearBefore.toString(),
        limit.toString(),
        now.toString(),
        memberId,
        windowMs.toString(),
      ],
    });

    return Number(result) === 1;
  }

  async resetRateLimit(key: string): Promise<void> {
    await this.client.del(key);
  }
}

// ---------- 命令超时与快速失败 ----------
export class RedisTimeoutError extends Error {
  constructor(message = 'Redis 命令超时') {
    super(message);
    this.name = 'RedisTimeoutError';
  }
}

export function getRedisCommandTimeoutMs(): number {
  const n = Number(process.env.REDIS_COMMAND_TIMEOUT_MS);
  return Number.isFinite(n) && n >= 200 ? Math.floor(n) : 3000;
}

export function withCommandTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs = getRedisCommandTimeoutMs()
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new RedisTimeoutError(`Redis 命令超过 ${timeoutMs}ms 未响应`)),
      timeoutMs
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function isThenable(v: any): v is PromiseLike<unknown> {
  return v && typeof v.then === 'function';
}

export class RedisUnavailableError extends Error {
  constructor(message = 'Redis 当前不可用') {
    super(message);
    this.name = 'RedisUnavailableError';
  }
}

// 这些成员不是“发命令”，不经过断路检查
const UNGATED = new Set([
  'on', 'once', 'off', 'emit', 'addListener', 'removeListener', 'removeAllListeners',
  'connect', 'disconnect', 'quit', 'destroy', 'duplicate', 'multi', 'sendCommand',
]);

export function wrapWithTimeout<T extends object>(
  target: T,
  gate?: () => void | Promise<void>,
  isChain = false
): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      const value = Reflect.get(t, prop, t);
      if (typeof value !== 'function') return value;
      if (prop === 'scanIterator') {
        return async function* (...args: any[]) {
          if (gate) {
            const g = gate();
            if (isThenable(g)) {
              await withCommandTimeout(g);
            }
          }
          const rawIterable = value.apply(t, args);
          const iterator = rawIterable[Symbol.asyncIterator]();
          for (;;) {
            const step: IteratorResult<unknown> = await withCommandTimeout(
              iterator.next()
            );
            if (step.done) break;
            yield step.value;
          }
        };
      }
      return (...args: any[]) => {
        const gated =
          gate &&
          typeof prop === 'string' &&
          (isChain ? prop === 'exec' || prop === 'execAsPipeline' : !UNGATED.has(prop));
        if (gated) {
          try {
            const g = gate!();
            if (isThenable(g)) {
              return withCommandTimeout(g.then(() => value.apply(t, args)));
            }
          } catch (e) {
            return Promise.reject(e);
          }
        }
        const result = value.apply(t, args);
        if (isThenable(result)) return withCommandTimeout(result);
        // multi() 等链式对象：继续包装，使 exec() 也有超时与断路检查
        if (
          result &&
          typeof result === 'object' &&
          result !== t &&
          typeof (result as any).exec === 'function'
        ) {
          return wrapWithTimeout(result, gate, true);
        }
        if (result === t) return receiver;
        return result;
      };
    },
  });
}

// 构建阶段（next build）会加载路由模块做静态分析，此时不应去连接 Redis
function isBuildPhase(): boolean {
  return process.env.NEXT_PHASE === 'phase-production-build';
}

// 单例标准 Redis 客户端
function getRedisClient(): RedisClientType {
  const globalKey = Symbol.for('__MOONTV_REDIS_CLIENT__');
  let client: RedisClientType | undefined = (global as any)[globalKey];

  if (!client) {
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

    const raw: RedisClientType = createClient({
      url: redisUrl,
      socket: {
        connectTimeout: 5000,
        // 断线后每 200ms 起递增重连，最长间隔 2 秒，永不放弃（Redis 恢复后自动恢复）
        reconnectStrategy: (retries: number) => Math.min((retries + 1) * 200, 2000),
      },
      // 断线期间最多排队 1000 条命令，超出立刻失败，避免内存与连接被挂起请求占满
      commandsQueueMaxLength: 1000,
    });

    raw.on('error', (err) => console.error('Redis Client Error', err));

    // 断路：曾经连通过或首次连接已失败且当前不 ready → 立即失败；首次连接阶段 → 最多等 5 秒 ready
    let everReady = false;
    let initialConnectFailed = false;
    raw.on('ready', () => {
      everReady = true;
      initialConnectFailed = false;
    });

    if (!isBuildPhase()) {
      raw.connect().then(() => {
        console.log('Local Redis client connected successfully');
      }).catch((err) => {
        initialConnectFailed = true;
        console.error('Failed to connect to local Redis:', err);
      });
    }

    const gate = (): void | Promise<void> => {
      if (raw.isReady) return;
      if (everReady || initialConnectFailed) throw new RedisUnavailableError();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          initialConnectFailed = true;
          raw.off('ready', onReady);
          reject(new RedisUnavailableError('Redis 尚未连接成功'));
        }, 5000);
        const onReady = () => {
          clearTimeout(timer);
          resolve();
        };
        raw.once('ready', onReady);
      });
    };

    client = wrapWithTimeout(raw, gate);
    (global as any)[globalKey] = client;
  }

  return client;
}

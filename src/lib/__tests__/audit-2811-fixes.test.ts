/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { webcrypto } from 'crypto';
import { TextDecoder, TextEncoder } from 'util';

(globalThis as any).crypto ??= webcrypto;
(globalThis as any).TextEncoder ??= TextEncoder;
(globalThis as any).TextDecoder ??= TextDecoder;

const kvStore = new Map<string, string>();
const setStore = new Map<string, Set<string>>();
let failNextSAdd = false;

async function defaultDel(k: string | string[]): Promise<number> {
  const arr = Array.isArray(k) ? k : [k];
  for (const key of arr) {
    kvStore.delete(key);
    setStore.delete(key);
  }
  return arr.length;
}

const fakeRedisClient: any = {
  isReady: true,
  on: jest.fn(),
  once: jest.fn(),
  off: jest.fn(),
  connect: jest.fn(() => Promise.resolve()),
  get: jest.fn(async (k: string) => kvStore.get(k) ?? null),
  mGet: jest.fn(async (keys: string[]) => keys.map((k) => kvStore.get(k) ?? null)),
  set: jest.fn(async (k: string, v: string) => {
    kvStore.set(k, v);
    return 'OK';
  }),
  del: jest.fn(async (k: string | string[]) => defaultDel(k)),
  exists: jest.fn(async (k: string) => (kvStore.has(k) || setStore.has(k) ? 1 : 0)),
  scan: jest.fn(async (_cursor: number, opts?: { MATCH?: string }) => {
    const pattern = opts?.MATCH || '*';
    const regex = new RegExp(
      '^' +
        pattern
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\\\*/g, '.*')
          .replace(/\*/g, '.*') +
        '$'
    );
    const keys = Array.from(kvStore.keys()).filter((k) => regex.test(k));
    return { cursor: 0, keys };
  }),
  sAdd: jest.fn(async (k: string, members: string | string[]) => {
    if (failNextSAdd) {
      failNextSAdd = false;
      throw new Error('simulated sAdd failure');
    }
    let set = setStore.get(k);
    if (!set) {
      set = new Set<string>();
      setStore.set(k, set);
    }
    const arr = Array.isArray(members) ? members : [members];
    let added = 0;
    for (const m of arr) {
      if (!set.has(m)) {
        set.add(m);
        added++;
      }
    }
    return added;
  }),
  sRem: jest.fn(async (k: string, members: string | string[]) => {
    const set = setStore.get(k);
    if (!set) return 0;
    const arr = Array.isArray(members) ? members : [members];
    let removed = 0;
    for (const m of arr) {
      if (set.delete(m)) removed++;
    }
    return removed;
  }),
  sMembers: jest.fn(async (k: string) => Array.from(setStore.get(k) || [])),
  sCard: jest.fn(async (k: string) => setStore.get(k)?.size ?? 0),
  eval: jest.fn(async (_script: string, opts: { keys: string[]; arguments: string[] }) => {
    const idxKey = opts.keys[0];
    const valuePrefix = opts.arguments[0];
    const set = setStore.get(idxKey);
    if (!set) return 0;
    let removed = 0;
    for (let i = 1; i < opts.arguments.length; i++) {
      const member = opts.arguments[i];
      if (!kvStore.has(valuePrefix + member) && set.delete(member)) {
        removed++;
      }
    }
    return removed;
  }),
};

jest.mock('redis', () => ({ createClient: jest.fn(() => fakeRedisClient) }));

const mockSafeFetch = jest.fn();
jest.mock('@/lib/safe-fetch', () => ({
  safeFetch: (...args: any[]) => mockSafeFetch(...args),
  readTextLimited: async (res: any) => res.text(),
  readJsonLimited: async (res: any) => res.json(),
}));

import { getDetailFromApi } from '../downstream';
import { RedisStorage } from '../redis.db';
import { getVideoResolutionFromM3u8 } from '../utils';

describe('2.8.11 Redis 每用户索引可靠性与 SkipConfig 索引', () => {
  beforeEach(() => {
    kvStore.clear();
    setStore.clear();
    failNextSAdd = false;
    jest.clearAllMocks();
  });

  test('P1-01: ensureUserIndex 在 sAdd 瞬时失败时不置位 initKey，仍回退 SCAN 返回完整历史记录', async () => {
    const storage = new RedisStorage();
    kvStore.set(
      'u:alice:pr:src+1',
      JSON.stringify({
        title: '电影A',
        source_name: 'S',
        cover: '',
        year: '2025',
        index: 1,
        total_episodes: 1,
        play_time: 10,
        total_time: 100,
        save_time: 1,
        search_title: '电影A',
      })
    );
    failNextSAdd = true;

    const records = await storage.getAllPlayRecords('alice');
    expect(Object.keys(records)).toEqual(['src+1']);
    expect(kvStore.has('u:alice:pridx:init')).toBe(false);

    // 下次调用重试回填成功后才置位 initKey
    const records2 = await storage.getAllPlayRecords('alice');
    expect(Object.keys(records2)).toEqual(['src+1']);
    expect(kvStore.get('u:alice:pridx:init')).toBe('1');
    expect(Array.from(setStore.get('u:alice:pridx') || [])).toEqual(['src+1']);
  });

  test('P2-01: deleteAllPlayRecords 使用快照成员 SREM，不抹除并发新写入的索引成员', async () => {
    const storage = new RedisStorage();
    await storage.setPlayRecord('bob', 's+old', {
      title: 'Old',
      source_name: 'S',
      cover: '',
      year: '2025',
      index: 1,
      total_episodes: 1,
      play_time: 5,
      total_time: 50,
      save_time: 1,
      search_title: 'Old',
    });
    await storage.getAllPlayRecords('bob'); // 初始化索引

    // 模拟在 del(keys) 期间并发写入一条新记录
    fakeRedisClient.del.mockImplementationOnce(async (k: string | string[]) => {
      const res = await defaultDel(k);
      await storage.setPlayRecord('bob', 's+new', {
        title: 'New',
        source_name: 'S',
        cover: '',
        year: '2025',
        index: 1,
        total_episodes: 1,
        play_time: 20,
        total_time: 100,
        save_time: 2,
        search_title: 'New',
      });
      return res;
    });

    await storage.deleteAllPlayRecords('bob');
    const remaining = await storage.getAllPlayRecords('bob');
    expect(Object.keys(remaining)).toEqual(['s+new']);
  });

  test('2.8.13: 清库期间并发重写同一条 key 时，原子 Lua 条件 SREM 保留索引不隐身', async () => {
    const storage = new RedisStorage();
    await storage.setPlayRecord('dave', 's+same', {
      title: 'V1',
      source_name: 'S',
      cover: '',
      year: '2025',
      index: 1,
      total_episodes: 10,
      play_time: 10,
      total_time: 100,
      save_time: 1,
      search_title: 'V1',
    });
    await storage.getAllPlayRecords('dave');

    // 模拟 DEL u:dave:pr:s+same 后、SREM 前，并发重写同一个 s+same
    fakeRedisClient.del.mockImplementationOnce(async (k: string | string[]) => {
      const res = await defaultDel(k);
      await storage.setPlayRecord('dave', 's+same', {
        title: 'V2',
        source_name: 'S',
        cover: '',
        year: '2025',
        index: 2,
        total_episodes: 10,
        play_time: 30,
        total_time: 100,
        save_time: 2,
        search_title: 'V2',
      });
      return res;
    });

    await storage.deleteAllPlayRecords('dave');
    const remaining = await storage.getAllPlayRecords('dave');
    expect(Object.keys(remaining)).toEqual(['s+same']);
    expect(remaining['s+same'].title).toBe('V2');
  });

  test('P2-02: SkipConfig 使用每用户 Set 索引支持读取、计数与自愈清理', async () => {
    const storage = new RedisStorage();
    await storage.setSkipConfig('carol', 's+1', {
      enable: true,
      intro_time: 90,
      outro_time: 120,
    });
    expect(await storage.countSkipConfigs('carol')).toBe(1);
    expect(kvStore.get('u:carol:skipidx:init')).toBe('1');

    // 人为制造脏索引成员，验证 getAllSkipConfigs 自愈清理
    setStore.get('u:carol:skipidx')?.add('s+stale');
    const all = await storage.getAllSkipConfigs('carol');
    expect(Object.keys(all)).toEqual(['s+1']);
    expect(setStore.get('u:carol:skipidx')?.has('s+stale')).toBe(false);
  });
});

describe('2.8.11 特殊源站详情回退与测速 AbortSignal', () => {
  beforeEach(() => {
    mockSafeFetch.mockReset();
  });

  test('P1-02: 特殊源 HTML 含 <h1> 但 0 集数时，不短路而是回退至标准 JSON API', async () => {
    mockSafeFetch
      .mockResolvedValueOnce({
        ok: true,
        text: async () => '<html><body><h1>404 Not Found</h1></body></html>',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          list: [
            {
              vod_name: '真实影片',
              vod_pic: 'https://img.example.com/a.jpg',
              vod_play_url: '第1集$https://cdn.example.com/1.m3u8',
              vod_year: '2025',
            },
          ],
        }),
      });

    const detail = await getDetailFromApi(
      {
        key: 'ffzy',
        name: '非凡',
        api: 'https://api.example.com/api.php/provide/vod',
        detail: 'https://site.example.com',
      },
      '12345'
    );

    expect(mockSafeFetch).toHaveBeenCalledTimes(2);
    expect(detail.title).toBe('真实影片');
    expect(detail.episodes).toEqual(['https://cdn.example.com/1.m3u8']);
  });

  test('P2-04: getVideoResolutionFromM3u8 收到已中止的 AbortSignal 立即拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      getVideoResolutionFromM3u8('https://cdn.example.com/live.m3u8', controller.signal)
    ).rejects.toThrow('Aborted');
  });
});

/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { RedisStorage } from '../redis.db';

function createSimulatedRedisClient(initialList: string[]) {
  const list = [...initialList];

  return {
    list,
    async lRange(_key: string, _start: number, _stop: number) {
      // 模拟网络往返异步切片，制造并发读-改-写窗口
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));
      return [...list];
    },
    async lPush(_key: string, val: string) {
      list.unshift(val);
      return list.length;
    },
    async lRem(_key: string, _count: number, val: string) {
      const idx = list.indexOf(val);
      if (idx === -1) return 0;
      list.splice(idx, 1);
      return 1;
    },
    async eval(
      script: string,
      opts: { keys: string[]; arguments: string[] }
    ) {
      // 区分限流脚本、非闲聊分类原子硬上限脚本与 CAS 写回脚本
      if (script.includes('ZREMRANGEBYSCORE')) {
        return 1;
      }
      if (script.includes('cjson.decode')) {
        const targetTag = opts.arguments[0];
        const limit = Number(opts.arguments[1]);
        const newVal = opts.arguments[2];
        const count = list.filter((raw) => {
          try {
            return JSON.parse(raw).tag === targetTag;
          } catch {
            return false;
          }
        }).length;
        if (count >= limit) return 0;
        list.unshift(newVal);
        return 1;
      }
      const expectedIdx = Number(opts.arguments[0]);
      const expectedOld = opts.arguments[1];
      const newVal = opts.arguments[2];

      if (list[expectedIdx] === expectedOld) {
        list[expectedIdx] = newVal;
        return 1;
      }
      const realIdx = list.indexOf(expectedOld);
      if (realIdx !== -1) {
        list[realIdx] = newVal;
        return 1;
      }
      return 0;
    },
    async publish() {
      return 1;
    },
  };
}

function createStorageWithMock(initialMemos: any[]) {
  const storage = Object.create(RedisStorage.prototype) as RedisStorage;
  const mockClient = createSimulatedRedisClient(
    initialMemos.map((m) => JSON.stringify(m))
  );
  (storage as any).client = mockClient;
  return { storage, mockClient };
}

describe('Memo Redis Lua CAS 并发写回与防串改验证', () => {
  test('15 名用户同时点赞同一条留言：零丢赞、全部合并保留', async () => {
    const targetId = 10001;
    const { storage, mockClient } = createStorageWithMock([
      {
        id: 10002,
        username: 'alice',
        content: '邻居留言 A',
        created_at: 1760000002000,
        reactions: {},
      },
      {
        id: targetId,
        username: 'bob',
        content: '热门目标留言',
        created_at: 1760000001000,
        reactions: {},
      },
    ]);

    const users = Array.from({ length: 15 }, (_, i) => `user_${i + 1}`);
    const results = await Promise.all(
      users.map((u) =>
        storage.updateMemo(u, targetId, { toggleReaction: 'like' }, false)
      )
    );

    expect(results.every((r) => r !== null)).toBe(true);
    const stored = mockClient.list.map((s) => JSON.parse(s));
    const target = stored.find((m) => m.id === targetId);
    expect(target).toBeDefined();
    expect(target.reactions.like).toHaveLength(15);
    expect(new Set(target.reactions.like).size).toBe(15);
  });

  test('更新与头插(lPush)/删除(lRem)并发导致下标漂移时：零串改、零重复', async () => {
    const baseMemos = Array.from({ length: 8 }, (_, i) => ({
      id: 20000 + i,
      username: 'owner',
      content: `原始正文-${20000 + i}`,
      created_at: 1760000000000 + i,
      reactions: {},
    }));
    const { storage, mockClient } = createStorageWithMock(baseMemos);

    // 在 updateMemo 期间并发插入 4 条新帖（整体后移下标）并删除 2 条旧帖（整体前移下标）
    await Promise.all([
      ...Array.from({ length: 6 }, (_, i) =>
        storage.updateMemo(`liker_${i}`, 20005, { toggleReaction: 'fire' }, false)
      ),
      ...Array.from({ length: 4 }, (_, i) =>
        mockClient.lPush(
          'global:memos',
          JSON.stringify({
            id: 30000 + i,
            username: 'poster',
            content: `新帖-${30000 + i}`,
            created_at: 1760000010000 + i,
            reactions: {},
          })
        )
      ),
      storage.deleteMemo('owner', 20001, true),
      storage.deleteMemo('owner', 20002, true),
    ]);

    const stored = mockClient.list.map((s) => JSON.parse(s));
    const ids = stored.map((m) => m.id);
    // 无重复 ID（杜绝 X 覆盖 Y 产生两条 X）
    expect(new Set(ids).size).toBe(ids.length);
    // 被删的 2 条已消失
    expect(ids).not.toContain(20001);
    expect(ids).not.toContain(20002);
    // 剩余原有留言内容全部与各自 ID 严格对应（零串改）
    for (const m of stored) {
      if (m.id < 30000) {
        expect(m.content).toBe(`原始正文-${m.id}`);
      }
    }
    // 目标留言 20005 的 6 个 fire 点赞全部保留
    const target = stored.find((m) => m.id === 20005);
    expect(target.reactions.fire).toHaveLength(6);
  });

  test('站长可编辑正文与分类标签（含 favorite），非站长被拒且编辑保留原点赞与创建时间', async () => {
    const targetId = 40001;
    const { storage, mockClient } = createStorageWithMock([
      {
        id: targetId,
        username: 'alice',
        content: '原始内容',
        created_at: 1760000000000,
        tag: 'chat',
        pinned: true,
        reactions: { like: ['alice', 'bob'] },
      },
    ]);

    // 管理员（非站长）尝试编辑正文或标签必须被拒
    await expect(
      storage.updateMemo('adm', targetId, { content: '越权篡改' }, true, false)
    ).rejects.toThrow('仅站长可编辑');
    await expect(
      storage.updateMemo('adm', targetId, { tag: 'favorite' }, true, false)
    ).rejects.toThrow('仅站长可编辑');

    // 站长编辑正文与分类标签（改为 favorite）
    const edited = await storage.updateMemo(
      'owner',
      targetId,
      { content: '**已修改内容**', tag: 'favorite' },
      true,
      true
    );
    expect(edited).not.toBeNull();
    expect(edited?.content).toBe('**已修改内容**');
    expect(edited?.tag).toBe('favorite');
    expect(edited?.created_at).toBe(1760000000000);
    expect(typeof edited?.updated_at).toBe('number');
    expect(edited?.pinned).toBe(true);
    expect(edited?.reaction_counts).toEqual({ like: 2 });

    const stored = JSON.parse(mockClient.list[0]);
    expect(stored.reactions.like).toEqual(['alice', 'bob']);
  });

  test('trimMemos 仅淘汰闲聊(chat)分类最旧非置顶记录，绝不清理其他 4 个分类', async () => {
    // 构造 52 条 chat（其中最旧 1 条置顶） + 5 条 favorite + 3 条 recommend
    const items: any[] = [];
    for (let i = 0; i < 52; i++) {
      items.push({
        id: 50000 + i,
        username: 'u',
        content: `chat-${i}`,
        created_at: 1760000000000 - i,
        tag: 'chat',
        pinned: i === 51, // 最旧一条 chat 置顶
      });
    }
    for (let i = 0; i < 5; i++) {
      items.push({
        id: 60000 + i,
        username: 'u',
        content: `fav-${i}`,
        created_at: 1760000000000 - 100 - i,
        tag: 'favorite',
      });
    }
    for (let i = 0; i < 3; i++) {
      items.push({
        id: 70000 + i,
        username: 'u',
        content: `rec-${i}`,
        created_at: 1760000000000 - 200 - i,
        tag: 'recommend',
      });
    }

    const { storage, mockClient } = createStorageWithMock(items);
    const trimmed = await storage.trimMemos(50);
    expect(trimmed).toBe(2);

    const remaining = mockClient.list.map((raw) => JSON.parse(raw));
    const remChat = remaining.filter((m) => m.tag === 'chat');
    const remFav = remaining.filter((m) => m.tag === 'favorite');
    const remRec = remaining.filter((m) => m.tag === 'recommend');
    expect(remChat).toHaveLength(50);
    expect(remChat.some((m) => m.id === 50051 && m.pinned)).toBe(true);
    // 非闲聊分类一条不删
    expect(remFav).toHaveLength(5);
    expect(remRec).toHaveLength(3);
  });

  test('非闲聊分类满额时限制普通/管理员新发，站长豁免且 0=不限制', async () => {
    const { storage, mockClient } = createStorageWithMock([
      { id: 80001, username: 'a', content: 'old fav 1', created_at: 1, tag: 'favorite' },
      { id: 80002, username: 'a', content: 'old fav 2', created_at: 2, tag: 'favorite' },
    ]);

    // 普通用户达到上限 2 时被拦截，旧数据完好保留
    await expect(
      storage.addMemo('bob', 'new fav', {
        role: 'user',
        tag: 'favorite',
        tagLimit: 2,
        bypassTagLimit: false,
        tagLabel: '收藏',
      })
    ).rejects.toThrow('「收藏」分类已达上限（2 条）');
    expect(mockClient.list).toHaveLength(2);

    // 站长豁免可继续发
    const ownerPost = await storage.addMemo('owner', 'owner fav', {
      role: 'owner',
      tag: 'favorite',
      tagLimit: 2,
      bypassTagLimit: true,
      tagLabel: '收藏',
    });
    expect(ownerPost.tag).toBe('favorite');
    expect(mockClient.list).toHaveLength(3);

    // tagLimit=0 表示不限制
    const unlimitedPost = await storage.addMemo('bob', 'unlimited fav', {
      role: 'user',
      tag: 'favorite',
      tagLimit: 0,
      bypassTagLimit: false,
      tagLabel: '收藏',
    });
    expect(unlimitedPost.tag).toBe('favorite');
    expect(mockClient.list).toHaveLength(4);
  });
});

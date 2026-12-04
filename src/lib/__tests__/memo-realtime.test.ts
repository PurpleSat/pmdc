/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { TextDecoder, TextEncoder } from 'util';

import {
  acquireMemoStreamSlot,
  dispatchMemoEvent,
  formatMemoForViewer,
  resetMemoEventHubForTests,
  subscribeMemoEvents,
} from '../memo-events';

(globalThis as any).TextEncoder ??= TextEncoder;
(globalThis as any).TextDecoder ??= TextDecoder;

describe('Memo 实时推送事件中心（SSE + Redis Pub/Sub）与脱敏格式化', () => {
  beforeEach(() => {
    resetMemoEventHubForTests();
  });

  test('单用户连接上限与全站总上限严格拦截，释放幂等', () => {
    const r1 = acquireMemoStreamSlot('alice', { maxPerUser: 2, maxTotal: 3 });
    const r2 = acquireMemoStreamSlot('alice', { maxPerUser: 2, maxTotal: 3 });
    const r3 = acquireMemoStreamSlot('alice', { maxPerUser: 2, maxTotal: 3 });
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(r3).toBeNull();

    const b1 = acquireMemoStreamSlot('bob', { maxPerUser: 2, maxTotal: 3 });
    const c1 = acquireMemoStreamSlot('carol', { maxPerUser: 2, maxTotal: 3 });
    expect(b1).not.toBeNull();
    expect(c1).toBeNull();

    if (r1) {
      r1();
      r1();
    }
    const r4 = acquireMemoStreamSlot('alice', { maxPerUser: 2, maxTotal: 3 });
    expect(r4).not.toBeNull();
    if (r2) r2();
    if (b1) b1();
    if (r4) r4();
  });

  test('dispatchMemoEvent 扇出到所有在线监听器，支持 added / updated / deleted', () => {
    const receivedA: any[] = [];
    const receivedB: any[] = [];
    const unsubA = subscribeMemoEvents((ev) => receivedA.push(ev));
    const unsubB = subscribeMemoEvents((ev) => receivedB.push(ev));

    const sampleMemo = {
      id: 1001,
      username: 'alice',
      content: 'hello realtime',
      created_at: 1760000000000,
    };
    dispatchMemoEvent({ type: 'added', memo: sampleMemo });
    dispatchMemoEvent({ type: 'updated', memo: { ...sampleMemo, pinned: true } });

    expect(receivedA).toHaveLength(2);
    expect(receivedB).toHaveLength(2);
    expect(receivedA[1].memo.pinned).toBe(true);

    unsubA();
    dispatchMemoEvent({ type: 'deleted', id: 1001 });
    expect(receivedA).toHaveLength(2);
    expect(receivedB).toHaveLength(3);
    unsubB();
  });

  test('formatMemoForViewer 剥离原始 reactions 用户名列表并按查看者独立计算 is_owner 与 my_reactions', () => {
    const raw = {
      id: 2002,
      username: 'alice',
      role: 'user' as const,
      content: '求一部科幻片',
      created_at: 1760000000000,
      tag: 'request' as const,
      pinned: true,
      status: 'fulfilled' as const,
      reactions: { like: ['alice', 'bob'], fire: ['bob'] },
    };

    const forBob = formatMemoForViewer(raw, 'bob', false);
    expect(forBob.is_owner).toBe(false);
    expect(forBob.reaction_counts).toEqual({ like: 2, fire: 1 });
    expect(forBob.my_reactions).toEqual(['like', 'fire']);
    expect((forBob as any).reactions).toBeUndefined();

    const forAdmin = formatMemoForViewer(raw, 'boss', true);
    expect(forAdmin.is_owner).toBe(true);
    expect(forAdmin.my_reactions).toEqual([]);
  });
});

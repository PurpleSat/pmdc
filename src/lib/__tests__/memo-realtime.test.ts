/** @jest-environment node */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { TextDecoder, TextEncoder } from 'util';

import {
  buildPaginationItems,
  MEMO_DEFAULT_MAX_TOTAL,
  MEMO_MAX_CONTENT_LENGTH,
  MEMO_PAGE_SIZE,
  resolveMemoConfig,
  resolveMemoRateLimitForRole,
} from '../memo-config';
import {
  acquireMemoStreamSlot,
  dispatchMemoEvent,
  formatMemoForViewer,
  resetMemoEventHubForTests,
  subscribeMemoEvents,
} from '../memo-events';
import { parseMemoFormat, serializeEditorDomToMemo, stripMemoFormatting } from '../memo-format';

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

  test('parseMemoFormat 支持加粗/倾斜/下划线/删除线/字号/颜色，且拒绝非法参数与 HTML 注入', () => {
    const sample =
      '**加粗** *倾斜* __下划线__ ~~删除线~~ [size=lg]大字[/size] [color=red]红字[/color] [color=evil]非法色[/color] [size=99px]非法[/size] <script>alert(1)</script>';
    const nodes = parseMemoFormat(sample);
    expect(nodes.some((n) => n.type === 'bold')).toBe(true);
    expect(nodes.some((n) => n.type === 'italic')).toBe(true);
    expect(nodes.some((n) => n.type === 'underline')).toBe(true);
    expect(nodes.some((n) => n.type === 'strike')).toBe(true);
    expect(nodes.some((n) => n.type === 'size' && n.size === 'lg')).toBe(true);
    expect(nodes.some((n) => n.type === 'color' && n.color === 'red')).toBe(true);
    // 非法颜色、非法字号与 script 标签均原样保留为纯文本节点
    expect(
      nodes.some(
        (n) =>
          n.type === 'text' &&
          n.text.includes('[color=evil]非法色[/color]') &&
          n.text.includes('[size=99px]非法[/size]') &&
          n.text.includes('<script>alert(1)</script>')
      )
    ).toBe(true);
    expect(
      stripMemoFormatting('**三体** [color=purple][size=xl]好看[/size][/color]')
    ).toBe('三体 好看');
  });

  test('serializeEditorDomToMemo 将所见即所得 DOM 无损序列化回安全轻标记并忽略未知属性', () => {
    const fakeRoot = {
      nodeType: 1,
      nodeName: 'DIV',
      childNodes: [
        {
          nodeType: 1,
          nodeName: 'STRONG',
          childNodes: [{ nodeType: 3, nodeName: '#text', nodeValue: '粗体' }],
        },
        { nodeType: 3, nodeName: '#text', nodeValue: ' ' },
        {
          nodeType: 1,
          nodeName: 'SPAN',
          getAttribute: (k: string) =>
            k === 'data-memo-color' ? 'red' : k === 'data-memo-size' ? 'lg' : null,
          childNodes: [
            { nodeType: 3, nodeName: '#text', nodeValue: '\u200B大红字' },
          ],
        },
        {
          nodeType: 1,
          nodeName: 'DIV',
          childNodes: [
            {
              nodeType: 1,
              nodeName: 'U',
              childNodes: [{ nodeType: 3, nodeName: '#text', nodeValue: '第二行下划线' }],
            },
          ],
        },
      ],
    };
    const serialized = serializeEditorDomToMemo(fakeRoot);
    expect(serialized).toBe('**粗体** [color=red][size=lg]大红字[/size][/color]\n__第二行下划线__');
    expect(stripMemoFormatting(serialized)).toBe('粗体 大红字\n第二行下划线');
  });

  test('memo-config 默认值、边界钳制、角色频控豁免及 40 条/页分页逻辑', () => {
    expect(MEMO_MAX_CONTENT_LENGTH).toBe(35000);
    expect(MEMO_DEFAULT_MAX_TOTAL).toBe(500);
    expect(MEMO_PAGE_SIZE).toBe(20);

    const def = resolveMemoConfig(null);
    expect(def).toEqual({
      MaxMemos: 500,
      PageSize: 20,
      UserRateLimitWindowMinutes: 10,
      UserRateLimitCount: 2,
      AdminRateLimitWindowMinutes: 10,
      AdminRateLimitCount: 2,
      ReadOnlyForUsers: false,
      TagLabels: {
        chat: '闲聊',
        recommend: '长文',
        request: '精选',
        bug: '公告',
        favorite: '收藏',
      },
      NonChatTagLimits: {
        recommend: 200,
        request: 200,
        bug: 200,
        favorite: 200,
      },
    });

    const clamped = resolveMemoConfig({
      MemoConfig: {
        MaxMemos: 99999,
        PageSize: 5,
        UserRateLimitWindowMinutes: -5,
        UserRateLimitCount: 0,
        AdminRateLimitWindowMinutes: 5,
        AdminRateLimitCount: 10,
        ReadOnlyForUsers: true,
        TagLabels: {
          chat: '  日常闲聊超长截断测试  ',
          favorite: '精选收藏',
          bug: '   ',
        },
      },
    } as any);
    expect(clamped.TagLabels).toEqual({
      chat: '日常闲聊超长截断',
      recommend: '长文',
      request: '精选',
      bug: '公告',
      favorite: '精选收藏',
    });
    expect(clamped.MaxMemos).toBe(5000);
    expect(clamped.PageSize).toBe(10);
    expect(clamped.UserRateLimitWindowMinutes).toBe(0);
    expect(clamped.ReadOnlyForUsers).toBe(true);

    // 站长始终豁免
    expect(resolveMemoRateLimitForRole(def, 'owner').exempt).toBe(true);
    // 管理员按配置生效，0 表示豁免
    expect(resolveMemoRateLimitForRole(def, 'admin')).toEqual({
      exempt: false,
      count: 2,
      windowMinutes: 10,
    });
    expect(resolveMemoRateLimitForRole(clamped, 'user').exempt).toBe(true);
    expect(resolveMemoRateLimitForRole(clamped, 'admin')).toEqual({
      exempt: false,
      count: 10,
      windowMinutes: 5,
    });

    // 分页：<=9 全部显示，>9 首页显示 1..9 + ...，超过第 9 页后平滑滑动
    expect(buildPaginationItems(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildPaginationItems(1, 13)).toEqual([
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      9,
      'ellipsis',
    ]);
    expect(buildPaginationItems(10, 13)).toEqual([
      'ellipsis',
      4,
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      'ellipsis',
    ]);
    expect(buildPaginationItems(13, 13)).toEqual([
      'ellipsis',
      5,
      6,
      7,
      8,
      9,
      10,
      11,
      12,
      13,
    ]);
  });
});

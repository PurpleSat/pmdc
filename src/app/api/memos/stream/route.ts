/* eslint-disable no-console */
import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthUser } from '@/lib/auth-server';
import {
  acquireMemoStreamSlot,
  formatMemoForViewer,
  MemoBroadcastEvent,
  subscribeMemoEvents,
} from '@/lib/memo-events';
import { rejectIfLocalStorageMode } from '@/lib/storage-mode';

export const dynamic = 'force-dynamic';

const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_CONNECTION_LIFETIME_MS = 10 * 60 * 1000; // 10 分钟后主动断开，促使 EventSource 重连并复验封禁/吊销态

export async function GET(request: NextRequest) {
  const localModeReject = rejectIfLocalStorageMode();
  if (localModeReject) return localModeReject;

  const authUser = await getVerifiedAuthUser(request);
  if (!authUser || !authUser.username) {
    return NextResponse.json({ error: '未授权' }, { status: 401 });
  }

  const releaseSlot = acquireMemoStreamSlot(authUser.username);
  if (!releaseSlot) {
    return NextResponse.json(
      { error: '实时连接数已达上限，请关闭多余标签页后重试' },
      { status: 429 }
    );
  }

  const username = authUser.username;
  const isAdmin = authUser.role === 'admin' || authUser.role === 'owner';
  const encoder = new TextEncoder();

  let cleanupRef: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let lifetimeTimer: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe: (() => void) | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (lifetimeTimer) {
          clearTimeout(lifetimeTimer);
          lifetimeTimer = null;
        }
        unsubscribe?.();
        unsubscribe = null;
        request.signal?.removeEventListener('abort', cleanup);
        releaseSlot();
        try {
          controller.close();
        } catch {
          // 连接已由客户端关闭
        }
      };
      cleanupRef = cleanup;

      const sendRaw = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const onEvent = (event: MemoBroadcastEvent) => {
        if (event.type === 'added' || event.type === 'updated') {
          const personalized = {
            type: event.type,
            memo: formatMemoForViewer(event.memo, username, isAdmin),
          };
          sendRaw(`data: ${JSON.stringify(personalized)}\n\n`);
          return;
        }
        if (event.type === 'deleted') {
          sendRaw(`data: ${JSON.stringify(event)}\n\n`);
        }
      };

      unsubscribe = subscribeMemoEvents(onEvent);

      if (request.signal?.aborted) {
        cleanup();
        return;
      }
      request.signal?.addEventListener('abort', cleanup, { once: true });

      sendRaw(': connected\n\n');

      heartbeatTimer = setInterval(() => {
        sendRaw(': ping\n\n');
      }, HEARTBEAT_INTERVAL_MS);

      lifetimeTimer = setTimeout(() => {
        cleanup();
      }, MAX_CONNECTION_LIFETIME_MS);
    },
    cancel() {
      cleanupRef?.();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

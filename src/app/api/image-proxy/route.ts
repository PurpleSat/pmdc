import { NextRequest, NextResponse } from 'next/server';

import { getVerifiedAuthUser } from '@/lib/auth-server';

const ALLOWED_IMAGE_HOSTS = new Set<string>([
  'image.tmdb.org',
]);
const IMAGE_PROXY_TIMEOUT_MS = 10000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB 上限

// OrionTV 兼容接口
export async function GET(request: NextRequest) {
  // 2.8.10：数据库模式下补齐服务端封禁与会话吊销校验
  const storageType = process.env.NEXT_PUBLIC_STORAGE_TYPE || 'localstorage';
  if (storageType !== 'localstorage') {
    const authUser = await getVerifiedAuthUser(request);
    if (!authUser) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  const { searchParams } = new URL(request.url);
  const imageUrl = searchParams.get('url');

  if (!imageUrl) {
    return NextResponse.json({ error: 'Missing image URL' }, { status: 400 });
  }

  // 解析前对原始字符串做路径穿越检查（含 %2e / %2E / 反斜杠写法）
  if (/(^|[/\\])(\.|%2e){2}([/\\?#]|$)/i.test(imageUrl)) {
    return NextResponse.json({ error: 'Invalid image path' }, { status: 400 });
  }

  let parsedImageUrl: URL;
  try {
    parsedImageUrl = new URL(imageUrl);
  } catch {
    return NextResponse.json({ error: 'Invalid image URL' }, { status: 400 });
  }

  if (parsedImageUrl.protocol !== 'https:') {
    return NextResponse.json(
      { error: 'Only HTTPS image URLs are allowed' },
      { status: 400 }
    );
  }

  if (parsedImageUrl.username || parsedImageUrl.password) {
    return NextResponse.json(
      { error: 'Credentials in image URL are not allowed' },
      { status: 400 }
    );
  }

  if (!ALLOWED_IMAGE_HOSTS.has(parsedImageUrl.hostname)) {
    return NextResponse.json(
      { error: 'Image host is not allowed' },
      { status: 400 }
    );
  }

  const normalizedPath = parsedImageUrl.pathname.startsWith('/')
    ? parsedImageUrl.pathname
    : `/${parsedImageUrl.pathname}`;

  if (normalizedPath.includes('..')) {
    return NextResponse.json(
      { error: 'Invalid image path' },
      { status: 400 }
    );
  }

  const sanitizedUrl = new URL(`https://${parsedImageUrl.hostname}`);
  sanitizedUrl.pathname = normalizedPath;
  sanitizedUrl.search = parsedImageUrl.search;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_PROXY_TIMEOUT_MS);

  try {
    const imageResponse = await fetch(sanitizedUrl.toString(), {
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        Referer: 'https://www.themoviedb.org/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      },
    });

    if (!imageResponse.ok) {
      await imageResponse.body?.cancel().catch(() => undefined);
      const status =
        imageResponse.status >= 300 && imageResponse.status < 400
          ? 502
          : imageResponse.status;
      return NextResponse.json(
        { error: imageResponse.statusText || 'Upstream error' },
        { status }
      );
    }

    const declaredLength = Number(imageResponse.headers.get('content-length') || '0');
    if (declaredLength > MAX_IMAGE_BYTES) {
      await imageResponse.body?.cancel().catch(() => undefined);
      return NextResponse.json(
        { error: 'Image too large' },
        { status: 413 }
      );
    }

    // 严格校验上游响应的 Content-Type 必须为光栅图片类型，拒绝 text/html 与 SVG
    const rawContentType = (imageResponse.headers.get('content-type') || '').toLowerCase();
    const mimeType = rawContentType.split(';')[0].trim();
    if (!mimeType.startsWith('image/') || mimeType === 'image/svg+xml') {
      await imageResponse.body?.cancel().catch(() => undefined);
      return NextResponse.json(
        { error: 'Unsupported image content type' },
        { status: 415 }
      );
    }

    if (!imageResponse.body) {
      return NextResponse.json(
        { error: 'Image response has no body' },
        { status: 500 }
      );
    }

    // 流式读取并强制限制最大字节数，防止恶意超大流耗尽带宽与内存
    const reader = imageResponse.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return NextResponse.json(
          { error: 'Image too large' },
          { status: 413 }
        );
      }
      chunks.push(value);
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    const headers = new Headers();
    headers.set('Content-Type', mimeType);
    headers.set('Content-Length', String(total));
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    headers.set('Cache-Control', 'private, max-age=15720000');

    return new Response(merged, {
      status: 200,
      headers,
    });
  } catch {
    return NextResponse.json(
      { error: 'Error fetching image' },
      { status: 502 }
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

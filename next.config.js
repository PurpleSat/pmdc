/** @type {import('next').NextConfig} */
/* eslint-disable @typescript-eslint/no-var-requires */

// =========================================================================
// 【安全策略定制】：针对影视聚合网站的专属 CSP（放行 Cloudflare Turnstile 与解析页白名单）
// 如需在 /parser 中新增第三方解析域名，可通过环境变量 EXTRA_FRAME_SRC（空格分隔）追加
// =========================================================================
const extraFrameSrc = (process.env.EXTRA_FRAME_SRC || '')
  .split(/\s+/)
  .filter((s) => /^https:\/\/[^\s;'"]+$/i.test(s))
  .join(' ');

const frameSrcDirectives = [
  "'self'",
  'https://challenges.cloudflare.com',
  'https://bfq.txnp.cn',
  ...(extraFrameSrc ? [extraFrameSrc] : []),
].join(' ');

const ContentSecurityPolicy = `
  default-src 'self';
  script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com;
  style-src 'self' 'unsafe-inline';
  img-src * blob: data:;
  media-src * blob: data:;
  connect-src *;
  font-src 'self' data: https:;
  worker-src 'self' blob:;
  frame-src ${frameSrcDirectives};
  object-src 'none';
  base-uri 'self';
`.replace(/\n/g, '').replace(/\s{2,}/g, ' ').trim();

// 2.8.10：默认仅对当前域名启用 1 年 HSTS；仅当 HSTS_PRELOAD=true 时附加 includeSubDomains; preload，
// 防止部署在根域名时误伤同一主域下的 HTTP 子域。
const hstsValue =
  (process.env.HSTS_PRELOAD || '').trim().toLowerCase() === 'true'
    ? 'max-age=31536000; includeSubDomains; preload'
    : 'max-age=31536000';

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
  { key: 'Strict-Transport-Security', value: hstsValue },
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
  { key: 'Content-Security-Policy', value: ContentSecurityPolicy },
];

const nextConfig = {
  output: 'standalone',
  eslint: {
    dirs: ['src'],
  },

  reactStrictMode: false,

  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
      {
        protocol: 'http',
        hostname: '**',
      },
    ],
  },

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },

  webpack(config) {
    const fileLoaderRule = config.module.rules.find((rule) =>
      rule.test?.test?.('.svg')
    );

    config.module.rules.push(
      {
        ...fileLoaderRule,
        test: /\.svg$/i,
        resourceQuery: /url/,
      },
      {
        test: /\.svg$/i,
        issuer: { not: /\.(css|scss|sass)$/ },
        resourceQuery: { not: /url/ },
        loader: '@svgr/webpack',
        options: {
          dimensions: false,
          titleProp: true,
        },
      }
    );

    fileLoaderRule.exclude = /\.svg$/i;

    config.resolve.fallback = {
      ...config.resolve.fallback,
      net: false,
      tls: false,
      crypto: false,
    };

    return config;
  },
};

// 🛡️ 安全与性能修复 (S-02 / 2.8.11)：/api/ 路由与跨域视频流/分片永不经由 Service Worker 缓存
const runtimeCaching = [
  {
    urlPattern: ({ url }) =>
      self.origin === url.origin && url.pathname.startsWith('/api/'),
    handler: 'NetworkOnly',
  },
  {
    urlPattern: ({ url }) =>
      /\.(m3u8|ts|m4s|mp4|mkv|flv|webm|key)(\?.*)?$/i.test(url.pathname),
    handler: 'NetworkOnly',
  },
  ...require('next-pwa/cache'),
];

const withPWA = require('next-pwa')({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  register: true,
  skipWaiting: true,
  runtimeCaching,
});

module.exports = withPWA(nextConfig);

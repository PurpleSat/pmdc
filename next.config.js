/** @type {import('next').NextConfig} */
/* eslint-disable @typescript-eslint/no-var-requires */

// 2.8.10：默认仅对当前域名启用 1 年 HSTS；仅当 HSTS_PRELOAD=true 时附加 includeSubDomains; preload，
// 防止部署在根域名时误伤同一主域下的 HTTP 子域。
// 注：Content-Security-Policy 已移至 src/middleware.ts 按请求生成加密 nonce，彻底移除 script-src 'unsafe-inline'。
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
];

const nextConfig = {
  output: 'standalone',
  serverExternalPackages: ['undici'],
  eslint: {
    dirs: ['src'],
  },

  reactStrictMode: true,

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

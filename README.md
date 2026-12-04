# PurpleMoon

<div align="center">
  <img src="public/logo.png" alt="PurpleMoon Logo" width="120">
</div>

> 🎬 PurpleMoon 是一个跨平台的影视聚合播放器。它基于 **Next.js 15** + **Tailwind&nbsp;CSS** + **TypeScript** 构建，支持多资源搜索、在线播放、收藏同步、播放记录、本地/Redis 存储，让你可以随时随地畅享海量影视内容。**多源聚合搜索**：内置数十个资源站点，一次搜索立刻返回全源结果；**丰富详情页**：支持剧集列表、演员、年份、简介等完整信息展示；**流畅在线播放**：集成 HLS.js & ArtPlayer；**收藏 + 继续观看**：支持 Redis 存储，多端同步进度，自动跳过片头片尾；**PWA**：离线缓存、安装到桌面/主屏，移动端原生体验；**响应式布局**：桌面底部导航 + 移动底部导航，自适应各种屏幕尺寸。

<div align="center">

![Next.js](https://img.shields.io/badge/Next.js-15.5.28-000?logo=nextdotjs)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-3.4.19-38bdf8?logo=tailwindcss)
![TypeScript](https://img.shields.io/badge/TypeScript-5.1.6-3178c6?logo=typescript)
![License](https://img.shields.io/badge/License-MIT-green)
![Docker Ready](https://img.shields.io/badge/Docker-ready-blue?logo=docker)
![HLS](https://img.shields.io/badge/HLS-1.7.3-8A2BE2)
![Artplayer](https://img.shields.io/badge/Artplayer-5.4.0-RED)
![Version](https://img.shields.io/badge/Version-v14-red)
![Github](https://img.shields.io/badge/github-PurpleSat-8A2BE2?logo=github)

</div>

---

## 目录

- [🔍技术栈](#技术栈)
- [🚀部署&环境变量](#部署&环境变量)
  - [🌐Docker 与 Docker Compose](#docker-部署)
- [👿配置说明](#配置说明)
- [🔒管理员配置](#管理员配置)
- [▶️AndroidTV 使用](#androidtv-使用)
- [💬更新记录](#更新记录)
- [🎬Roadmap](#roadmap)
- [🔔License](#license)
- [❤️致谢](#致谢)

---

## 技术栈

| 分类      | 主要依赖                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------- |
| 前端框架  | [Next.js 15](https://nextjs.org/) · App Router                                                        |
| UI & 样式 | [Tailwind&nbsp;CSS 3](https://tailwindcss.com/)                                                       |
| 语言      | TypeScript 5                                                                                          |
| 播放器    | [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) · [HLS.js](https://github.com/video-dev/hls.js/) |
| 代码质量  | ESLint · Prettier · Jest                                                                              |
| 部署      | Docker（唯一支持的部署方式）                                                                          |

## 部署&环境变量

本项目**仅支持 Docker 部署**


### 必填环境变量

| 变量 | 说明 | 可选值 | 默认值 |
| ---- | ---- | ------ | ------ |
| `AUTH_SECRET` | **必填**。用于签名登录 Cookie；缺失或少于 16 字符时，生产环境服务拒绝启动。轮换它会让所有已登录会话失效 | 建议 32 位以上随机字符串（`openssl rand -hex 32`） | 空 |
| `PASSWORD` | 默认部署时为唯一访问密码，数据库模式时为站长密码。**不设置则整站免登录** | 任意字符串 | 空 |
| `USERNAME` | 数据库模式（redis / d1 / upstash）下的站长账号 | 任意字符串 | 空 |
| `CRON_SECRET` | `/api/cron` 的 Bearer 密钥。**未设置时 cron 接口一律返回 401**（不会刷新收藏/播放记录的集数）。Docker 内置定时器和 Vercel Cron 都会自动带上它 | 任意 32 位以上字符串 | 空 |

### 存储

| 变量 | 说明 | 可选值 | 默认值 |
| ---- | ---- | ------ | ------ |
| `NEXT_PUBLIC_STORAGE_TYPE` | 播放记录/收藏的存储方式 | localstorage、redis、d1、upstash | localstorage |
| `REDIS_URL` | redis 连接 url，`NEXT_PUBLIC_STORAGE_TYPE` 为 redis 时必填 | 连接 url | 空 |
| `UPSTASH_URL` | upstash redis 连接 url | 连接 url | 空 |
| `UPSTASH_TOKEN` | upstash redis 连接 token | 连接 token | 空 |

### 注册与邀请

| 变量 | 说明 | 可选值 | 默认值 |
| ---- | ---- | ------ | ------ |
| `NEXT_PUBLIC_ENABLE_REGISTER` | 是否开放注册，仅在非 localstorage 部署时生效 | true / false | false |
| `TURNSTILE_DISABLED` | Cloudflare Turnstile 应急开关。后台把 Secret Key 填错会让包括站长在内的所有人无法登录，此时设为 true 并重启即可强制关闭人机验证（优先级高于后台设置），修正密钥后再去掉该变量 | true / false | 空 |

> 邀请码及其开关完全由**管理后台**管理（后台 → 邀请码），不再读取 `VALID_INVITE_CODE` / `REQUIRE_INVITE_CODE` 环境变量。后台尚未保存过邀请码设置时，开放注册默认强制邀请码；此时若后台没有任何邀请码，注册会提示联系站长。

### 站点与功能

| 变量 | 说明 | 可选值 | 默认值 |
| ---- | ---- | ------ | ------ |
| `SITE_NAME` | 站点名称 | 任意字符串 | purplemoon |
| `ANNOUNCEMENT` | 站点公告 | 任意字符串 | 本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。 |
| `NEXT_PUBLIC_SEARCH_MAX_PAGE` | 搜索接口可拉取的最大页数（与后台配置及下游拉取上限统一为 1-5） | 1-5 | 1 |
| `NEXT_PUBLIC_IMAGE_PROXY` | 默认的浏览器端图片代理 | `https://timis.dpdns.org/?url=` | 空 |
| `NEXT_PUBLIC_AD_FINGERPRINTS` | 额外的广告“分片时长指纹”（构建时注入；也可在播放页控制台用 `__adLearn(开始秒, 结束秒)` 自助记录） | 多支用 `;` 分隔，同一支的分片时长（秒）用逗号分隔，如 `5.567,2.933,5.7,3.333,1.533` | 空 |
| `TMDB_API_TOKEN` | 上映日程 TMDB 令牌 | API 读访问令牌 | 空 |
| `TMDB_API_KEY` | TMDB v3 API Key（与 `TMDB_API_TOKEN` 二选一，用于“最近上映”） | API Key | 空 |
| `TMDB_BASE_URL` | TMDB API 地址（自建反代时修改） | URL | https://api.themoviedb.org/3 |

### 安全与客户端 IP

这几项的原理、取舍和示例见「[部署与 IP 识别](#部署与-ip-识别)」。

| 变量 | 说明 | 可选值 | 默认值 |
| ---- | ---- | ------ | ------ |
| `TRUST_CF_CONNECTING_IP` | 设为 true 才会信任 `CF-Connecting-IP` 头。仅当站点部署在 Cloudflare 且源站只接受 Cloudflare 回源时开启 | true | 空 |
| `TRUST_X_REAL_IP` | 设为 true 才会信任 `X-Real-IP` 头。仅当前置反向代理会用真实连接地址覆盖该头时开启 | true | 空 |
| `TRUST_X_FORWARDED_FOR` | 设为 true 才会信任 `X-Forwarded-For` 头，并取**倒数第 N 个**地址（N 见 `TRUSTED_PROXY_HOPS`）。仅当前置代理会追加真实来源地址时开启 | true | 空 |
| `TRUSTED_PROXY_HOPS` | `X-Forwarded-For` 链上你自己控制的代理层数，取倒数第 N 个 | 1-5 | 1 |
| `COOKIE_SECURE` | 显式控制登录 Cookie 是否带 `Secure`。默认：生产环境下仅当请求实际经由 HTTPS（`X-Forwarded-Proto: https`）时才加。通过 `http://IP:3000` 直连时请保持默认或设为 false，否则浏览器会丢弃 Cookie 导致“登录后立即回到登录页” | true / false | 空（自动） |
| `CRON_SECRET` | `/api/cron` 定时刷新播放记录/收藏接口的 Bearer 认证密钥。Docker 容器启动脚本 `start.js` 仅在配置该变量时启用内置每小时定时任务；多副本部署时通过 Redis 分布式锁防重入 | 32 字节随机 Hex | 空（跳过内置定时任务） |

### 存储方式

| 方式 | 说明 |
| ---- | ---- |
| localstorage（默认） | 单一访问密码，收藏和播放记录保存在各自浏览器里，不支持多账户和后台 |
| 原生 Redis | 多账户、记录跨设备同步、管理后台；用 `NEXT_PUBLIC_STORAGE_TYPE=redis` + `REDIS_URL` 启用，下面的 Compose 示例已包含 |

### Docker 部署

> 🔒 **部署文档 [pmdc-deploy.md](pmdc-deploy.md)**



## 配置说明

所有可自定义项集中在根目录的 `config.json` 中：

```json
{
  "cache_time": 7200,
  "api_site": {
    "dyttzy": {
      "api": "http://api.domain.com/api.php/provide/vod",
      "name": "接口名称",
      "detail": "http://api.domain.com"
    }
    // ...更多站点
  }
}
```

- `cache_time`：接口缓存时间（秒）。
- `api_site`：你可以增删或替换任何资源站，字段说明：
  - `key`：唯一标识，保持小写字母/数字。
  - `api`：资源站提供的 `vod` JSON API 根地址。
  - `name`：在人机界面中展示的名称。
  - `detail`：（可选）部分无法通过 API 获取剧集详情的站点，需要提供网页详情根 URL，用于爬取。

PurpleMoon 支持标准的苹果 CMS V10 API 格式。

修改后 **无需重新构建**，服务会在启动时读取一次。

## 管理员配置

**该特性目前仅支持通过非 localstorage 存储的部署方式使用**

支持在运行时动态变更服务配置

设置环境变量 USERNAME 和 PASSWORD 即为站长用户，站长可设置用户为管理员

站长或管理员访问 `/admin` 即可进行管理员配置

## AndroidTV 使用

目前该项目可以配合 [OrionTV](https://github.com/zimplexing/OrionTV) 在 Android TV 上使用，可以直接作为 OrionTV 后端

暂时收藏夹与播放记录和网页端隔离，后续会支持同步用户数据

## 更新记录

- **安全与稳定性修补（全面审计优化）**：
  - **SSRF / 请求体 / 鉴权加固**：出站 `safeFetch` 增加 DNS 解析结果 IP 固定（防止 DNS Rebinding TOCTOU）；`readLimitedJson` 改为流式 UTF-8 字节限流防止分块超大包 OOM；`/api/auth/refresh` 补齐 5 秒按用户冷却；后台建号统一使用 `trim()` 后用户名；Redis 注册增加大小写无关原子占位锁 `u_lc:<name>`；CSRF 校验在启用 `TRUST_*` 代理标记时兼容 `X-Forwarded-Host`。
  - **公网开放注册多租户加固**：`src/middleware.ts` 为每次页面请求生成加密级 `nonce` 下发动态 `Content-Security-Policy`（彻底移除 `script-src 'unsafe-inline'`，并补充 `frame-ancestors 'self'` 与 `form-action 'self'`）；`/api/search*`、`/api/detail`、`/api/release-calendar`、`/api/source-browser/*` 全面接入基于 Redis 的分布式滑动窗口限流；登录、注册、登出与所有 `/api/admin/*` 操作统一输出 `[AUDIT] {...}` 结构化 JSON 安全审计日志。
  - **逻辑与性能优化**：修复多源搜索 Single-Flight 共享中止信号污染问题；修复 Cron 轮转游标单用户超限饥饿并新增 Redis 分布式锁；修复剧集解析截断 `.m3u8` 查询参数与去重标题错位，补全下游非 2xx 响应体释放；缓存 HMAC `CryptoKey`；压缩 `favicon.ico`（369 KB -> 8 KB）与 `logo.png`（369 KB -> 19 KB）；`DownloadPanel` 改为客户端按需懒加载并开启 `reactStrictMode: true`、移除移动端缩放禁用。
  - **依赖与 CI 说明**：已将 `pnpm-workspace.yaml` 中的 `minimatch` 覆盖收窄为 `"minimatch@>=7.4.0": "^11.0.10"`，CI `pnpm audit` 升级为 `high+` 阻断；**源码构建前请先执行 `pnpm install` 刷新 `pnpm-lock.yaml`**。后续版本建议择机将停更的 `next-pwa@5.6.0` 迁移至 `@serwist/next` 并升级 `typescript`、`eslint` 与 `jest`。
- 更多历史更新说明见 PM 更新日志

## Roadmap

- [x] 深色模式
- [x] 持久化存储
- [x] 多账户

## License

[MIT](LICENSE) © 2026 PurpleMoon & Contributors 


## 致谢

- [ts-nextjs-tailwind-starter](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter) — 项目最初基于该脚手架。
- [MoonTV](https://github.com/samqin123/MoonTV) — 基于此二次开发。
- [LibreTV](https://github.com/LibreSpark/LibreTV) — 由此启发，站在巨人的肩膀上。
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) — 提供强大的网页视频播放器。
- [HLS.js](https://github.com/video-dev/hls.js) — 实现 HLS 流媒体在浏览器中的播放支持。
- 感谢所有提供免费影视接口的站点。

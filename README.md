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
![Version](https://img.shields.io/badge/Version-v7-red)
![Github](https://img.shields.io/badge/github-PurpleSat-8A2BE2?logo=github)

</div>

---

## 目录

- [🔍技术栈](#技术栈)
- [🚀部署](#部署)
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

## 部署

本项目**仅支持 Docker 部署**（已移除 Vercel / Cloudflare Pages / Cloudflare D1 / Upstash 的支持与依赖）。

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
      "api": "http://caiji.dyttzyapi.com/api.php/provide/vod",
      "name": "电影天堂资源",
      "detail": "http://caiji.dyttzyapi.com"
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

- 更新说明见PM更新日志
- 移除 Vercel、Cloudflare Pages、Cloudflare D1、Upstash 的支持与依赖，仅保留 Docker 部署（存储仅 localstorage 与原生 Redis）
- **v2.8.13 原子条件 SREM 防隐身与搜索去放大治理**：
  - **消除索引清理 ABA 永久隐身竞态（`redis.db.ts`）**：新增 `SREM_IF_VALUE_MISSING_LUA` 原子 Lua 脚本，在清空记录与自愈清理时仅当对应值键 `EXISTS == 0` 才从索引 Set 移除成员，避免并发重写同一条记录时索引被误删。
  - **搜索放大与并发击穿治理（`search-engine.ts`、`config.ts`）**：默认 `SearchDownstreamMaxPage` 从 `5` 下调为 `1`（单次冷搜索最坏下游请求数由 93 降至 31，后台仍可按需调整）；新增同词同源 Single-Flight 并发去重（保持不同角色/分组站名脱敏隔离）与进程级全局并发上限（`GLOBAL_SEARCH_CONCURRENCY = 24`）。
  - **单元测试**：补充清库同键并发重写 ABA 单测与并发冷搜 Single-Flight 脱敏隔离单测。
- **v2.8.12 XFF 直连绕过封堵、TypeCheck 与单测全绿修复**：
  - **封堵 XFF 直连限流绕过（`client-ip.ts`）**：移除生产环境未声明 `TRUST_*` 时的 `X-Forwarded-For` 兜底读取，直连部署下伪造 XFF 头一律返回 `unknown_ip` 不再绕过限流；反向代理部署请按需显式配置 `TRUST_X_REAL_IP=true` / `TRUST_X_FORWARDED_FOR=true` / `TRUST_CF_CONNECTING_IP=true`。
  - **修复 TypeScript 与单测问题**：补齐 `audit-2811-fixes.test.ts` 中 `PlayRecord` 的必填字段 `year`/`search_title`（修复 `pnpm typecheck`）；为 `admin-user-selfpw.test.ts` 补齐 `commitConfigCache` Mock；为 `redis-reliability.test.ts` 的 10 并发 600k PBKDF2 注册测试放宽超时至 30s；同步更新 `security-fixes.test.ts` 的 XFF 断言。
  - **客户端缓存清理竞态修复（`db.client.ts`）**：`clearUserCache` / `clearAllCache` / `clearExpiredCaches` 同步取消未落盘的防抖定时器，防止清缓存或登出后旧数据回写 `localStorage`。
- **v2.8.11 播放器与切源性能优化、Redis 索引与详情回退加固**：
  - **Redis 每用户索引完善（`redis.db.ts`）**：将跳过片头片尾配置（`u:<user>:skipidx`）与播放记录（`u:<user>:pridx`）、收藏（`u:<user>:favidx`）统一纳入每用户 Set 索引；修复 `ensureUserIndex` 回填 `SADD` 失败仍置位 `initKey=1` 的数据隐身风险；`deleteAllPlayRecords` / `deleteAllFavorites` 改为按快照成员分批 `SREM` 消除并发清库孤儿键竞态；所有 `SADD` / `SREM` / `DEL` 统一按 200 条分片。
  - **特殊源详情回退加固（`downstream.ts`）**：仅当特殊源站抓到有效剧集（`episodes.length > 0`）时才直接返回，防止 404/改版页含 `<h1>` 时以 0 集数跳过标准 JSON API 回退；收紧抓页（5s）与回退总超时预算至 ≤12s。
  - **浏览器端播放与切源 4 项性能优化**：移除切源重复 `updateVideoUrl` 调用并为无离线缓存场景增加 0ms IndexedDB 快路径跳过（`play/page.tsx`、`indexeddb-video-cache.ts`）；客户端缓存改为立即更新内存 + 800ms 防抖落盘（含 `pagehide`/`beforeunload` 刷盘）与浅层字段比对（`db.client.ts`）；切源时通过 `AbortController` 立即中止在途测速 `fetch`（`EpisodeSelector.tsx`、`utils.ts`）；Service Worker 为 `.m3u8/.ts/.m4s/.mp4/.mkv/.flv/.webm/.key` 前置 `NetworkOnly` 放行跨域流媒体（`next.config.js`）。
  - **仓库清理与测试**：清理 `.orig` 与 `.swc` 残留并在 `.dockerignore`/`.gitignore` 中屏蔽，新增 `audit-2811-fixes.test.ts` 单元测试覆盖。
- **v2.8.10 安全、并发与性能全面加固**：
  - **安全加固**：新增 Node.js DNS 解析层 SSRF 二次校验；`getVerifiedAuthUser` 存储异常全路由统一 Fail-Closed；修复本地限流超容 Fail-Open 与跨端点桶串扰；`/api/release-calendar` 与 `/api/image-proxy` 补齐会话吊销校验、超时与体积上限；收紧 CSP `frame-src` 白名单并新增 `HSTS_PRELOAD` / `EXTRA_FRAME_SRC` 开关；新密码升级为 600,000 次 PBKDF2-SHA256 并支持历史密码登录时透明升级
  - **并发与逻辑修复**：Redis `setAdminConfig` 由单例 `WATCH/MULTI` 改为单条原子 Lua CAS 脚本；`getConfig()` 返回深拷贝隔离内存缓存；调整改密/删用户落盘顺序；登录签发前强刷封禁态；Cron 定时刷新新增 Redis 轮转游标防尾部用户饥饿
  - **性能优化**：Redis 列表查询由 N+1 串行 `GET` 改为分批 `mGet` 并新增仅计数配额检查与批量清空；引入 `sys:users` Set 索引替代每 5 秒全库 `SCAN u:*:pwd`
  - **彻底清理旧平台残留**：移除 `scripts/convert-config.js`、`eval('require')`、`config.ts` 非 Docker 分支及 `Dockerfile`/CI 中的 `sed` 注入；清理 `key-utils.ts`、`validator.ts` 死代码并修复 `tsconfig.json` / `codeql.yml` / Jest SVG Mock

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

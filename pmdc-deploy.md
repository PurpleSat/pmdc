# PurpleMoon pmdc-v11（开放注册版）Docker 生产部署指南

本指南适用于在 Ubuntu 22.04/24.04 或 Debian 12 服务器上通过 **Docker Compose + Redis + Caddy（自动 HTTPS）** 安全部署 PurpleMoon `pmdc-v11`（开放注册加固版：nonce CSP、Redis 分布式限流、安全审计日志），遵循最小权限、密钥隔离、双网隔离、防 XFF 绕过与防 DNS 重绑定原则。

---

## 1. 准备服务器并做基础加固

> 如果你已经有一个配置好的服务器（非 root 用户、SSH 密钥登录、防火墙已开），可以跳到第 2 节。

### 1.1 更新系统

```bash
sudo apt-get update && sudo apt-get upgrade -y
```

### 1.2 不要长期用 root 登录：创建一个普通管理用户

下面以用户名 `deploy` 为例（可以换成别的）：

```bash
sudo adduser deploy
sudo usermod -aG sudo deploy
```

按提示设置密码，其他信息直接回车。

### 1.3 配置 SSH 密钥登录（比密码安全得多）

在**你自己的电脑**上（不是服务器）：

```bash
# 如果你还没有密钥，先生成一个（一路回车即可）
ssh-keygen -t ed25519
# 把公钥传到服务器（把 服务器IP 换成你的）
ssh-copy-id deploy@服务器IP
```

然后**另开一个终端窗口**，确认能用密钥登录：

```bash
ssh deploy@服务器IP
```

> ⚠️ **一定要先确认密钥登录成功，再做下面的“禁用密码登录”**，否则你会把自己锁在服务器外面。

确认成功后，在服务器上写入高优先级 drop-in 配置禁用 SSH 密码登录和 root 登录（避免 Ubuntu 22.04+/Debian 12 的 `50-cloud-init.conf` 覆盖主配置文件），并核验最终生效值：

```bash
sudo mkdir -p /etc/ssh/sshd_config.d
printf 'PasswordAuthentication no\nPermitRootLogin no\n' | sudo tee /etc/ssh/sshd_config.d/00-hardening.conf > /dev/null
sudo sshd -t && (sudo systemctl restart ssh || sudo systemctl restart sshd)
sudo sshd -T | grep -E '^(passwordauthentication|permitrootlogin)'
```

**应该看到**两行均为 `no`。**再开一个新终端**确认仍能用密钥登录，再关闭旧窗口。

### 1.4 开启自动安全更新

```bash
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

出现提示选 `Yes`。

### 1.5 配置服务器防火墙（只放行 SSH、80、443）

```bash
sudo apt-get install -y ufw
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status
```

> ⚠️ 如果你的 SSH 不是默认的 22 端口，把第一条 `22/tcp` 改成你的 SSH 端口，**否则启用防火墙会把你锁在外面**。
>
> 💡 **Docker 发布的端口会绕过 `ufw`**（Docker 直接写 iptables 规则）。所以本指南**只对外发布 80 和 443**，其他端口（3000、6379）一概不发布。不要自己随手给容器加 `ports:`。

**应该看到** `Status: active`，列表里有 22、80、443。

---

## 2. 安装 Docker 和 Docker Compose

下面是 Docker 官方的 `apt` 安装方法，Ubuntu 和 Debian 均适用：

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
. /etc/os-release
curl -fsSL "https://download.docker.com/linux/$ID/gpg" | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

检查是否可用：

```bash
docker --version
docker compose version
sudo docker run --rm hello-world
```

> 🔒 **安全与权限衔接**：加入 `docker` 用户组的用户等同于拥有 root 权限，只把你信任的管理账号加进去。
> - 若希望 `deploy` 用户免 `sudo` 执行后续全部 `docker` 命令，请执行 `sudo usermod -aG docker deploy` 并**退出重新 SSH 登录**生效；
> - 若不加入 `docker` 组，请在后续第 5～8 节的所有 `docker` 命令前加上 `sudo`。

---

## 3. （内存不足 2GB 时）添加虚拟内存

若需要在本机运行多容器，1GB 内存的服务器可能触发 OOM（`Killed`）。先检查内存与 Swap：

```bash
free -h
```

若 `Mem:` 行 `total` **不足 2GB 且 `Swap:` 为 0**，添加 2GB 虚拟内存（内存充足可跳过本步）：

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

预期看到 `Swap:` 一行显示 `2.0Gi`。

---

## 4. 创建隔离的环境配置文件

按**最小权限原则**将环境变量拆分为 3 份独立文件，避免 Redis 或 Caddy 容器接触到站长密码、`AUTH_SECRET`、`CRON_SECRET` 等应用密钥：

- `.env`：仅供 `purplemoon` 应用容器读取
- `.env.redis`：仅供 `purplemoon-redis` 容器读取（仅含 `REDIS_PASSWORD`）
- `.env.caddy`：仅供 `caddy` 容器读取（仅含 `DOMAIN`）

> 前置条件：你的域名 A 记录（以及 `www.` 子域，如要使用）应已解析到本服务器，否则第 6 步启动后 Caddy 申请证书会失败；删掉 `Caddyfile` 中的 `www.` 部分或补好解析再重启 Caddy 即可。

请先将下方 `DOMAIN="domain.com"` 替换为你的真实域名，再整段复制执行：

```bash
sudo mkdir -p /opt/purplemoon && sudo chown "$(id -u):$(id -g)" /opt/purplemoon
cd /opt/purplemoon

DOMAIN="domain.com"                                                  # 改为你的真实域名
APW=$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 16)     # 16 位随机站长密码
RPW=$(openssl rand -hex 24)                                          # 48 位随机 Redis 密码

cat > .env <<EOF
USERNAME=admin
PASSWORD=$APW
AUTH_SECRET=$(openssl rand -hex 32)
CRON_SECRET=$(openssl rand -hex 32)
REDIS_URL=redis://:$RPW@purplemoon-redis:6379
NEXT_PUBLIC_ENABLE_REGISTER=true
EOF

cat > .env.redis <<EOF
REDIS_PASSWORD=$RPW
EOF

cat > .env.caddy <<EOF
DOMAIN=$DOMAIN
EOF

chmod 600 .env .env.redis .env.caddy
echo "站长账号: admin"
echo "站长密码: $APW"    # 仅显示这一次，请妥善保存到密码管理器
```

> 要点：`REDIS_URL` 中的密码与 `.env.redis` 中的 `REDIS_PASSWORD` 由同一个 `$RPW` 变量生成，确保两者严格一致，避免连接 Redis 报 `WRONGPASS`。
>
> ⚠️ **开放注册与邀请制的耦合（本版实测）**：`NEXT_PUBLIC_ENABLE_REGISTER=true` 只负责把「允许注册」首启默认值打开；是否强制邀请码由 `InviteConfig.RequireInviteCode` 控制，而它**未显式配置时会回退读取同一个环境变量**——即只改 `.env` 开注册会连邀请制一起打开。纯开放注册须在首次启动后到管理后台（邀请码设置）把「强制邀请码」显式关闭（或调用 `/api/admin/invite` 的 `setRequireInviteCode=false`）；想保留邀请制则显式打开，不要依赖回退。
>
> **内置定时任务与多副本说明**：容器启动脚本 `start.js` 仅在配置了 `CRON_SECRET` 时才启动内置每小时 `/api/cron` 定时刷新任务（未配置时自动跳过，避免无意义 401 报错）。若未来横向扩展多个应用副本，`/api/cron` 会自动使用 Redis 分布式锁（`cron:lock`）避免重复抓取，并对单用户每轮处理的记录数设上限以防尾部用户饥饿。

---

## 5. 创建 `docker-compose.yml` 和 `Caddyfile`

所有密钥均通过各自的 `env_file` 注入，不在 `docker-compose.yml` 中明文拼接。`cpus` 限额请按服务器实际核数调整（1 核机填 `0.8`，多核机可相应调高；下方示例为 2 核机型的 `1.5`）。

> 首次部署前，建议先确认 `redis:7.4-alpine` 镜像内 `redis` 用户的 `uid:gid`（通常为 `999:1000`）：
> ```bash
> docker run --rm redis:7.4-alpine id redis
> ```
> 若输出与下方 `user: "999:1000"` 不一致，请按实际输出同步修改（第 8.5 节恢复数据时的 `chown` 也要与此一致）。

### 5.1 `docker-compose.yml`

```bash
cd /opt/purplemoon
cat > docker-compose.yml <<'EOF'
services:
  purplemoon:
    image: ghcr.io/purplesat/purplemoon:pmdc-v11
    container_name: purplemoon
    restart: unless-stopped
    depends_on:
      purplemoon-redis:
        condition: service_healthy
    env_file:
      - .env
    environment:
      - NEXT_PUBLIC_STORAGE_TYPE=redis
      - TRUST_X_FORWARDED_FOR=true
      - TRUSTED_PROXY_HOPS=1
      - COOKIE_SECURE=true
      # Turnstile 密钥填错导致站长也登不上时，取消下一行注释并重启，登录后修正密钥再注释回去
      # - TURNSTILE_DISABLED=true
    networks:
      - frontend
      - backend
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    tmpfs:
      - /tmp:noexec,nosuid,size=64m
    mem_limit: 768m
    cpus: 1.5
    pids_limit: 256
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

  purplemoon-redis:
    image: redis:7.4-alpine
    container_name: purplemoon-redis
    restart: unless-stopped
    env_file:
      - .env.redis
    command:
      - sh
      - -c
      - exec redis-server --appendonly yes --requirepass "$$REDIS_PASSWORD" --maxmemory 400mb --maxmemory-policy noeviction
    volumes:
      - ./redis-data:/data
    networks:
      - backend
    user: "999:1000"
    read_only: true
    tmpfs:
      - /tmp:noexec,nosuid,size=64m
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    mem_limit: 512m
    pids_limit: 128
    healthcheck:
      test: ["CMD-SHELL", "REDISCLI_AUTH=\"$$REDIS_PASSWORD\" redis-cli ping | grep -q PONG"]
      interval: 10s
      timeout: 3s
      retries: 5
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

  caddy:
    image: caddy:2.9-alpine
    container_name: purplemoon-caddy
    restart: unless-stopped
    depends_on:
      purplemoon:
        condition: service_healthy
    env_file:
      - .env.caddy
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./caddy-data:/data
      - ./caddy-config:/config
    networks:
      - frontend
    read_only: true
    tmpfs:
      - /tmp:noexec,nosuid,size=64m
    cap_drop:
      - ALL
    cap_add:
      - NET_BIND_SERVICE
    security_opt:
      - no-new-privileges:true
    mem_limit: 256m
    pids_limit: 128
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

networks:
  frontend:
    ipam:
      config:
        - subnet: 172.29.0.0/24
  backend:
    internal: true

EOF
```

> 说明：
> - **镜像标签**：`pmdc-v11` 是开放注册加固版的构建标签。GHCR 上**不存在** `2.8.13` 这样的标签，不要照抄版本号当标签；升级时把标签换成目标版本即可（流程见 8.3）。若 GHCR 暂未上架该标签，可在构建机 `docker build` 后用 `docker save | ssh docker load` 直传目标机加载（compose 引用同一镜像名即可直接使用，无需 pull）。
> - **数据目录（bind mount）**：本版将 Redis 与 Caddy 数据改为部署目录下的本地目录挂载（`./redis-data`、`./caddy-data`、`./caddy-config`）——个别主机上 Docker 命名卷存在权限异常，目录挂载更可控。首次启动前必须预建并收紧权限为 `700`（防止宿主机其他本地用户读取密码哈希与 TLS 私钥，详见第 6 节命令）。备份/恢复（第 8.4/8.5 节）亦按目录路径操作。
> - **Redis 的 `user: "999:1000"` 不要删**：它与 `command` 的 `sh -c` 形式是配套的。实测在 `cap_drop: ALL` + `no-new-privileges` 下，若删掉 `user:`，官方 entrypoint 的降权会失败（`setpriv: setresuid failed`），或进程以无 `CAP_DAC_OVERRIDE` 的 root 身份运行、写不了属主为 999 的数据目录（`appendonlydir: Permission denied`），两种情况都会让 Redis 起不来。
> - `purplemoon` 容器**未启用** `read_only`：应用启动脚本 `start.js` 会写入 `public/manifest.json`，根文件系统只读会导致启动失败。
> - 若子网 `172.29.0.0/24` 与宿主机已有网段冲突（可通过 `docker network ls` / `ip route` 检查），替换为其他未占用私有网段，并同步修改第 7 节脚本中的 `SUBNET`。

### 5.2 `Caddyfile`

```bash
cd /opt/purplemoon
cat > Caddyfile <<'EOF'
{
	servers {
		timeouts {
			read_header 10s
			read_body   30s
			idle        2m
		}
	}
}

{$DOMAIN}, www.{$DOMAIN} {
	encode gzip zstd

	# 安全响应头（HSTS、CSP、X-Frame-Options、nosniff 等）已由 Next.js 统一输出，此处仅隐藏 Server 标识避免重复头
	header {
		-Server
	}

	request_body {
		max_size 10MB
	}

	reverse_proxy purplemoon:3000 {
		flush_interval -1
		header_up X-Forwarded-For {remote_host}
	}
}
EOF
```

> 安全要点：`header_up X-Forwarded-For {remote_host}` 会用真实 TCP 对端地址覆盖客户端伪造的 `X-Forwarded-For`，配合应用容器的 `TRUST_X_FORWARDED_FOR=true` + `TRUSTED_PROXY_HOPS=1` 且不暴露 3000 端口，即可确保全站按 IP 限流无法被直连或伪造头绕过。
>
> ⚠️ **CDN 例外**：上述覆盖写法的前提是 Caddy 直接面对访客。若以后在 Caddy 前面再套一层 CDN（如 Cloudflare 橙色云朵），`{remote_host}` 会变成 CDN 节点的地址，所有访客会被识别成同一个 IP 并互相误伤限流——届时需改为在防火墙层只放行 CDN 回源网段，并将应用侧改为 `TRUST_CF_CONNECTING_IP=true`（或 `TRUST_X_FORWARDED_FOR=true` + `TRUSTED_PROXY_HOPS=2`），不要直接套用本节配置。
>
> 若域名未解析 `www.` 子域，请将 `{$DOMAIN}, www.{$DOMAIN}` 改为单独的 `{$DOMAIN}`，否则 Caddy 为 `www.` 申请证书会失败。

---

## 6. 校验配置并启动服务

首次启动前先预建并授权本地数据目录（**不可跳过**，否则 Docker 以 `root` 自动建目录会导致非 root Redis 启动报错）：

```bash
cd /opt/purplemoon
mkdir -p redis-data caddy-data caddy-config
sudo chown 999:1000 redis-data
sudo chmod 700 redis-data caddy-data caddy-config

docker compose config -q          # 校验 YAML 语法，无输出即通过
docker compose pull               # 拉取镜像（若为离线导入镜像则先执行 docker load）
docker compose up -d
docker compose ps                 # 预期：purplemoon (healthy)、purplemoon-redis (healthy)、purplemoon-caddy Up
```

上线后快速自检（将 `domain.com` 换为你的域名）：

```bash
# 1. 验证 HTTPS、状态码、安全响应头无重复，且每次请求轮换不同的动态 nonce CSP（script-src 无 'unsafe-inline'）
curl -fsSI "https://domain.com/login" | grep -iE '^(http/|strict-transport-security|x-frame-options|x-content-type-options|content-security-policy)'
curl -fsSI "https://domain.com/login" | grep -i '^content-security-policy:'

# 2. 验证 3000 和 6379 未暴露在宿主机监听端口（期望无输出）
sudo ss -tlnp | grep -E ':(3000|6379)\b' || echo "OK: 3000/6379 未对外暴露"
```

确认返回 `HTTP/2 200`、两次请求的 `nonce-...` 不同、安全响应头无重复且内部端口未暴露后，按以下安全顺序启用公网开放注册：

1. 使用站长账号登录 `https://你的域名/admin`，并在宿主机确认审计日志正常输出：`docker compose logs --tail 20 purplemoon | grep '\[AUDIT\]'`。
2. 在后台先配置并启用 **Cloudflare Turnstile**（同时勾选登录与注册人机验证）。
3. 确认人机验证正常生效后，再在后台邀请码设置中关闭「强制邀请码」，正式对外开放公网注册（避免无验证码空窗期被脚本批量刷注册）。

---

## 7. 可选加固：出口防火墙

**为什么需要**：本站有几个功能会“替用户访问外部地址”（资源站、图片代理等）。虽然代码层已实现字面量校验、DNS 解析校验与 `undici` IP 固定（防 DNS 重绑定 TOCTOU），但按照纵深防御原则，在宿主机加一道内核级出口防火墙作为最后一道物理兜底，可确保即使未来代码变更或第三方依赖出现漏洞，也无法触达云内网、元数据地址（`169.254.169.254`）和宿主机自身。

**适合谁**：服务器位于云厂商内网、且同内网还有其他服务时强烈建议启用。

在 `/opt/purplemoon` 目录创建并执行（**在 `docker compose up -d` 之后执行**）：

```bash
cd /opt/purplemoon
cat > egress-firewall.sh <<'EOF'
#!/bin/bash
# 宿主机 IPv4 出口防火墙：禁止 purplemoon 所在 frontend 网段访问私网、云元数据地址和宿主机自身。
# 说明：purplemoon 同时挂载的 backend 网络为 internal: true（无法出网），因此 frontend 是唯一出网路径。
set -euo pipefail
SUBNET=172.29.0.0/24      # 必须与 docker-compose.yml 中 frontend 网络的 subnet 一致

# 1) 容器 -> 其他私网/元数据网段：丢弃（-I 头插，先写 DROP，再写同网段 ACCEPT 使放行规则在最上方）
for NET in 169.254.0.0/16 100.64.0.0/10 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
  iptables -C DOCKER-USER -s "$SUBNET" -d "$NET" -j DROP 2>/dev/null || \
    iptables -I DOCKER-USER -s "$SUBNET" -d "$NET" -j DROP
done
# 2) 本网段内部（purplemoon <-> caddy）放行
iptables -C DOCKER-USER -s "$SUBNET" -d "$SUBNET" -j ACCEPT 2>/dev/null || \
  iptables -I DOCKER-USER -s "$SUBNET" -d "$SUBNET" -j ACCEPT
# 3) 容器 -> 宿主机自身（走 INPUT 链）：只放行已建立的连接
iptables -C INPUT -s "$SUBNET" -m conntrack ! --ctstate ESTABLISHED,RELATED -j DROP 2>/dev/null || \
  iptables -I INPUT -s "$SUBNET" -m conntrack ! --ctstate ESTABLISHED,RELATED -j DROP

echo "出口防火墙规则已应用（IPv4）。"
EOF
chmod 750 egress-firewall.sh
sudo ./egress-firewall.sh
```

**重启持久化（推荐 systemd 服务，避免与 `ufw` 和 Docker 动态链冲突）**：

> ⚠️ **不要**在启用 `ufw` + Docker 的服务器上运行 `netfilter-persistent save`，否则会把 Docker 运行时动态生成的全部 `DOCKER` 链固化进静态文件，重启后容易引发网络异常。改用下方 systemd 服务在 `docker.service` 启动后幂等重放规则：

```bash
sudo tee /etc/systemd/system/purplemoon-egress-fw.service > /dev/null <<'EOF'
[Unit]
Description=PurpleMoon Docker Egress Firewall Rules
After=docker.service ufw.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/opt/purplemoon/egress-firewall.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now purplemoon-egress-fw.service
```

验证（**应该失败**，超时或拒绝连接，退出码非 0）：

```bash
docker compose exec purplemoon wget -T 5 -qO- http://169.254.169.254/ ; echo "退出码 $?"
```

再确认站点和搜索功能正常。若宿主机额外开启了 Docker IPv6，需按同思路补充 `ip6tables` 拦截 `fe80::/10`、`fc00::/7`、`::1/128`。

> 如遇异常需撤销规则：
> ```bash
> sudo systemctl disable --now purplemoon-egress-fw.service
> sudo iptables -D DOCKER-USER -s 172.29.0.0/24 -d 172.29.0.0/24 -j ACCEPT
> for N in 169.254.0.0/16 100.64.0.0/10 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do sudo iptables -D DOCKER-USER -s 172.29.0.0/24 -d "$N" -j DROP; done
> sudo iptables -D INPUT -s 172.29.0.0/24 -m conntrack ! --ctstate ESTABLISHED,RELATED -j DROP
> ```

---

## 8. 日常运维、升级、备份与恢复

以下命令均需先执行 `cd /opt/purplemoon`。

### 8.1 日常命令

| 想做什么 | 命令 |
| -------- | ---- |
| 查看所有容器状态 | `docker compose ps` |
| 实时查看本站日志（`Ctrl + C` 退出） | `docker compose logs -f purplemoon` |
| 查看最近 100 行日志 | `docker compose logs --tail 100 purplemoon` |
| 重启本站 | `docker compose restart purplemoon` |
| 修改了 `.env*` 或 `docker-compose.yml` 后使配置生效 | `docker compose up -d` |
| 停止全部服务（数据保留） | `docker compose stop` |
| 再次启动 | `docker compose start` |
| 停止并删除容器（**本地数据目录保留**） | `docker compose down` |
| 查看资源占用 | `docker stats --no-stream` |
| 清理旧镜像 | `docker image prune -f` |

> ⚠️ **切勿误删 `./redis-data` 与 `./caddy-data` 目录**（也不要随意执行 `docker compose down -v`）：它们保存了全部用户、密码哈希、收藏、播放记录与 HTTPS 证书。
>
> 注意：`docker compose restart` **不会**重新读取 `.env*` 文件；改了任何环境文件都要用 `docker compose up -d` 重建容器。

### 8.2 添加其它环境变量（例如 `TMDB_API_TOKEN`）

本指南采用 `env_file` 注入：新增应用环境变量只需写进 `.env`，**无需**修改 `docker-compose.yml`：

```bash
echo 'TMDB_API_TOKEN=你的TMDB读访问令牌' >> .env
docker compose up -d purplemoon
docker compose exec purplemoon sh -c 'test -n "$TMDB_API_TOKEN" && echo 已生效 || echo 未生效'
```

> 说明：
> - `TRUST_X_FORWARDED_FOR`、`TRUSTED_PROXY_HOPS`、`COOKIE_SECURE`、`NEXT_PUBLIC_STORAGE_TYPE` 定义在 `docker-compose.yml` 的 `environment:` 中，如需调整直接修改 compose 后执行 `docker compose up -d`。
> - **Redis 模式下，后台已落库的配置优先于环境变量**：例如 `NEXT_PUBLIC_ENABLE_REGISTER` 仅在首次冷启动初始化 Redis 配置时作为默认值生效；初始化完成后，开关注册、站点名称、搜索最大页数等请直接在管理后台修改，修改 `.env` 不会覆盖 Redis 中已保存的值。

### 8.3 升级到新版本

升级 = 备份 → 修改镜像标签 → 拉取 → 重建应用容器（`./redis-data`、`./caddy-data`、三份 `.env*` 与 `Caddyfile` 保持不动）：

1. **先备份**（见 8.4）。
2. 更新 `docker-compose.yml` 中的应用镜像标签（把 `pmdc-v11` 换成目标标签）：

```bash
cd /opt/purplemoon
cp docker-compose.yml "docker-compose.yml.bak-$(date +%F)"
sed -i 's|image: ghcr.io/purplesat/purplemoon:.*|image: ghcr.io/purplesat/purplemoon:pmdc-v11|' docker-compose.yml
grep -n 'image:' docker-compose.yml
```

3. 拉取并重建：

```bash
docker compose pull purplemoon
docker compose up -d purplemoon
docker compose ps        # 等 purplemoon 变为 healthy
```

4. **验收**：浏览器验证登录、搜索、播放与切源正常，并复跑第 6 节的 `curl` 自检。
5. **回滚**：若验收不通过，把标签改回旧值重新执行第 3 步即可。

> 🔒 **定期安全更新与公网运维提醒**：
> - 建议每月执行一次 `sudo apt-get update && sudo apt-get upgrade -y` 与 `docker compose pull purplemoon-redis caddy && docker compose up -d`。如需将基础镜像锁定到不可变摘要，可用 `docker image inspect --format '{{index .RepoDigests 0}}' redis:7.4-alpine` 获取 `redis@sha256:...`（Caddy 同理）。
> - **反向代理与 CSRF 兼容**：当启用了 `TRUST_X_REAL_IP=true` / `TRUST_X_FORWARDED_FOR=true` / `TRUST_CF_CONNECTING_IP=true` 时，后端 CSRF 校验会自动兼容反向代理透传的 `X-Forwarded-Host`；应用由 `middleware.ts` 为每次页面请求下发带随机 `nonce` 的 `Content-Security-Policy`（无 `script-src 'unsafe-inline'`，且含 `frame-ancestors 'self'` 与 `form-action 'self'`），请勿在 `Caddyfile` 中重复覆盖。
> - **公网完全开放注册场景建议**：
>   1. 在管理后台开启 **Cloudflare Turnstile**（同时勾选登录与注册人机验证）防止自动化撞库与批量注册。
>   2. 在前置反向代理或 Cloudflare WAF 层为 `/api/login`、`/api/register` 与 `/api/search*` 叠加边缘限速（例如单 IP 60 req/min），与应用内 Redis 分布式限流形成双层防线。
>   3. 使用 `docker compose logs purplemoon | grep '\[AUDIT\]'`（或接入 Loki / Vector）采集结构化安全审计日志，监控高频 `login_failure`、`register_rate_limited` 与后台高危变更。

### 8.4 备份

需要备份三类文件：

| 备份对象 | 作用 | 存放建议 |
| -------- | ---- | -------- |
| `.env`、`.env.redis`、`.env.caddy` | 全部密钥、密码与域名 | 存入离线密码管理器 |
| Redis 数据目录（`./redis-data`） | 用户、密码哈希、收藏、播放记录、后台设置 | 见下方一致性备份 |
| `docker-compose.yml`、`Caddyfile` | 部署与反代配置 | 随手留档即可 |

**方式 A（推荐，100% 一致性，无 AOF/RDB 撕裂风险，中断约 2 秒）**：

```bash
cd /opt/purplemoon
mkdir -p backups && chmod 700 backups
docker compose stop purplemoon-redis
docker run --rm -v "$PWD/redis-data":/data:ro -v "$PWD/backups":/backup alpine \
  sh -c "umask 077 && tar czf /backup/redis-backup-$(date +%F).tgz -C /data ."
docker compose start purplemoon-redis
sudo chown "$(id -u):$(id -g)" "backups/redis-backup-$(date +%F).tgz"
chmod 600 "backups/redis-backup-$(date +%F).tgz"
ls -lh backups/redis-backup-*.tgz
```

**方式 B（不停机热备，仅打包落盘后的 `dump.rdb`）**：

```bash
cd /opt/purplemoon
mkdir -p backups && chmod 700 backups
BEFORE=$(docker compose exec -T purplemoon-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli LASTSAVE' | tr -d '\r')
docker compose exec -T purplemoon-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli BGSAVE'
until [ "$(docker compose exec -T purplemoon-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli LASTSAVE' | tr -d '\r')" != "$BEFORE" ]; do sleep 1; done
docker run --rm -v "$PWD/redis-data":/data:ro -v "$PWD/backups":/backup alpine \
  sh -c "umask 077 && tar czf /backup/redis-rdb-$(date +%F).tgz -C /data dump.rdb"
sudo chown "$(id -u):$(id -g)" "backups/redis-rdb-$(date +%F).tgz"
chmod 600 "backups/redis-rdb-$(date +%F).tgz"
```

> 注意：方式 B 的恢复流程与方式 A 不同（不能解压后直接启动正式容器），见 8.5。

> 本版 Redis 数据是部署目录下的 bind mount 目录 `redis-data/`，上述命令直接打包该目录；恢复时同样解压回该目录并 `chown -R 999:1000`。

把备份下载到你自己的电脑加密保存：

```bash
# 在你自己的电脑上执行
scp deploy@服务器IP:/opt/purplemoon/backups/redis-backup-*.tgz .
```

> 🔒 备份含用户密码哈希与播放记录，属于**敏感数据**，切勿上传到公开网盘或代码仓库。

### 8.5 恢复

```bash
cd /opt/purplemoon
docker compose stop purplemoon purplemoon-redis
docker run --rm -v "$PWD/redis-data":/data -v "$PWD/backups":/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/redis-backup-日期.tgz -C /data && chown -R 999:1000 /data"
docker compose start purplemoon-redis purplemoon
```

> 注意：
> - 上面的命令适用于方式 A 的备份包（`redis-backup-日期.tgz`，整卷恢复，含 `appendonlydir/`）。
> - `chown -R 999:1000` 不可省略，且必须与第 5.1 节中 Redis 容器的 `user:` 保持一致。
> - 方式 B 的备份包（`redis-rdb-日期.tgz`，只有 `dump.rdb`）**不能**用上面的命令直接恢复，必须按下文的转换步骤操作。

**方式 B 的恢复（仅有 `dump.rdb`，须先做一次 AOF 转换）**：

> ⚠️ 原理（已实测）：Redis 7 在 `--appendonly yes` 且数据目录里没有 `appendonlydir/` 时，会直接新建一套空 AOF，**不会**读取根目录下的独立 `dump.rdb`——若按方式 A 的命令解压后直接启动正式容器，得到的会是一个空库。正确做法是先用一次性容器在关闭 AOF 的模式下把 `dump.rdb` 加载进内存，再在线打开 AOF 落盘，最后才换回正式容器。

```bash
cd /opt/purplemoon
docker compose stop purplemoon purplemoon-redis

# 1) 只把 dump.rdb 放进数据目录（先不要启动正式容器）
docker run --rm -v "$PWD/redis-data":/data -v "$PWD/backups":/backup alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/redis-rdb-日期.tgz -C /data && chown -R 999:1000 /data"

# 2) 一次性转换容器：同镜像、同数据目录、断网隔离，通过环境变量传密临时关闭 AOF 启动
RPW=$(grep '^REDIS_PASSWORD=' .env.redis | cut -d= -f2-)
docker run -d --name pm-restore-convert --network none -v "$PWD/redis-data":/data --user 999:1000 \
  -e REDIS_PASSWORD="$RPW" redis:7.4-alpine sh -c 'exec redis-server --appendonly no --requirepass "$REDIS_PASSWORD"'
until docker exec -e REDISCLI_AUTH="$RPW" pm-restore-convert redis-cli ping 2>/dev/null | grep -q PONG; do sleep 1; done
docker exec -e REDISCLI_AUTH="$RPW" pm-restore-convert redis-cli DBSIZE
# 预期：键数与备份时一致（不是 0；若为 0 说明备份包有问题，不要继续）

# 3) 在线打开 AOF，等它把当前数据落成 AOF 文件（aof_rewrite_in_progress 变为 0）
docker exec -e REDISCLI_AUTH="$RPW" pm-restore-convert redis-cli CONFIG SET appendonly yes
sleep 2
until docker exec -e REDISCLI_AUTH="$RPW" pm-restore-convert redis-cli INFO persistence | grep -q 'aof_rewrite_in_progress:0'; do sleep 1; done

# 4) 停掉并删除转换容器，换回正式容器（此后与方式 A 相同）
docker stop pm-restore-convert && docker rm pm-restore-convert
docker compose start purplemoon-redis purplemoon
docker compose exec purplemoon-redis sh -c 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli DBSIZE'
# 预期：键数与第 2 步一致，恢复完成
```

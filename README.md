# CogGrow · 认知成长

家庭试用版 v0.9.1-beta.1，主要面向 8～18 岁。一个私有家庭账号可以管理多个儿童档案，每个孩子也能用独立识别码和数字口令登录。

## 部署方式

| 使用场景 | 推荐方式 |
| --- | --- |
| 已在 VPS 使用 Dockge | 复制 `compose.yaml`，免登录拉取 GHCR 镜像 |
| 在服务器上使用 Docker Compose 命令行 | 下载 `compose.yaml`，执行 `docker compose pull` 和 `docker compose up -d` |
| 需要自行构建镜像 | 克隆源码，在服务器上构建应用容器 |
| 只想在电脑上试用 | 直接用 Node.js 启动 |

### 使用 Dockge 部署

前提是 Docker 主机已安装 Dockge，可以访问 `ghcr.io`。CogGrow 的 GHCR 镜像包已公开，可以直接拉取，支持 AMD64 和 ARM64。[查看镜像包和标签](https://github.com/users/sagehere/packages/container/package/coggrow)

1. 在 Dockge 新建名为 `coggrow` 的 Stack，将仓库中的 [`compose.yaml`](compose.yaml) 原样粘贴到 Compose 编辑区。默认镜像为 `ghcr.io/sagehere/coggrow:latest`。
2. 打开仓库根目录的 [`.env.example`](.env.example)，将内容粘贴到 Dockge 的 `.env` 编辑区。如果直接在服务器上管理文件，将 `.env.example` 复制为 `.env`，并与 `compose.yaml` 放在同一个 Stack 目录。把 `COGGROW_SETUP_CODE` 填成随机值，可用 `openssl rand -hex 24` 生成。
3. 启动 Stack。例子中宿主机地址为 `192.168.1.50`，浏览器访问 `http://192.168.1.50:9100`。用初始化口令建立第一个家长账号，之后使用家长账号和密码登录。

```dotenv
# Stack 里的 .env 最小配置
COGGROW_SETUP_CODE=替换为你生成的随机口令
COGGROW_PORT=9100
```

如 9100 已被占用，将 `COGGROW_PORT` 改为 `9101`，再访问 `http://192.168.1.50:9101`。应用容器内部端口始终为 `3000`。SQLite 数据存放在 Compose 的 `coggrow-data` 命名卷中，更新镜像时继续使用这个卷。

### 使用 Docker Compose 命令行部署

准备好 Docker Compose v2、`curl` 和 OpenSSL，在服务器上运行以下命令。初始化口令只在首次建号时使用，请从 `.env` 查看并妥善保存。

```sh
mkdir -p coggrow
cd coggrow
curl -fsSL https://raw.githubusercontent.com/sagehere/coggrow/main/compose.yaml -o compose.yaml
curl -fsSL https://raw.githubusercontent.com/sagehere/coggrow/main/.env.example -o .env.example

# 首次部署时创建 .env，重复运行会保留已有配置。
if [ ! -f .env ]; then
  (
    umask 077
    setup_code=$(openssl rand -hex 24) &&
      sed "s/^COGGROW_SETUP_CODE=$/COGGROW_SETUP_CODE=$setup_code/" .env.example > .env
  ) || exit 1
fi

docker compose pull
docker compose up -d --wait
docker compose ps
curl -fsS http://127.0.0.1:9100/health
```

健康检查返回 `{"status":"ok"}` 后，使用服务器地址加 `:9100` 打开初始化页面。启动失败时，使用 `docker compose logs --tail 100 coggrow` 查看日志。

### 从公开源码构建本地镜像

在需要自行构建时，可以使用同一份 Compose 和数据卷。克隆后在仓库根目录按上面的 `.env` 示例设置 `COGGROW_SETUP_CODE`，再构建和启动：

```sh
git clone https://github.com/sagehere/coggrow.git
cd coggrow
cp -n .env.example .env
# 编辑 .env，填写 COGGROW_SETUP_CODE 后再执行下面两行。
docker build -t coggrow:local .
COGGROW_IMAGE=coggrow:local docker compose up -d --pull never
```

如果使用 Dockge 管理本地构建的镜像，可将 `COGGROW_IMAGE=coggrow:local` 写入 Stack 的 `.env`，并在同一 Docker 主机先完成构建。

### 可选的 HTTPS 反向代理

局域网可以直接使用 `IP:端口`。如果宿主机已有 Caddy 或 Nginx Proxy Manager，将外部 HTTPS 请求转发到 Compose 暴露的端口，在 Stack 的 `.env` 里设置 `COGGROW_SECURE_COOKIE=1`，然后重新部署。下面是同一台主机上的 Caddy 示例，域名请换成实际域名。

```caddyfile
coggrow.example.com {
    reverse_proxy 127.0.0.1:9100
}
```

如果代理本身运行在独立 Docker 容器，使用该代理实际可访问的宿主机地址或共享网络目标。通过 HTTPS 或 `localhost` 可安装 PWA。

### 启动本地开发版本

安装 Node.js 24.12 或更新的 24.x 版本，在源码根目录运行 `npm start`，打开 [localhost:3000](http://localhost:3000)。从本机初始化时可留空部署口令。家长账号密码至少 10 位。

应用默认监听 `0.0.0.0:3000`，使用 `Asia/Shanghai` 计算当日日期和月龄。可通过 `PORT`、`DATA_DIR` 和 `TZ` 修改。使用非本机地址初始化时，先设置 `SETUP_CODE`。直接用 Node.js 运行时，SQLite 默认保存在 `data/coggrow.db`。

## 镜像版本与升级

推送到 `main` 或推送 `v*` 标签会启动 GitHub Actions。测试通过后，工作流把 AMD64 和 ARM64 产物合为一个镜像索引，发布到 GHCR，并验证两种架构。主分支发布 `latest` 和 `main`，每次构建也有 `sha-<完整提交 SHA>` 标签。

升级前先按下文备份数据库，再运行 `docker compose pull && docker compose up -d`，或在 Dockge 中更新该 Stack。若要锁定镜像，在 `.env` 中设置 `COGGROW_IMAGE=ghcr.io/sagehere/coggrow:<已发布的标签>`，然后重新部署。

## 阅读材料与模型

系统按服务器时区每天 0 点开始为每个档案备题。默认使用 Asia/Shanghai。句子理解、段落理解和因果推理每项最多准备 4 道，按当前年龄、年级和训练级别生成。应用重启后会补做当天因停机中断的备题，已成功的题量不会重复生成。备题需要模型生成和复核，启动时间是 0 点，完成时间取决于模型响应。

从今日训练或训练馆进入后，系统直接发放当天已备好且未见过的题目。日期切换时更新可领取的库存，已发原题仍可继续作答。库存用完时，可点「生成新题」，每次生成一道。独立复测和当前级别的库存分开，缺题时也可手动补。刷新和中断后可以继续原题。

使用 Compose 时填写 COGGROW_AI_BASE_URL、COGGROW_AI_MODEL、COGGROW_AI_KEY。直接启动时对应 AI_BASE_URL、AI_MODEL、AI_KEY。接口须为 HTTPS，可填 API 根地址（如 https://api.example.com/v1）或完整的 Chat Completions 地址。密钥只保留在服务端。模型接收年龄段、月龄、年级、题目规格和去除个人信息的情境标签。

生成后会自动检查篇幅、选项、原文依据，并再次让模型独立解题。家长可在「家长设置 → 阅读材料」查看和撤回已生成的题目。系统按孩子保留已发材料，重试同一题不扣额外次数。单个孩子每天最多生成 40 个候选，候选可能需要一次生成请求和一次复核请求。模型暂时不可用时，当天已备好且未发送的题仍可练习。储备用完后，可以手动生成或先练别项。

练习难度按模块记录。部分游戏首次先做 2～3 道定级题。日期跨年龄段后更新材料，已有账号、旧训练及未完成会话可继续打开。旧记录标记为第 1 版规则，新记录标记为第 2 版规则。升级前请按后面的说明备份数据库。

## 数据备份与回滚

- 本地运行时用 `node backup.js ./coggrow-backup.db` 生成一致性 SQLite 备份。输出路径须不存在，脚本默认读取项目下的 `data/coggrow.db`。
- 容器运行时用 `docker compose exec coggrow node backup.js /data/pre-upgrade.db`，再用 `docker compose cp coggrow:/data/pre-upgrade.db ./coggrow-backup.db` 下载备份。保留备份所对应的镜像标签。
- 恢复时先停应用，在空的数据目录或新数据卷放入备份并命名为 `coggrow.db`。使用容器时确认文件可由容器中的 node 用户读写，再以对应镜像启动并核对账号及训练记录。需要回滚升级时，旧镜像应与升级前的数据库快照配套使用。

## 家庭试用范围

18 个训练与活动模块包括基础注意力、视觉搜索、空间记忆、阅读、数学读题、轨道规划、规则切换、逻辑矩阵、汉诺塔、呼吸动画和离屏活动。起点任务、训练和独立复测的记录分开显示。阅读复测使用单独的题目规格，也会检查已见材料。训练级别与逐题记录用于家庭练习安排。阶段比对应结合家长观察和新的学习题。

策略参数属于试用配置。家庭试用、材料扩充、实际 Edge/移动设备兼容验证、真实模型联调是后续验收项。

运行 `npm test` 可验证核心规则和端到端 API 流程。

## 与 schulte-app 的关系

审查了旧项目的 `src/index.js`、`src/db.js`、`src/routes.js` 和学习训练页面。旧站的公开成绩入口、周任务模板、sql.js 持久化和学习会话 JSON 与新平台的私有认证、循环计划和逐题日志属于不同的数据结构。CogGrow 保留了舒尔特和「看原文、找条件、辨所求」的训练方式，独立使用新的数据库。项目包未包含既有家庭数据，正式迁移需提供旧数据库副本并核对字段及条数。

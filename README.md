# Free VPN Choose

一个用于浏览公开订阅节点、批量测速、筛选并按需要导出的本地工具。项目提供 Web 界面，也可打包为 Electron 桌面应用。

## 功能特性

- 聚合公开订阅源，自动解析并去重节点。
- 按国家、协议、关键字和来源筛选节点，支持排序、复制和批量选择。
- 使用 Mihomo 核心对 Google / Telegram / Cloudflare 三个目标做延迟测试，支持快速测速和精确测速。
- 测速后可自动清理三项均失败的节点，并持久化结果，避免保留大量不可用代理。
- 支持导入自定义订阅：链接、Base64、Clash YAML 或本地文本内容。
- 导出为原始链接、Base64 订阅或 Clash / Mihomo YAML；支持按当前筛选或选中节点导出。
- 提供 v2rayN 可直接使用的订阅地址，通过 token 授权外部客户端拉取当前节点订阅。
- 支持选择测速出口网卡（用于多网卡环境）。
- 提供 Web 开发模式与 Electron 桌面构建。

## 快速开始

### 环境要求

- Node.js 20+
- npm
- 可选：Mihomo 可执行文件（测速功能需要；正常安装依赖后通常会自动解析平台核心）

### 安装依赖

```bash
npm install
```

### 开发模式

```bash
npm run dev
```

默认地址：

- Web 页面：`http://127.0.0.1:5175/`
- 后端 API：`http://127.0.0.1:3100/`

开发模式下 Vite 页面会把 `/api` 请求转发到后端 API。端口被占用时可通过环境变量调整，见“配置说明”。

### 生产/仅后端启动

先构建前端：

```bash
npm run build
npm start
```

此时 Express 会同时提供静态页面与 API，默认访问 `http://127.0.0.1:3100/`。

### 桌面应用

```bash
npm run desktop        # 构建前端并启动 Electron 开发窗口
npm run desktop:pack   # 构建到桌面应用目录
npm run desktop:dist   # 构建 Windows 安装包
npm run test:desktop   # 桌面启动冒烟测试
```

## 配置说明

通过环境变量配置：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 后端监听地址。设为 `0.0.0.0` 可局域网访问。 |
| `PORT` | `3100` | 后端 API 端口。 |
| `WEB_PORT` | `5175` | 开发模式 Vite 端口。 |
| `CACHE_DIR` | 自动选择 | 订阅缓存目录。只读应用目录下运行时可显式指定可写目录。 |
| `MIHOMO_PATH` | 自动解析 | Mihomo 可执行文件路径。用于测速核心。 |
| `OPEN_SUBSCRIPTION_TOKEN` | 空 | 开放订阅接口 token。为空时接口禁用。 |
| `OPEN_SUBSCRIPTION_FORMAT` | `base64` | 开放订阅接口默认格式。 |
| `VPN_POOL_URL` | v2rayshare 订阅 | VPN 池订阅地址。设为 `0`/`off`/空可禁用。 |
| `VPN_POOL_NAME` | `VPN 池` | VPN 池显示名称。 |
| `VPN_POOL_CHECK_INTERVAL_MS` | `600000` | VPN 池定时检测间隔（毫秒，默认 10 分钟）。 |
| `VPN_POOL_AUTO_CLEAN` | `1` | 设为 `0` 关闭 VPN 池测速后自动清理。 |

示例：

```bash
# Windows PowerShell
$env:OPEN_SUBSCRIPTION_TOKEN="my-secret-token"
$env:OPEN_SUBSCRIPTION_FORMAT="base64"
npm start
```

## 使用说明

1. 打开页面后，节点会自动从内置公开订阅源加载；顶部状态区域可查看来源数、节点数和更新时间。
2. 在筛选区按国家、协议或关键字缩小范围；点击表头可排序；点击行或复选框可选择节点。
3. 点击“测试选中”或“测试筛选”启动测速。测速过程中可查看进度，也可停止。
4. 点击“导出”菜单可选择导出范围（全部/筛选/选中）与格式（原始链接、Base64、Clash YAML），也可复制结果到剪贴板。
5. 在“自定义订阅”区域可粘贴订阅链接或原始内容，添加后可独立刷新、测速、导出或删除。

## API 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/status` | 获取刷新、测速、来源与节点统计状态。 |
| `GET` | `/api/nodes?scope=active\|all\|custom` | 获取节点列表。 |
| `POST` | `/api/refresh` | 刷新订阅。body 可传 `{ "scope": "custom" }` 刷新自定义订阅。 |
| `GET` | `/api/subscriptions` | 获取自定义订阅列表。 |
| `POST` | `/api/subscriptions` | 添加自定义订阅。body: `{ "input": "...", "name": "..." }`。 |
| `DELETE` | `/api/subscriptions/:id` | 删除自定义订阅。 |
| `POST` | `/api/test` | 开始测速。body: `{ "scope", "ids", "target", "mode" }`。 |
| `POST` | `/api/test/stop` | 停止测速。 |
| `GET` | `/api/network` | 获取测速网卡信息。 |
| `POST` | `/api/network` | 设置测速出口网卡。body: `{ "interfaceName": "Ethernet" }`。 |
| `POST` | `/api/export` | 导出节点。body: `{ "format", "scope", "ids" }`，返回纯文本或 YAML。 |
| `POST` | `/api/cleanup-failed` | 从订阅源删除三项测速均失败的节点并持久化。body: `{ "scope" }`。 |
| `GET` | `/api/subscription-url` | 获取当前可直接用于 v2rayN 的完整订阅地址。 |
| `GET` | `/api/open/info` | 查询开放订阅接口是否启用及订阅地址。 |
| `GET` | `/api/subscription/:token` | v2rayN 订阅地址，无需参数，返回 Base64 分享链接。 |

### 开放订阅接口（v2rayN 订阅地址）

设置 `OPEN_SUBSCRIPTION_TOKEN` 后启用；未启用或 token 错误时返回 404。页面顶部“v2rayN 订阅地址”卡片会显示完整地址，可一键复制后直接添加到 v2rayN，无需任何参数。

```text
GET http://127.0.0.1:3100/api/subscription/YOUR_TOKEN
```

该地址默认返回 Base64 编码的节点分享链接，v2rayN 通过“从网址导入订阅”即可使用。可用参数：

- `format`：`base64`（默认）或 `links`；省略时使用 `OPEN_SUBSCRIPTION_FORMAT`。
- `scope`：`active`（默认）、`all`、`custom`。

兼容路径：`GET /api/open/subscription?token=YOUR_TOKEN`。

示例：

```bash
curl "http://127.0.0.1:3100/api/subscription/my-secret-token"
```

### 自动清理失败节点

页面操作栏提供“测速后自动清理失败”开关（开关状态保存在本地）。开启后，每次测速结束会自动删除三项测速目标（Google / Telegram / Cloudflare）均失败的节点，并把结果写回订阅缓存，刷新或重启后不会恢复。也可随时点击“保留可用”手动清理当前列表。

对应 API：

```bash
curl -X POST "http://127.0.0.1:3100/api/cleanup-failed" \
  -H "Content-Type: application/json" \
  -d "{\"scope\":\"active\"}"
```

### VPN 池

VPN 池是一个独立维护的节点池，默认订阅 `https://static.v2rayshare.net/2026/09/20260926.txt`，通过页面顶部的“VPN 池”卡片和筛选栏中的“VPN 池”标签独立查看。它采用闭环维护策略：

1. **导入时清洗**：拉取订阅后统一解码（Base64 / 链接 / Clash YAML）、校验协议与端口、按节点身份去重，只保留格式合法且唯一的节点。
2. **定时检测**：按 `VPN_POOL_CHECK_INTERVAL_MS`（默认 10 分钟）拉取最新订阅，并对池内节点执行快速测速（Google / Telegram / Cloudflare）。
3. **失败清理**：测速结束后自动删除三项均失败的节点，结果写入独立缓存，刷新或重启不会恢复；新订阅中补充进来的节点会继续进入下一轮检测。

最终池内只保留检测可用的代理。也可在 VPN 池卡片点击“更新池”手动拉取最新订阅。

对应 API：

```bash
curl http://127.0.0.1:3100/api/pool/status   # 查看池状态
curl -X POST http://127.0.0.1:3100/api/pool/refresh  # 手动更新池
curl "http://127.0.0.1:3100/api/nodes?scope=pool"    # 获取池内节点
```

## 测试

```bash
npm test
```

该命令会运行：

- `server/*.test.js`：后端与订阅解析测试。
- `npm --prefix web test`：前端 Playwright 冒烟测试。

前端单独测试：

```bash
npm --prefix web test
```

## 目录结构

```text
free-vpn-choose/
├── assets/              # 图标资源
├── desktop/             # Electron 入口
├── scripts/             # 图标生成与桌面测试脚本
├── server/              # Express API、订阅解析、测速、导出
├── web/                 # Vite 前端页面与 Playwright 测试
├── config.js            # 端口、缓存、开放订阅等配置
├── electron-builder.yml # 桌面打包配置
└── README.md
```

## 注意事项

- 本项目只做公开节点聚合、筛选、测速与格式转换，不保证任何节点的可用性、隐私性或安全性。
- 测速会把节点交给本地 Mihomo 核心访问测试目标；请确认你的网络环境与出口网卡选择符合预期。
- 开放订阅接口应仅在可信网络或反向代理保护下启用，token 不应提交到公开仓库。
- 使用第三方订阅和节点产生的风险由使用者自行承担。

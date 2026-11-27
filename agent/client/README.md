# 鸥赞智能体 · 独立客户端

用**独立 DSH_HOME** 运行「鸥赞智能体」，与全局 DeepSeek Harness 完全隔离。

## 隔离边界

| 项 | 全局 Desktop | 本客户端 |
| :--- | :--- | :--- |
| `DSH_HOME` | `%USERPROFILE%\.dsh` | `%USERPROFILE%\.dsh-ouzan` |
| profile | `desktop` | `ouzan` |
| 插件 | 全局插件 + 各模式 preset | 只有 `dsh-base`、`dsh-web-app`、`@local/dsh-ouzan-agent` |
| 会话历史 / 配置 | 全局 | 独立 |
| 凭据 | 全局 | 开发期复制了一份 |
| 进程与端口 | Desktop | 独立进程，默认 `59777` |

## 目录

```text
agent/client/
├── README.md          # 本文件
└── start-ouzan.ps1    # 启动脚本
```

客户端数据不放在仓库里，默认在 `%USERPROFILE%\.dsh-ouzan`：

```text
.dsh-ouzan/
├── .credentials.yaml        # 从全局复制（开发期复用登录态）
├── client.log               # 启动日志（含带 token 的 URL）
├── client.err.log
├── profiles/ouzan/          # 独立 profile
│   ├── package.json         # bundles: dsh-base / dsh-web-app / @local/dsh-ouzan-agent
│   ├── cordis.patch.yml     # 默认模型、权限、中文偏好
│   ├── cordis.yml
│   └── node_modules/@local/dsh-ouzan-agent → agent/ouzan-agent
└── storages/                # 独立会话与配置数据
```

## 启动

```powershell
./start-ouzan.ps1             # 启动并打开浏览器
./start-ouzan.ps1 -NoOpen     # 只启动，打印 URL
./start-ouzan.ps1 -Restart    # 先停旧实例再启动
./start-ouzan.ps1 -Port 60001 # 换端口
```

脚本会设置 `DSH_HOME`，用 `--profile ouzan --no-open --port 59777` 启动，从日志里取带 token 的
URL 并打开。停止：关掉占用该端口的进程，或用 `-Restart` 重启。

## 初始化（换机器时）

```powershell
$clientHome = Join-Path $env:USERPROFILE '.dsh-ouzan'
New-Item -ItemType Directory -Force $clientHome | Out-Null
Copy-Item "$env:DSH_HOME\.credentials.yaml" $clientHome -Force

$env:DSH_HOME = $clientHome
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE "$env:DSH_INSTALL_DIR\lib\bin.js" `
    --profile ouzan --from-default-profile web --dump-config
```

然后把 `profiles/ouzan/package.json` 改成：

```json
{
  "name": "dsh-profile-ouzan",
  "private": true,
  "dependencies": {
    "@local/dsh-ouzan-agent": "link:<仓库绝对路径>/agent/ouzan-agent"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@local/dsh-ouzan-agent"
      ]
    }
  }
}
```

在 `profiles/ouzan` 里执行 `pnpm install`，再按需补 `cordis.patch.yml`（默认模型、权限、中文偏好）。

## Key 策略

开发期 `.credentials.yaml` 从全局复制，复用同一登录态。打包客户端前必须清空：

```powershell
$env:DSH_HOME = Join-Path $env:USERPROFILE '.dsh-ouzan'
../scripts/clear-credentials.ps1 -Confirm
```

## 排错

**模式菜单里看不到「鸥赞智能体」**

UI 会隐藏 `broken` 的 preset。打开客户端后访问 `/api/agentPresets/list`（或看浏览器 Network），
如果 `ouzan` 条目里有 `broken` 字段，就是 preset 内某个插件的配置不合法。常见原因：

- `@deepseek-ai/dsh-tool-fs-search` 的 `sampleOverCapGlobResults` 是必填项；
- `@deepseek-ai/dsh-tool-todo` 的 `allowParallelInProgress` 是必填项。

对照 `standard` preset 的写法补齐 `config`，重启客户端即可。

**端口被占用 / 打不开**

```powershell
./start-ouzan.ps1 -Restart      # 先停旧实例
./start-ouzan.ps1 -Port 60001   # 换端口
```

**token 失效**

每次启动都会生成新 token，旧链接会 401。用 `./start-ouzan.ps1` 重新打开，或从
`%USERPROFILE%\.dsh-ouzan\client.log` 里取最新的 `dsh web: ...` 行。

## 与 Desktop 的关系

Desktop 的 `desktop` profile 里不再安装这个 bundle；只有本客户端加载「鸥赞智能体」。

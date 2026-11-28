# 鸥赞智能体（DeepSeek Harness 模式）

`agent/` 是「鸥赞智能体」模式的自包含工程目录：一个本地 DSH bundle，安装后会在模式选择器里出现
**鸥赞智能体**，它有自己的插件集，不加载全局 profile 里的其他模式插件。

## 快速开始（启动）

```powershell
# 开发版：直接用仓库里的脚本，profile 在 %USERPROFILE%\.dsh-ouzan
& "agent/client/start-ouzan.ps1"

# 打包安装后：从安装目录启动
& "$env:LOCALAPPDATA\OuzanClient\start-ouzan.ps1"

# 重启 / 换端口 / 只看地址不打开浏览器
& "$env:LOCALAPPDATA\OuzanClient\start-ouzan.ps1" -Restart
& "$env:LOCALAPPDATA\OuzanClient\start-ouzan.ps1" -Port 60001 -NoOpen
```

脚本会打印 `http://127.0.0.1:59777/?token=...`，浏览器打开后新建会话，选「鸥赞智能体」。
第一次使用前先完成安装（见下文「安装与依赖」）。

## 目录

```text
agent/
├── README.md                     # 本文件
├── ouzan-agent/                  # DSH bundle（安装目标）
│   ├── package.json              # dsh.bundle.patch 指向 cordis.patch.yml
│   ├── cordis.patch.yml          # 声明 preset `ouzan` 与 5 个流程插件
│   ├── icon.svg                  # bundle 与插件图标
│   ├── locale/                   # bundle 显示元数据（zh / en）
│   ├── docs/DETAIL.md            # 插件详情页文档
│   ├── shared/
│   │   ├── runtime.js            # 阶段常量、路径约定、统一报告 schema
│   │   ├── browser.js            # Playwright 单例会话、登录检测、采集
│   │   └── page-script.js        # 页面内提取脚本（自包含）
│   └── plugins/                  # 5 个独立插件，一个阶段一个
│       ├── collect/              # 采集（含浏览器控制）
│       ├── understand/           # 理解
│       ├── plan/                 # 规划
│       ├── generate/             # 生成
│       └── verify/               # 校验
├── client/                       # 独立客户端：启动脚本与隔离说明
│   ├── README.md
│   └── start-ouzan.ps1
└── scripts/clear-credentials.ps1 # 打包客户端前的 key 清理（默认只预览）
```

## 六阶段流水线

| 阶段 | 插件 | 工具 | 产物（`agent-runs/<offerId>/`） |
| :--- | :--- | :--- | :--- |
| 采集 | `ouzan-collect` | `ouzan_collect`、`ouzan_browser`、`ouzan_extract_script` | `01-collect.json` |
| 理解 | `ouzan-understand` | `ouzan_understand` | `02-understand.json` / `.md` |
| 参考分析 | `ouzan-reference` | `ouzan_reference` | `02b-reference.json` / `.md` + `references/` |
| 规划 | `ouzan-plan` | `ouzan_plan` | `03-plan.json` / `.md` |
| 生成 | `ouzan-generate` | `ouzan_generate` | `04-generate.json` / `.md` + `outputs/` |
| 校验 | `ouzan-verify` | `ouzan_verify` | `05-verify.md` |

各插件做本阶段的 I/O、事实校验与方法论注入；理解与规划的结构化产物由模型补全，生成阶段调用即梦画布 CLI。

## 采集怎么工作

`ouzan_collect` 默认自己启动本机 Chrome（Playwright），流程：

1. 用 `launchPersistentContext` 打开系统 Chrome，用户目录固定在客户端 `DSH_HOME/ouzan-browser`
   （独立客户端里是 `%USERPROFILE%\.dsh-ouzan\ouzan-browser`）。
2. 加载 `https://detail.1688.com/offer/<offerId>.html`。
3. 如果页面进入登录/滑块/验证码（`_____tmd_____/punish`、登录页或验证标题），插件调用
   `ctx.userQuestions.ask`，Harness 弹出**人工确认框**并暂停：用户在浏览器里完成登录，回到对话点
   「已登录，继续」，插件会重新加载商品页；点「取消采集」则保留浏览器与登录态，稍后再试。
4. 页面就绪后执行 `shared/page-script.js` 的提取脚本，读出标题、主图、SKU 价格库存、重量、
   包装尺寸与类目，归一化后写入 `01-collect.json`。
5. **浏览器复用**：同一进程内后续采集复用同一个 context（已登录状态），不会重复启动。用户关闭
   浏览器窗口后 context 结束，下次采集会重新启动，但 `$DSH_HOME/ouzan-browser` 里的 Cookie 仍在。
6. 需要主动收工时调用 `ouzan_browser { action: "close" }`；`action: "status"` 查看是否在运行。

产物目录：默认是**当前会话工作区**下的 `agent-runs/<offerId>/`，不是客户端启动目录。
工具会从 `ctx.workingDirectory.get(session)` 取会话目录；模型也可以显式传 `runDir` 覆盖。
五个阶段都遵循同一规则。

## 生成阶段

- **俄语文案**：由当前会话的 DSH 模型写进 `03-plan.json` 的 `copyRu`，不调用任何外部文案 API。
- **图片**：调用即梦画布 CLI（`dreamina-canvas`），以 1688 商品主图做图生图，Ozon 参考以 `styleSummary` 文字注入。
- **确认门禁**：`ouzan_generate` 默认只返回提示词预览，不消耗积分；用户确认后传 `confirmed: true` 才真正生成。
- **重试上限**：同一镜头累计 2 次后返回 `blocked`，由用户决定换参考图 / 换方向 / 人工修图。

## 安装与依赖

必装：

| 依赖 | 用途 | 说明 |
| :--- | :--- | :--- |
| DeepSeek Harness 桌面版 | 提供 Electron 运行时与 CLI | 分发包不内置，目标机必须已安装 |
| Google Chrome | 采集 1688、抓 Ozon 参考图 | 插件用 `launchPersistentContext` 驱动系统 Chrome |
| 即梦画布 CLI `dreamina-canvas` | 生图 | 分发包已内置 `bin/dreamina-canvas.exe`；也可单独安装 |

内置、无需另装：

- `playwright-core`：在 `lib/playwright-core`，插件优先从这里加载；
- 不需要任何 LLM / 图像 API Key，没有 `.env` 依赖。

安装步骤：

1. 解压分发包（或运行 `ouzan-client-setup.exe`）；
2. 运行 `install.ps1`，把 profile 装到 `%USERPROFILE%\.dsh-ouzan\profiles\ouzan`；
3. 把 `.credentials.yaml` 放进 `%USERPROFILE%\.dsh-ouzan`（开发期复用；分发前清空）；
4. 设置 `DSH_NODE_EXECUTABLE` 与 `DSH_INSTALL_DIR`（指向本机 DSH）；
5. 运行 `start-ouzan.ps1`，浏览器打开 `http://127.0.0.1:59777/?token=...`；
6. 新建会话选「鸥赞智能体」；
7. 首次生图前，在目标机执行 `dreamina-canvas auth login` 完成即梦授权。

## Ozon 参考分析

采集之后、规划之前，用 `ouzan_reference` 打开用户提供的 Ozon 商品链接：

- 提取并下载套图到 `references/`，写入 `02b-reference.json` / `.md`；
- 模型逐张看图后把 `styleSummary`（构图、配色、文案层级、尺寸标注、套图组织）填进去；
- 规划按它组织镜头，生成阶段把它注入图像提示词。

参考商品的事实不能当作测试商品的事实。

其他入口：
- `jsonPath`：直接导入采集器导出的 JSON，不启动浏览器。
- `pageData`：把外部浏览器（例如 Playwright MCP）执行 `ouzan_extract_script` 产物后的 JSON 传进来。
- 浏览器启动失败时，若已有 `01-collect.json` 会回退使用并在结果里标注来源。

依赖与配置：
- 需要系统 Chrome；`playwright-core` 自动从全局 `@playwright/mcp` 解析，也可用
  `OUZAN_PLAYWRIGHT_CORE` 指向其安装目录。
- `OUZAN_BROWSER_PROFILE` 覆盖浏览器用户目录；`OUZAN_BROWSER_HEADLESS=1` 无头运行；
  `OUZAN_BROWSER_CHANNEL` 覆盖浏览器通道（默认 `chrome`）。
- 采集工具的超时是 10 分钟，足够完成一次手动登录。

## 运行方式

### 独立客户端（当前形态）

`agent/client/` 用独立 `DSH_HOME`（`%USERPROFILE%\.dsh-ouzan`）和独立 profile `ouzan` 启动，
与全局 Desktop 完全隔离：

```powershell
cd agent/client
./start-ouzan.ps1
```

启动后浏览器会打开 `http://127.0.0.1:59777/?token=...`，在模式选择器里选「鸥赞智能体」。
隔离边界、端口、初始化步骤见 [client/README.md](client/README.md)。

### 装进现有 profile（仅调试）

```text
plugin_manager action=install_bundle target=<此目录>/ouzan-agent
```

安装后新建会话选「鸥赞智能体」。这种形态只隔离插件作用域，Host、数据目录和进程仍与全局共用；
验证完建议卸载。

### 已验证

- 独立客户端在 `59777` 启动，根路径返回 200；`/api/agentPresets/list` 中 `ouzan` 没有 `broken`
  字段，模式菜单出现「鸥赞智能体」。
- `desktop` profile 已卸载该 bundle，`package.json` 恢复为原来的 bundles 列表。
- 5 个插件的 subpath 可从 profile 解析；所有工具的 schema 用 `@deepseek-ai/dsh-tools` 的
  `assertObjectJsonSchema` / `assertSupportedJsonSchema` 校验通过。
- 五阶段链路用临时夹具跑通：采集 → 理解 → 规划 → 生成 → 校验，`verify` 在缺产物时正确 `blocked`、
  在 `ruCopy` 含中文时正确 warning。
- 浏览器链路已实测：`playwright-core` 成功加载并启动系统 Chrome 156；访问未登录的 1688 商品页时
  检测到 punish 页并触发登录确认回调；选择取消返回 `cancelled`，选择继续后重新导航，仍被重定向到
  `login.taobao.com` 时返回 `blocked`（未真实登录，符合预期）。
- 采集落盘已实测：`pageData` 导入后归一化写入 `01-collect.json`；http 图片被拒、`300x200x100mm`
  正确换算为 `30x20x10 cm`、字符串价格/库存转数字；offerId 不匹配时 `blocked`。
- 尚未验证：登录后完整采集一个真实商品。

## 与全局 Harness 的隔离

独立客户端有两层隔离：

- **插件层**：`ouzan` profile 的 `dsh.profile.bundles` 只有 `dsh-base`、`dsh-web-app` 和
  `@local/dsh-ouzan-agent`，全局 Desktop 的插件（宠物、任务板、全局 MCP 等）不会进入。
- **运行层**：独立 `DSH_HOME`、独立 profile、独立会话历史、独立进程与端口，与 Desktop 互不影响。

## API Key 策略

- **当前（开发期）**：客户端的 `.dsh-ouzan/.credentials.yaml` 是从全局 `$DSH_HOME` 复制过来的，
  复用同一登录态；bundle 本身不写死任何 provider / key。
- **打包为客户端前**：清空客户端凭据，否则会把开发者的登录态一起发出去：

  ```powershell
  $env:DSH_HOME = Join-Path $env:USERPROFILE '.dsh-ouzan'
  agent/scripts/clear-credentials.ps1 -Confirm
  ```

  打包物中不得包含 `.credentials.yaml`、`.env`、以及任何 `sk-` 前缀的字符串。
  客户端首次启动应引导用户自行登录或填入自己的 key。

## 后续补充点

1. `collect`：补详情 HTML（desc API 在无 Cookie 下返回空，需在页面内取或带登录态请求）。
2. `collect`：把 1688 新版 React 页面（`window.context`）的 SKU 轴与规格图补全。
3. `understand`：接入商品理解模型，产出结构化理解卡（品类、卖点、目标人群、Ozon 关键词）。
4. `plan`：按 Ozon 类目套图规范生成镜头清单（主图、场景、细节、尺寸、包装、多 SKU）。
5. `generate`：对接生图 API，把 `imageJobs` 真正渲染成图片。
6. `verify`：补俄语拼写、文案合规、图片尺寸/比例、SKU 覆盖率的自动检查。

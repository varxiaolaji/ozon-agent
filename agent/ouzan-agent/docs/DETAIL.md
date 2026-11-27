# 鸥赞智能体

一个面向 **TECH-001** 的 DeepSeek Harness agent preset：把 1688 商品素材加工成 Ozon 俄语商品套图。

## 五阶段

| 阶段 | 插件 | 工具 | 产物 |
| :--- | :--- | :--- | :--- |
| 采集 | `ouzan-collect` | `ouzan_collect` / `ouzan_browser` / `ouzan_extract_script` | `agent-runs/<offerId>/01-collect.json` |
| 理解 | `ouzan-understand` | `ouzan_understand` | `agent-runs/<offerId>/02-understand.md` |
| 规划 | `ouzan-plan` | `ouzan_plan` | `agent-runs/<offerId>/03-plan.md` |
| 生成 | `ouzan-generate` | `ouzan_generate` | `agent-runs/<offerId>/04-generate.md` |
| 校验 | `ouzan-verify` | `ouzan_verify` | `agent-runs/<offerId>/05-verify.md` |

每个阶段是独立的 Cordis 插件，各自注入本阶段的方法论（system prompt section）并注册工具。
工具负责读取上游产物、检查证据缺口、给出本阶段骨架；内容由模型生成，跨阶段交接以工作区文件为准。

## 采集

`ouzan_collect` 会自己启动本机 Chrome（Playwright persistent context），加载商品页：

- 已有登录态：直接采集。
- 遇到登录/滑块/验证码：Harness 弹出人工确认框，用户在浏览器完成验证后点「已登录，继续」，
  插件重新加载页面并采集；点「取消采集」则保留浏览器与登录态。
- 同一进程内后续商品复用同一个浏览器会话；用户关闭窗口后下次重新启动，Cookie 保留在
  `$DSH_HOME/ouzan-browser`。

可选入口：`jsonPath` 导入采集器导出的 JSON；`pageData` 导入外部浏览器执行 `ouzan_extract_script`
产物后的 JSON。`ouzan_browser` 用于查看或关闭浏览器。

## 当前版本的限制

- **骨架阶段**：`ouzan_generate` 只产出 `imageJobs` 任务骨架，不调用任何生图 API，也不下载图片。
- 详情 HTML（desc）尚未接入：无登录态时 alibaba desc 接口返回空；后续需要在页面上下文或带
  登录态请求。
- 1688 新版 React 页面的 SKU 轴与规格图只做了基础解析，复杂模板还需要补。
- 单位判断是保守的启发式：发现尺寸轴 > 1000 会提示「疑似毫米当成厘米」，但不会自动换算。
- 需要系统 Chrome；`playwright-core` 从全局 `@playwright/mcp` 解析，也可用
  `OUZAN_PLAYWRIGHT_CORE` 指定。

## 凭据

本 bundle 不包含任何 provider、模型或 API key 配置，运行时复用所在 DSH profile 的登录态与
`$DSH_HOME/.env`。打包为独立客户端前必须清空本机凭据，见仓库根目录 `agent/README.md`。

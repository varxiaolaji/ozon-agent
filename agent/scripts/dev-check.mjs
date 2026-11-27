/**
 * 鸥赞智能体开发自检。
 *
 * 直接验证插件是否可加载、工具 schema 是否合法、五阶段能否串起来，
 * 不需要打开 DSH 界面，也不需要模型参与。
 *
 * 用法（必须在运行中的 DSH 环境里执行，因为它要解析 asar 内的 dsh-tools）：
 *
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   Start-Process -FilePath $env:DSH_NODE_EXECUTABLE -ArgumentList 'agent/scripts/dev-check.mjs' -NoNewWindow -Wait
 *
 * 加 --browser 会额外启动一次无头 Chrome，验证 playwright-core 可用（不访问 1688）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const stages = ['collect', 'understand', 'reference', 'plan', 'generate', 'verify'];
const withBrowser = process.argv.includes('--browser');
const profile = process.env.DSH_PROFILE_DIR || path.join(process.env.DSH_HOME || '', 'profiles', process.env.DSH_PROFILE || 'desktop');
const install = process.env.DSH_INSTALL_DIR;

const failures = [];
function check(label, ok, detail) {
  if (ok) console.log(`PASS  ${label}${detail ? ' — ' + detail : ''}`);
  else {
    console.log(`FAIL  ${label}${detail ? ' — ' + detail : ''}`);
    failures.push(label);
  }
}

async function loadTools() {
  if (!install) throw new Error('DSH_INSTALL_DIR 未设置：请在 DSH 运行环境里执行本脚本');
  const pkg = require.resolve('@deepseek-ai/dsh-tools/package.json', { paths: [install] });
  return import(pathToFileURL(path.join(path.dirname(pkg), 'lib/index.js')).href);
}

async function main() {
  console.log(`profile: ${profile}`);
  console.log(`install: ${install || '(未设置)'}`);
  const tools = await loadTools();

  const defs = [];
  const ctx = {
    effect(fn) { return fn(); },
    systemPrompt: { section() { return () => {}; } },
    tools: { register(def) { defs.push(def); return () => {}; } },
    userQuestions: { async ask() { return { answers: [] }; } },
  };

  for (const stage of stages) {
    const spec = `@local/dsh-ouzan-agent/${stage}`;
    let resolved;
    try {
      resolved = require.resolve(spec, { paths: [profile] });
    } catch (error) {
      check(`${stage} 解析`, false, `${spec} 未安装到当前 profile`);
      continue;
    }
    try {
      const mod = await import(pathToFileURL(resolved).href);
      if (typeof mod.apply !== 'function') throw new Error('缺少 apply 导出');
      mod.apply(ctx);
      check(`${stage} 插件加载`, true, path.basename(path.dirname(resolved)));
    } catch (error) {
      check(`${stage} 插件加载`, false, error.message);
    }
  }

  for (const def of defs) {
    try {
      tools.assertObjectJsonSchema(def.parameters);
      tools.assertSupportedJsonSchema(def.output.schema);
      check(`工具 ${def.name} schema`, true, def.timeoutMs ? `timeoutMs=${def.timeoutMs}` : '');
    } catch (error) {
      check(`工具 ${def.name} schema`, false, error.message);
    }
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ouzan-dev-'));
  const offerId = '123456789';
  const dir = path.join(root, 'agent-runs', offerId);
  fs.mkdirSync(dir, { recursive: true });
  const offerUrl = `https://detail.1688.com/offer/${offerId}.html`;
  const collect = defs.find((def) => def.name === 'ouzan_collect');
  const call = async (name, args) => {
    const def = defs.find((item) => item.name === name);
    if (!def) throw new Error(`${name} 未注册`);
    const value = await def.execute(args, {});
    const violations = tools.validateJsonSchemaValue(def.output.schema, value, '');
    if (violations.length) throw new Error(`${name} 输出不符合 schema: ${JSON.stringify(violations)}`);
    return value;
  };

  try {
    const collected = await call('ouzan_collect', {
      offerUrl,
      runDir: dir,
      pageData: JSON.stringify({
        offerId,
        productName: '便携收纳盒',
        priceMinCny: 8.5,
        priceMaxCny: 14.9,
        images: ['https://cbu01.alicdn.com/a.jpg'],
        detailImages: ['https://cbu01.alicdn.com/b.jpg', 'https://cbu01.alicdn.com/c.jpg', 'https://cbu01.alicdn.com/d.jpg'],
        packageSize: '30*20*10 cm',
        weight_g: 420,
        skuList: [{ name: '白色', specDesc: '颜色: 白色', purchasePrice: 8.5, stock: 100, _skuId: '1' }],
      }),
    });
    check('采集落盘', collected.status === 'ready', collected.summary.slice(0, 80));

    fs.writeFileSync(path.join(dir, '02-understand.md'), '# 理解卡\n卖点：耐用\n人群：学生\n场景：桌面\n关键词：органайзер\n尺寸：30cm\nSKU：白色\n');
    fs.writeFileSync(path.join(dir, '03-plan.md'), '# 规划\n主图 1:1\n场景图 3:4\n细节图\n尺寸图\n包装图\nSKU 对比\n');
    fs.writeFileSync(path.join(dir, '04-generate.md'), '# 生成\nprompt: white organizer box\nruCopy: Отличный выбор\n');
    fs.writeFileSync(path.join(dir, '05-verify.md'), '# 校验\n');

    for (const [name, args] of [
      ['ouzan_understand', { offerUrl, runDir: dir }],
      ['ouzan_plan', { offerUrl, runDir: dir }],
      ['ouzan_generate', { offerUrl, runDir: dir, dryRun: true }],
      ['ouzan_verify', { offerUrl, runDir: dir }],
    ]) {
      const value = await call(name, args);
      check(name, value.status !== 'blocked', `${value.status}，findings=${value.findings.length}`);
    }
  } catch (error) {
    check('五阶段链路', false, error.message);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  if (withBrowser) {
    try {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const browser = await import(pathToFileURL(path.join(here, '..', 'ouzan-agent', 'shared', 'browser.js')).href);
      const core = browser.loadPlaywrightCore();
      const chrome = await core.chromium.launch({ channel: 'chrome', headless: true });
      check('playwright-core + Chrome', true, chrome.version());
      await chrome.close();
    } catch (error) {
      check('playwright-core + Chrome', false, error.message);
    }
  }

  console.log('');
  if (failures.length) {
    console.log(`FAILED: ${failures.length} 项`);
    process.exit(1);
  }
  console.log('ALL PASS');
}

main().catch((error) => {
  console.error('dev-check 崩溃:', error);
  process.exit(1);
});

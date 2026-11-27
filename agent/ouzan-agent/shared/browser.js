import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { PAGE_SCRIPT } from './page-script.js';

/**
 * 单例浏览器会话。
 *
 * 采集反复使用同一个 persistent context：登录一次，后续商品直接复用。
 * 用户关闭窗口后 context 结束，下次重新启动，但 userDataDir 里的 Cookie 还在。
 */
let session = null;
let queue = Promise.resolve();

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function browserProfileDir() {
  return process.env.OUZAN_BROWSER_PROFILE || path.join(dshHome(), 'ouzan-browser');
}

/** 解析 playwright-core：显式环境变量 → 插件自身 → profile → 全局 @playwright/mcp。 */
export function loadPlaywrightCore() {
  const tried = [];
  const bases = [];
  if (process.env.OUZAN_PLAYWRIGHT_CORE) bases.push(process.env.OUZAN_PLAYWRIGHT_CORE);
  bases.push(fileURLToPath(new URL('../lib/playwright-core', import.meta.url)));
  bases.push(path.join(dshHome(), 'profiles', process.env.DSH_PROFILE || 'desktop'));
  bases.push(path.join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs', 'node_modules', '@playwright', 'mcp'));
  bases.push(path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@playwright', 'mcp'));

  for (const base of bases) {
    if (!base) continue;
    const anchor = base.endsWith('.js') ? base : path.join(base, 'noop.js');
    try {
      const req = createRequire(anchor);
      const resolved = req.resolve('playwright-core');
      tried.push(resolved);
      return req('playwright-core');
    } catch (error) {
      tried.push(`${anchor}: ${error.code || error.message}`);
    }
  }
  try {
    const req = createRequire(import.meta.url);
    return req('playwright-core');
  } catch (error) {
    tried.push(`plugin self: ${error.code || error.message}`);
  }
  throw new Error(
    '找不到 playwright-core。请安装 @playwright/mcp（全局 npm），或设置环境变量 OUZAN_PLAYWRIGHT_CORE 指向 playwright-core 的安装目录。尝试过：'
    + tried.join(' | '),
  );
}

function launchOptions() {
  const profile = browserProfileDir();
  mkdirSync(profile, { recursive: true });
  return {
    profile,
    options: {
      channel: process.env.OUZAN_BROWSER_CHANNEL || 'chrome',
      headless: process.env.OUZAN_BROWSER_HEADLESS === '1',
      viewport: null,
      acceptDownloads: false,
      timeout: 90000,
      args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
    },
  };
}

async function ensureContext() {
  if (session && session.context) {
    try {
      session.context.pages();
      return session.context;
    } catch (_) {
      session = null;
    }
  }
  const { chromium } = loadPlaywrightCore();
  const { profile, options } = launchOptions();
  const context = await chromium.launchPersistentContext(profile, options);
  const current = { context, profile };
  session = current;
  context.on('close', () => {
    if (session === current) session = null;
  });
  return context;
}

async function currentPage(context) {
  const pages = context.pages();
  const alive = pages.find((page) => !page.isClosed());
  return alive || context.newPage();
}

/** 按主机名复用标签页：1688 与 Ozon 各用各的，互不覆盖。 */
async function pageForHost(context, host) {
  const pages = context.pages().filter((page) => !page.isClosed());
  const matched = pages.find((page) => {
    try {
      return new URL(page.url()).hostname === host;
    } catch (_) {
      return false;
    }
  });
  return matched || context.newPage();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pageState(page) {
  try {
    return await page.evaluate(() => ({
      href: location.href,
      title: document.title || '',
      ready: document.readyState,
      hasData: !!(window.__INIT_DATA || window.__INIT_DATA__ || window.globalData || window.context),
    }));
  } catch (_) {
    return null;
  }
}

function looksBlocked(state) {
  if (!state) return false;
  const href = String(state.href || '');
  const title = String(state.title || '');
  if (/_____tmd_____|punish|login\.1688\.com|login\.taobao\.com|passport/i.test(href)) return true;
  return /验证码|安全验证|请登录|登录后|滑块/.test(title);
}

async function navigate(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  const start = Date.now();
  let state = await pageState(page);
  while (Date.now() - start < 20000) {
    state = await pageState(page);
    if (!state) return { state: null, blocked: true };
    if (looksBlocked(state)) return { state, blocked: true };
    if (state.hasData && state.ready === 'complete') return { state, blocked: false };
    await sleep(400);
  }
  return { state, blocked: false };
}

async function extract(page) {
  const expression = `(${PAGE_SCRIPT})()`;
  return page.evaluate(expression);
}

/**
 * 采集一个商品页。`askLogin` 在检测到验证/登录页时调用，返回 { proceed }。
 * @returns {{status: 'ok', data: object} | {status: 'cancelled'|'blocked'|'failed', detail: object}}
 */
export async function collectWithBrowser(url, askLogin) {
  const run = async () => {
    const context = await ensureContext();
    const page = await pageForHost(context, 'detail.1688.com');
    const first = await navigate(page, url);
    if (first.blocked) {
      const decision = await askLogin({ pageUrl: first.state && first.state.href, title: first.state && first.state.title });
      if (!decision || !decision.proceed) {
        return { status: 'cancelled', detail: { pageUrl: first.state && first.state.href, title: first.state && first.state.title } };
      }
      const second = await navigate(page, url);
      if (second.blocked) {
        return { status: 'blocked', detail: { pageUrl: second.state && second.state.href, title: second.state && second.state.title } };
      }
    }
    const data = await extract(page);
    if (!data || data.error === 'not_detail_page') {
      const state = await pageState(page);
      return { status: 'blocked', detail: { pageUrl: state && state.href, title: state && state.title, reason: data && data.error } };
    }
    return { status: 'ok', data };
  };

  const operation = queue.then(run, run);
  queue = operation.then(() => {}, () => {});
  return operation;
}

/** 状态：供工具报告当前浏览器是否还活着。 */
export async function browserStatus() {
  if (!session || !session.context) return { running: false, profile: browserProfileDir() };
  try {
    const pages = session.context.pages();
    return { running: true, profile: session.profile, pages: pages.length };
  } catch (_) {
    session = null;
    return { running: false, profile: browserProfileDir() };
  }
}

/**
 * 打开任意页面并返回 Page（用于 Ozon 参考分析等非 1688 场景）。
 * `askLogin` 在检测到验证/登录页时调用，返回 { proceed }。
 */
export async function openBrowserPage(url, askLogin) {
  const context = await ensureContext();
  const host = (() => { try { return new URL(url).hostname; } catch (_) { return ''; } })();
  const page = await pageForHost(context, host);
  const go = async () => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await sleep(2500);
    return pageState(page);
  };
  let state = await go();
  if (looksBlocked(state)) {
    const decision = await askLogin({ pageUrl: state && state.href, title: state && state.title });
    if (!decision || !decision.proceed) return { status: 'cancelled', page, detail: state };
    state = await go();
    if (looksBlocked(state)) return { status: 'blocked', page, detail: state };
  }
  return { status: 'ok', page, detail: state };
}

/** 主动关闭浏览器（用户要求收工时）。 */
export async function closeBrowser() {
  if (!session || !session.context) return { closed: false };
  const context = session.context;
  session = null;
  try {
    await context.close();
  } catch (_) {}
  return { closed: true };
}

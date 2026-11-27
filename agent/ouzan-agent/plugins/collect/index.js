import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PAGE_SCRIPT } from '../../shared/page-script.js';
import { collectWithBrowser, browserStatus, closeBrowser, browserProfileDir } from '../../shared/browser.js';
import {
  STAGE_FILES,
  REPORT_SCHEMA,
  renderReport,
  offerIdFromUrl,
  resolveRunDir,
  sessionBaseDir,
  readJson,
  isEmpty,
  report,
} from '../../shared/runtime.js';

export const name = 'ouzan-collect';

export const inject = ['tools', 'systemPrompt', 'userQuestions', 'workingDirectory'];

const GUIDE = `## 采集阶段

目标：拿到一份可核对的 1688 商品素材，落盘到 \`agent-runs/<offerId>/01-collect.json\`。

默认方式：调用 \`ouzan_collect\` 并传商品链接。插件会自己启动本机 Chrome（Playwright），加载商品页：
- 如果已有登录态，直接采集；
- 如果停在登录/滑块页，Harness 会弹出确认框，用户在浏览器里完成验证后点「已登录，继续」，采集继续；
- 浏览器窗口会一直保留，后续商品复用同一个登录态，直到用户关闭窗口或调用 \`ouzan_browser\` 关闭。

采集完成后 \`ouzan_collect\` 会写盘并返回缺口清单。校验不通过时，先让用户补齐或重新采集，不要把缺失字段带进理解阶段。

注意：不要绕过平台验证。遇到登录、滑块或验证码，让用户在弹出的浏览器里手动完成；插件不做任何自动化绕过。`;

function text(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeImage(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    const host = url.hostname;
    const allowed = host === 'itemcdn.tmall.com' || host === 'cbu01.alicdn.com' || host.endsWith('.alicdn.com');
    if (!allowed) return '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch (_) {
    return '';
  }
}

function uniqueImages(value, limit) {
  const list = Array.isArray(value) ? value : (value == null ? [] : [value]);
  const out = [];
  for (const item of list) {
    const url = safeImage(item);
    if (url && !out.includes(url)) out.push(url);
    if (out.length >= limit) break;
  }
  return out;
}

function parseDimensions(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    const normalized = value.toLowerCase().replace(/×/g, 'x');
    const unit = /mm/.test(normalized) ? 10 : 1;
    const numbers = normalized.match(/\d+(?:\.\d+)?/g);
    if (!numbers || numbers.length < 3) return null;
    return canonical(numbers[0] / unit, numbers[1] / unit, numbers[2] / unit);
  }
  if (typeof value !== 'object') return null;
  const unit = value.unit === 'mm' ? 10 : 1;
  if (value.length_cm != null || value.width_cm != null || value.height_cm != null) {
    return canonical(value.length_cm, value.width_cm, value.height_cm);
  }
  if (value.length_mm != null || value.width_mm != null || value.height_mm != null) {
    return canonical(value.length_mm / 10, value.width_mm / 10, value.height_mm / 10);
  }
  if (value.length != null || value.width != null || value.height != null) {
    return canonical(value.length / unit, value.width / unit, value.height / unit);
  }
  return null;
}

function canonical(length, width, height) {
  const axes = [length, width, height].map(Number);
  if (!axes.every((axis) => Number.isFinite(axis) && axis > 0 && axis <= 100000)) return null;
  return { length_cm: axes[0], width_cm: axes[1], height_cm: axes[2], unit: 'cm' };
}

function normalizeSku(input, index) {
  const source = input && typeof input === 'object' ? input : {};
  const sku = {
    name: text(source.name || source.specDesc || `SKU-${index + 1}`, 128),
    specDesc: text(source.specDesc || source.name || '', 500),
  };
  const price = Number(source.purchasePrice);
  if (Number.isFinite(price) && price > 0) sku.purchasePrice = price;
  const stock = Number(source.stock);
  if (Number.isSafeInteger(stock) && stock >= 0) sku.stock = Math.min(stock, 1000000000);
  const specId = text(source.specId, 64);
  const skuId = text(source._skuId || source.skuId, 64);
  if (specId) sku.specId = specId;
  if (skuId) sku._skuId = skuId;
  const weight = Number(source._weight_g);
  if (Number.isFinite(weight) && weight > 0) sku._weight_g = Math.round(weight);
  const dimensions = parseDimensions(source._dimensions) || parseDimensions(source.packageSize);
  if (dimensions) sku._dimensions = dimensions;
  const packageSize = text(source.packageSize, 200);
  if (packageSize) sku.packageSize = packageSize;
  const image = safeImage(source._skuImage || source.imageUrl);
  if (image) sku._skuImage = image;
  return sku;
}

function normalizePayload(raw, offerId) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const skuList = (Array.isArray(input.skuList) ? input.skuList : []).slice(0, 500).map(normalizeSku);
  const prices = skuList.map((sku) => sku.purchasePrice).filter((price) => typeof price === 'number' && price > 0);
  const dimensions = parseDimensions(input.packageDimensions) || parseDimensions(input.packageSize);
  const weight = Number(input.weight_g);
  const category = input.sourceCategory && typeof input.sourceCategory === 'object'
    ? {
        ...(input.sourceCategory.categoryId ? { categoryId: input.sourceCategory.categoryId } : {}),
        ...(text(input.sourceCategory.categoryName, 120) ? { categoryName: text(input.sourceCategory.categoryName, 120) } : {}),
      }
    : null;

  const product = {
    offerId,
    sourcePlatform: '1688',
    sourceUrl: `https://detail.1688.com/offer/${offerId}.html`,
    collectedAt: new Date().toISOString(),
    productName: text(input.productName || input.title, 200),
    priceMinCny: prices.length ? Math.min(...prices) : null,
    priceMaxCny: prices.length ? Math.max(...prices) : null,
    images: uniqueImages(input.images, 20),
    detailImages: uniqueImages(input.detailImages, 30),
    skuList,
    description: text(input.description, 20000),
  };
  if (category && Object.keys(category).length) product.sourceCategory = category;
  if (Number.isFinite(weight) && weight > 0) product.weight_g = Math.round(weight);
  const packageSize = text(input.packageSize, 200) || (dimensions ? `${dimensions.length_cm}*${dimensions.width_cm}*${dimensions.height_cm} cm` : '');
  if (packageSize) product.packageSize = packageSize;
  if (dimensions) product.packageDimensions = dimensions;

  const evidence = {};
  if (text(input.descSource, 64)) evidence.descSource = text(input.descSource, 64);
  if (typeof input.detailHtml === 'string' && input.detailHtml) evidence.detailHtml = input.detailHtml.slice(0, 100000);
  if (Object.keys(evidence).length) product.rawEvidence = evidence;
  return product;
}

function inspect(data) {
  const findings = [];
  const skuList = Array.isArray(data.skuList) ? data.skuList : [];
  const images = Array.isArray(data.images) ? data.images : [];
  const detailImages = Array.isArray(data.detailImages) ? data.detailImages : [];

  if (isEmpty(data.productName)) findings.push('标题为空：无法据此生成俄语商品名。');
  if (images.length === 0) findings.push('主图为空：套图缺少首要参考。');
  if (skuList.length === 0) findings.push('SKU 列表为空：规格、价格与库存无法核对。');

  const priced = skuList.filter((sku) => typeof sku.purchasePrice === 'number' && sku.purchasePrice > 0).length;
  if (skuList.length > 0 && priced < skuList.length) findings.push(`有 ${skuList.length - priced} 个 SKU 缺采购价。`);
  const stocked = skuList.filter((sku) => typeof sku.stock === 'number').length;
  if (skuList.length > 0 && stocked < skuList.length) findings.push(`有 ${skuList.length - stocked} 个 SKU 缺库存字段。`);

  if (detailImages.length < 3) findings.push(`详情图仅 ${detailImages.length} 张：细节与场景素材可能不足。`);
  if (!(Number(data.weight_g) > 0)) findings.push('缺少重量（weight_g）。');
  if (isEmpty(data.packageDimensions) && isEmpty(data.packageSize)) {
    findings.push('缺少包装尺寸（packageDimensions / packageSize）。');
  }
  const dims = data.packageDimensions || {};
  const axes = [dims.length_cm, dims.width_cm, dims.height_cm].map(Number).filter((value) => Number.isFinite(value));
  if (axes.some((value) => value > 1000)) {
    findings.push('包装尺寸数值疑似把毫米当成了厘米（存在 > 1000 的轴长），使用前请核对单位。');
  }

  return { findings, images: images.length, detailImages: detailImages.length, skus: skuList.length };
}

function parsePageData(value) {
  if (value && typeof value === 'object') return value;
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)); } catch (_) {}
    }
    return null;
  }
}

async function askLogin(ctx, exec, info) {
  const where = info.title || info.pageUrl || '未知页面';
  const answer = await ctx.userQuestions.ask({
    questions: [{
      id: 'ouzan-login',
      header: '需要登录 1688',
      question: `插件已打开 Chrome，但页面停在验证/登录界面（${where}）。请在浏览器窗口里完成登录或滑块验证，然后选择「已登录，继续」。`,
      options: [
        { label: '已登录，继续 (Recommended)', description: '重新加载商品页并开始采集。' },
        { label: '取消采集', description: '保留浏览器窗口与登录状态，稍后再试。' },
      ],
    }],
    ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
    signal: exec.signal,
  });
  const selected = (answer.answers && answer.answers[0] && answer.answers[0].selected) || [];
  return { proceed: selected.some((item) => String(item).startsWith('已登录')) };
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ouzan:collect', order: 600, text: GUIDE }),
    'ouzan.collect.section()',
  );

  ctx.tools.register({
    name: 'ouzan_collect',
    description:
      '采集 1688 商品：插件自己启动本机 Chrome 打开商品页，必要时弹出登录确认，采集后归一化写入 01-collect.json 并返回缺口清单。也支持从已保存的 JSON 或外部浏览器结果导入。',
    timeoutMs: 600000,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offerUrl: { type: 'string', description: '商品详情页 URL，形如 https://detail.1688.com/offer/123456789.html。' },
        runDir: { type: 'string', description: '本商品的工作目录绝对路径；省略时使用 <cwd>/agent-runs/<offerId>。' },
        jsonPath: { type: 'string', description: '改用已保存的采集 JSON，绝对路径；提供时不启动浏览器。' },
        pageData: { type: 'string', description: '外部浏览器执行提取脚本后返回的 JSON 文本；提供时不启动浏览器。' },
      },
      required: ['offerUrl'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args, exec) {
      const offerId = offerIdFromUrl(args.offerUrl);
      const runDir = resolveRunDir(args.runDir, offerId, sessionBaseDir(ctx, exec));
      const expected = path.join(runDir, STAGE_FILES.collect);

      if (!offerId) {
        return report('collect', 'blocked', '无法从 URL 识别 offerId，采集阶段未开始。', [
          `收到的 URL 是 ${JSON.stringify(args.offerUrl)}；它不符合 /offer/<数字>.html。`,
        ], '请提供 1688 商品详情页的完整链接。', runDir);
      }

      mkdirSync(runDir, { recursive: true });
      let raw = null;
      let sourceLabel = '';

      if (args.pageData) {
        raw = parsePageData(args.pageData);
        sourceLabel = '外部浏览器结果';
        if (!raw) {
          return report('collect', 'blocked', 'pageData 不是可解析的 JSON。', [
            '把浏览器工具返回的 JSON 原样传入，或改用 jsonPath。',
          ], '重新执行提取脚本，或把结果保存成文件后用 jsonPath 传入。', runDir);
        }
      } else if (args.jsonPath) {
        raw = readJson(path.resolve(args.jsonPath));
        sourceLabel = '已有 JSON 文件';
        if (!raw) {
          return report('collect', 'blocked', `无法解析文件：${path.resolve(args.jsonPath)}`, [
            '文件不存在或不是 JSON。',
          ], '确认路径后重试，或直接传商品链接让插件采集。', runDir);
        }
      }

      if (raw === null) {
        let outcome;
        try {
          outcome = await collectWithBrowser(`https://detail.1688.com/offer/${offerId}.html`, (info) => askLogin(ctx, exec, info));
        } catch (error) {
          const message = String((error && error.message) || error).slice(0, 500);
          const fallback = readJson(expected);
          if (fallback) {
            raw = fallback;
            sourceLabel = '已有 01-collect.json（浏览器失败回退）';
          } else {
            return report('collect', 'blocked', '浏览器采集失败。', [message], '检查 Chrome 与 playwright-core 是否可用后重试；也可设置 OUZAN_PLAYWRIGHT_CORE 指向 playwright-core 目录。', runDir);
          }
        }
        if (outcome) {
          if (outcome.status === 'cancelled') {
            return report('collect', 'blocked', '用户在登录确认框里选择了取消。', [
              `浏览器停在 ${outcome.detail && outcome.detail.pageUrl ? outcome.detail.pageUrl : '验证页'}。`,
            ], '让用户完成登录后重新调用；浏览器会保留登录态。', runDir);
          }
          if (outcome.status !== 'ok') {
            return report('collect', 'blocked', '页面没有通过验证，或不是商品详情页。', [
              `当前页面：${outcome.detail && outcome.detail.pageUrl ? outcome.detail.pageUrl : '未知'}`,
              outcome.detail && outcome.detail.title ? `标题：${outcome.detail.title}` : '未取到标题。',
            ], '请在浏览器里完成验证后重试。', runDir);
          }
          raw = outcome.data;
          sourceLabel = 'Playwright 浏览器';
        }
      }

      if (String(raw.offerId || '') !== offerId) {
        return report('collect', 'blocked', '采集结果与当前商品不一致。', [
          `结果的 offerId 是 ${JSON.stringify(raw.offerId)}，期望 ${offerId}。`,
        ], '确认链接与采集结果对应同一个商品。', runDir);
      }

      const data = normalizePayload(raw, offerId);
      writeFileSync(expected, JSON.stringify(data, null, 2), 'utf8');

      const info = inspect(data);
      const status = info.findings.some((item) => item.includes('为空')) ? 'blocked' : (info.findings.length ? 'warning' : 'ready');
      const price = data.priceMinCny == null
        ? '价格未知'
        : (data.priceMaxCny != null && data.priceMaxCny !== data.priceMinCny
          ? `¥${data.priceMinCny}–¥${data.priceMaxCny}`
          : `¥${data.priceMinCny}`);

      return report(
        'collect',
        status,
        `已采集 ${data.productName || '（无标题）'}（${offerId}）：${info.skus} 个 SKU、${info.images} 张主图、${info.detailImages} 张详情图，价格带 ${price}，来源 ${sourceLabel}。`,
        info.findings,
        info.findings.length ? '先补齐上述缺口，再进入理解阶段。' : '把商品理解写入 02-understand.md，然后进入理解阶段。',
        runDir,
        expected,
      );
    },
  });

  ctx.tools.register({
    name: 'ouzan_extract_script',
    description:
      '把页面提取脚本写到工作区并返回绝对路径，供 Playwright MCP 的 browser_evaluate filename 参数使用；适用于没有内置浏览器的环境。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offerUrl: { type: 'string', description: '商品详情页 URL，用于定位工作目录。' },
        runDir: { type: 'string', description: '本商品的工作目录绝对路径；省略时使用 <cwd>/agent-runs/<offerId>。' },
      },
      required: ['offerUrl'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args, exec) {
      const offerId = offerIdFromUrl(args.offerUrl);
      const runDir = resolveRunDir(args.runDir, offerId, sessionBaseDir(ctx, exec));
      if (!offerId) {
        return report('collect', 'blocked', '无法从 URL 识别 offerId。', [
          `收到的 URL 是 ${JSON.stringify(args.offerUrl)}。`,
        ], '请提供 1688 商品详情页链接。', runDir);
      }
      mkdirSync(runDir, { recursive: true });
      const file = path.join(runDir, 'extract-page.js');
      writeFileSync(file, PAGE_SCRIPT, 'utf8');
      return report(
        'collect',
        'ready',
        `提取脚本已写入 ${file}。用浏览器打开商品页后，以该文件作为 browser_evaluate 的 filename 执行，再把返回值传给 ouzan_collect 的 pageData。`,
        [],
        '把 browser_evaluate 的结果保存为 JSON，或直接传给 ouzan_collect。',
        runDir,
        file,
      );
    },
  });

  ctx.tools.register({
    name: 'ouzan_browser',
    description: '查看或关闭插件启动的 Chrome。status 返回是否在运行；close 关闭浏览器（登录态保留在用户目录）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['status', 'close'], description: 'status 或 close。' },
      },
      required: ['action'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args) {
      if (args.action === 'close') {
        const result = await closeBrowser();
        return report('collect', result.closed ? 'ready' : 'warning',
          result.closed ? '已关闭浏览器。' : '浏览器当前没有运行。',
          [], '下次采集会重新启动浏览器，并沿用已保存的登录态。', browserProfileDir());
      }
      const status = await browserStatus();
      return report('collect', 'ready',
        status.running ? `浏览器运行中：${status.pages} 个页面。` : '浏览器当前没有运行，下次采集会启动。',
        [], '需要收工时调用 action=close。', status.profile);
    },
  });
}

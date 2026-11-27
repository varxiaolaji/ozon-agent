import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  REPORT_SCHEMA,
  renderReport,
  offerIdFromUrl,
  resolveRunDir,
  sessionBaseDir,
  report,
} from '../../shared/runtime.js';
import { openBrowserPage } from '../../shared/browser.js';

export const name = 'ouzan-reference';

export const inject = ['tools', 'systemPrompt', 'userQuestions', 'workingDirectory'];

const GUIDE = `## 参考分析阶段

目标：实际查看 Ozon 参考商品，提炼套图的设计方法，写入 \`02b-reference.json\` 和 \`02b-reference.md\`，
供规划与生成阶段使用。

题目要求（TECH-001）：
- 不能只看标题或首图，要逐张研究参考套图。
- 分析主图、卖点、细节、尺寸、场景如何组织，以及主体占比、构图配色、俄语文案层级、尺寸标注方式。
- 记录实际查看的商品与参考链接、值得借鉴的方法、准备如何应用到测试商品。
- 参考商品的事实不能当作测试商品的事实。

做法：
1. 用 \`ouzan_reference\` 打开用户提供的 Ozon 商品链接，工具会提取页面图片并下载到 \`references/\`。
2. 看图后把风格结论填进 \`02b-reference.json\` 的 \`styleSummary\`（构图、配色、文案层级、信息密度、尺寸标注）。
3. 规划阶段按 \`styleSummary\` 组织镜头，生成阶段会把它写进图像提示词。

Ozon 可能需要登录或验证：遇到时让用户在浏览器里手动完成，再重试。`;

const EXTRACT = `function () {
  var out = { url: location.href, title: document.title || '', images: [], description: '' };
  function push(u) {
    if (!u || typeof u !== 'string') return;
    u = u.trim().replace(/\\/wc\\d+\\//, '/wc1000/');
    if (!/^https:\\/\\//.test(u)) return;
    if (!/ozonstatic\\.(?:cn|ru)|ozone?\\.ru/.test(u)) return;
    if (/rp-photo|review|ugc/i.test(u)) return;
    if (out.images.indexOf(u) === -1) out.images.push(u);
  }
  var og = document.querySelector('meta[property="og:image"]');
  if (og) push(og.getAttribute('content'));
  var nodes = document.querySelectorAll('img');
  for (var i = 0; i < nodes.length && out.images.length < 40; i++) {
    var img = nodes[i];
    if (img.closest('[data-widget*="review"], [data-widget*="ugc"], [class*="review"], [class*="Review"], [class*="comment"], [class*="Comment"], [class*="ugc"], [class*="UGC"]')) continue;
    push(img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src'));
    var srcset = img.getAttribute('srcset') || '';
    if (srcset) {
      var parts = srcset.split(',');
      for (var j = 0; j < parts.length; j++) push(parts[j].trim().split(/\\s+/)[0]);
    }
  }
  var desc = document.querySelector('meta[name="description"]');
  if (desc) out.description = String(desc.getAttribute('content') || '').slice(0, 800);
  return out;
}`;

function askLogin(ctx, exec, info) {
  return ctx.userQuestions.ask({
    questions: [{
      id: 'ouzan-ozon-login',
      header: '需要登录 Ozon',
      question: `脚本已打开 Ozon，但页面停在验证/登录界面（${info.title || info.pageUrl || '未知'}）。请在浏览器里完成登录或验证，然后选择「已完成，继续」。`,
      options: [
        { label: '已完成，继续 (Recommended)', description: '重新加载 Ozon 页面并提取参考图。' },
        { label: '取消', description: '保留浏览器，稍后再试。' },
      ],
    }],
    ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
    signal: exec.signal,
  }).then((answer) => {
    const selected = (answer.answers && answer.answers[0] && answer.answers[0].selected) || [];
    return { proceed: selected.some((item) => String(item).startsWith('已完成')) };
  });
}

function extensionOf(response) {
  const type = String(response.headers.get('content-type') || '');
  if (type.includes('png')) return 'png';
  if (type.includes('webp')) return 'webp';
  if (type.includes('avif')) return 'avif';
  return 'jpg';
}

async function download(url, fileBase) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      referer: 'https://www.ozon.ru/',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 12 * 1024 * 1024) throw new Error('图片超过 12MB');
  const file = `${fileBase}.${extensionOf(response)}`;
  writeFileSync(file, buffer);
  return file;
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ouzan:reference', order: 601.5, text: GUIDE }),
    'ouzan.reference.section()',
  );

  ctx.tools.register({
    name: 'ouzan_reference',
    description:
      '打开 Ozon 商品链接，提取套图图片并下载到 references/，写入 02b-reference.json 与 02b-reference.md；参考风格由模型分析后填入 styleSummary。',
    timeoutMs: 300000,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offerUrl: { type: 'string', description: '本次处理的 1688 商品链接，用于定位工作目录。' },
        ozonUrl: { type: 'string', description: 'Ozon 参考商品链接。' },
        runDir: { type: 'string', description: '本商品的工作目录绝对路径；省略时使用会话工作区下的 agent-runs/<offerId>。' },
        download: { type: 'boolean', description: '是否把参考图下载到 references/，默认 true。' },
      },
      required: ['offerUrl', 'ozonUrl'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args, exec) {
      const offerId = offerIdFromUrl(args.offerUrl);
      const runDir = resolveRunDir(args.runDir, offerId, sessionBaseDir(ctx, exec));
      const findings = [];

      if (!/^https:\/\/[^/]*ozon\.ru\//i.test(args.ozonUrl)) {
        return report('reference', 'blocked', '不是有效的 Ozon 商品链接。', [
          `收到的链接：${args.ozonUrl}`,
        ], '请提供 https://www.ozon.ru/product/... 形式的链接。', runDir);
      }

      let outcome;
      try {
        outcome = await openBrowserPage(args.ozonUrl, (info) => askLogin(ctx, exec, info));
      } catch (error) {
        return report('reference', 'blocked', '打开 Ozon 失败。', [
          String((error && error.message) || error).slice(0, 400),
        ], '检查浏览器与网络后重试。', runDir);
      }
      if (outcome.status !== 'ok') {
        return report('reference', 'blocked', 'Ozon 页面没有通过验证。', [
          `当前页面：${outcome.detail && outcome.detail.href ? outcome.detail.href : '未知'}`,
        ], '在浏览器里完成验证后重试。', runDir);
      }

      let extracted;
      try {
        extracted = await outcome.page.evaluate(`(${EXTRACT})()`);
      } catch (error) {
        return report('reference', 'blocked', '提取 Ozon 页面失败。', [
          String((error && error.message) || error).slice(0, 400),
        ], '刷新页面后重试。', runDir);
      }

      const images = Array.isArray(extracted.images) ? extracted.images.slice(0, 24) : [];
      if (images.length === 0) findings.push('页面没有提取到 Ozon 图片：可能未加载完或被反爬拦截。');

      mkdirSync(path.join(runDir, 'references'), { recursive: true });
      const localImages = [];
      if (args.download !== false) {
        for (let index = 0; index < images.length; index++) {
          try {
            const file = await download(images[index], path.join(runDir, 'references', `ref-${String(index + 1).padStart(2, '0')}`));
            localImages.push(file);
          } catch (error) {
            findings.push(`参考图 ${index + 1} 下载失败：${String(error.message || error).slice(0, 120)}`);
          }
        }
      }

      const record = {
        ozonUrl: args.ozonUrl,
        pageUrl: extracted.url || args.ozonUrl,
        title: extracted.title || '',
        description: extracted.description || '',
        fetchedAt: new Date().toISOString(),
        images,
        localImages,
        styleSummary: '',
        appliedTo: '',
        notes: '',
      };
      const jsonPath = path.join(runDir, '02b-reference.json');
      const mdPath = path.join(runDir, '02b-reference.md');
      writeFileSync(jsonPath, JSON.stringify(record, null, 2), 'utf8');
      writeFileSync(mdPath, renderReference(record), 'utf8');

      return report(
        'reference',
        findings.length ? 'warning' : 'ready',
        `Ozon 参考分析：${record.title || args.ozonUrl}，提取 ${images.length} 张图片，下载 ${localImages.length} 张。`,
        findings,
        '逐张查看 references/ 里的图，把构图、配色、文案层级、尺寸标注方式写进 02b-reference.json 的 styleSummary，再进入规划。',
        runDir,
        jsonPath,
      );
    },
  });
}

function renderReference(record) {
  return [
    `# Ozon 参考分析`,
    '',
    `- 链接：${record.ozonUrl}`,
    `- 标题：${record.title || '（未取到）'}`,
    `- 图片：${record.images.length} 张，已下载 ${record.localImages.length} 张`,
    '',
    '## 页面描述',
    '',
    record.description || '（无）',
    '',
    '## 风格结论（待填）',
    '',
    '- 主体占比与构图：',
    '- 配色与光线：',
    '- 俄语文案层级：',
    '- 尺寸标注方式：',
    '- 套图组织（主图/细节/卖点/功能/尺寸/场景）：',
    '- 借鉴到测试商品的方式：',
    '',
    '## 参考图',
    '',
    ...record.localImages.map((file) => `- ${path.basename(file)}`),
  ].join('\n');
}

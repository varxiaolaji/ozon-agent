import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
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

export const name = 'ouzan-understand';

export const inject = ['tools', 'systemPrompt', 'workingDirectory'];

const GUIDE = `## 理解阶段

目标：产出一张**可核对**的商品理解卡，写入 \`02-understand.json\` 和 \`02-understand.md\`。

题目要求（TECH-001）：
- 明确本次处理的 SKU：款式、颜色、尺寸、数量；后续分析与成图必须对应同一个 SKU。
- 参数与卖点必须有来源：页面字段、原文片段或素材图片；不得编造或夸大。
- 缺失、冲突、无法确认的信息要标记，不能写进成图。
- 尺寸图只能用**商品本体尺寸**；包装尺寸不能代替本体尺寸。

理解卡必须包含：
1. 选定 SKU 与商品事实（标题、类目、价格、重量、包装、图片数量）。
2. 事实来源表：每条事实标注 source（01-collect.json 字段或图片 URL）。
3. 卖点：3–5 条，每条附事实依据；没有依据的卖点删除或标为待确认。
4. 缺失与冲突清单。
5. Ozon 类目与俄语关键词建议（8–15 个）。

写完后用 \`ouzan_understand\` 复核；工具只做事实与缺口校验，不替你编卖点。`;

function text(value, max = 200) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
}

function pickSku(skuList, selected) {
  const list = Array.isArray(skuList) ? skuList : [];
  if (!list.length) return null;
  if (selected == null || selected === '') return list[0];
  const wanted = String(selected).trim().toLowerCase();
  return list.find((sku, index) =>
    String(index) === wanted
    || String(index + 1) === wanted
    || String(sku._skuId || '').toLowerCase() === wanted
    || String(sku.specId || '').toLowerCase() === wanted
    || String(sku.name || '').toLowerCase() === wanted
    || String(sku.specDesc || '').toLowerCase().includes(wanted),
  ) || null;
}

function buildFacts(data, sku) {
  const facts = [];
  const add = (field, value, source) => {
    if (isEmpty(value)) return;
    facts.push({ field, value: typeof value === 'string' ? text(value, 300) : value, source });
  };
  add('标题', data.productName, '01-collect.json#productName');
  if (data.sourceCategory) {
    add('类目', data.sourceCategory.categoryName, '01-collect.json#sourceCategory.categoryName');
    add('类目 ID', data.sourceCategory.categoryId, '01-collect.json#sourceCategory.categoryId');
  }
  add('价格带', data.priceMinCny != null ? `${data.priceMinCny}–${data.priceMaxCny} 元` : '', '01-collect.json#priceMinCny/priceMaxCny');
  add('重量', data.weight_g ? `${data.weight_g} g` : '', '01-collect.json#weight_g');
  add('包装尺寸', data.packageSize, '01-collect.json#packageSize');
  add('主图数量', (data.images || []).length, '01-collect.json#images');
  add('详情图数量', (data.detailImages || []).length, '01-collect.json#detailImages');
  if (sku) {
    add('选定 SKU', sku.name || sku.specDesc, '01-collect.json#skuList');
    add('SKU 规格', sku.specDesc, '01-collect.json#skuList.specDesc');
    add('SKU 价格', sku.purchasePrice != null ? `${sku.purchasePrice} 元` : '', '01-collect.json#skuList.purchasePrice');
    add('SKU 库存', sku.stock, '01-collect.json#skuList.stock');
    add('SKU 重量', sku._weight_g ? `${sku._weight_g} g` : '', '01-collect.json#skuList._weight_g');
    add('SKU 尺寸', sku._dimensions || sku.packageSize, '01-collect.json#skuList._dimensions');
  }
  return facts;
}

function analyzeDimensions(data, sku) {
  const product = (sku && sku._dimensions) || data.productDimensions || null;
  const packaging = data.packageDimensions || data.packageSize || null;
  const note = product
    ? '已取得本体尺寸，可直接用于尺寸图。'
    : '缺少商品本体尺寸：不能用包装尺寸代替，尺寸图应标注缺失或省略。';
  return { product, packaging, note };
}

function markdownCard(data, sku, facts, dimensions, offerId) {
  const lines = [
    `# 商品理解卡 · ${offerId}`,
    '',
    `- 标题：${data.productName || '（缺失）'}`,
    `- 类目：${(data.sourceCategory && data.sourceCategory.categoryName) || '（缺失）'}`,
    `- 选定 SKU：${sku ? (sku.name || sku.specDesc) : '（未选择）'}`,
    `- 价格带：${data.priceMinCny ?? '?'}–${data.priceMaxCny ?? '?'} 元`,
    `- 重量：${data.weight_g ?? '?'} g`,
    `- 包装尺寸：${data.packageSize || '（缺失）'}`,
    `- 本体尺寸：${dimensions.product ? JSON.stringify(dimensions.product) : '（缺失）'}`,
    `- 图片：主图 ${(data.images || []).length} 张、详情图 ${(data.detailImages || []).length} 张`,
    '',
    '## 事实与来源',
    '',
    '| 事实 | 值 | 来源 |',
    '| :--- | :--- | :--- |',
    ...facts.map((fact) => `| ${fact.field} | ${typeof fact.value === 'string' ? fact.value : JSON.stringify(fact.value)} | ${fact.source} |`),
    '',
    '## 卖点（每条必须附依据）',
    '',
    '- （待填）卖点 1 —— 依据：',
    '- （待填）卖点 2 —— 依据：',
    '',
    '## 目标人群与场景',
    '',
    '（待填，对应俄罗斯市场）',
    '',
    '## Ozon 类目与俄语关键词',
    '',
    '（待填 8–15 个俄语关键词）',
    '',
    '## 缺失与冲突',
    '',
    dimensions.note,
  ];
  return lines.join('\n');
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ouzan:understand', order: 601, text: GUIDE }),
    'ouzan.understand.section()',
  );

  ctx.tools.register({
    name: 'ouzan_understand',
    description:
      '生成商品理解卡：选定 SKU、事实与来源表、本体/包装尺寸区分、缺失与冲突清单，写入 02-understand.json 与 02-understand.md，供后续规划引用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offerUrl: { type: 'string', description: '商品详情页 URL，用于定位 offerId 与工作目录。' },
        selectedSku: { type: 'string', description: '选定 SKU 的索引、skuId、specId 或名称片段；省略时用第一个 SKU。' },
        runDir: { type: 'string', description: '本商品的工作目录绝对路径；省略时使用会话工作区下的 agent-runs/<offerId>。' },
      },
      required: ['offerUrl'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args, exec) {
      const offerId = offerIdFromUrl(args.offerUrl);
      const runDir = resolveRunDir(args.runDir, offerId, sessionBaseDir(ctx, exec));
      const collectPath = path.join(runDir, STAGE_FILES.collect);
      const data = readJson(collectPath);

      if (!offerId) {
        return report('understand', 'blocked', '无法从 URL 识别 offerId。', [], '请提供完整商品链接。', runDir);
      }
      if (!data) {
        return report('understand', 'blocked', `理解阶段缺少输入：${collectPath}`, [
          '采集 JSON 不存在或无法解析。',
        ], '先完成采集阶段并通过 ouzan_collect 校验。', runDir);
      }

      const sku = pickSku(data.skuList, args.selectedSku);
      const findings = [];
      if (!sku) findings.push('没有可用的 SKU：无法锁定款式与规格。');
      if (args.selectedSku && !sku) findings.push(`指定的 SKU ${JSON.stringify(args.selectedSku)} 没有匹配到。`);
      if (!data.sourceCategory) findings.push('缺少类目信息，Ozon 类目需要人工确认。');
      if (isEmpty(data.description)) findings.push('商品参数描述为空：卖点提炼只能依赖标题与图片。');
      if ((data.detailImages || []).length < 3) findings.push(`详情图仅 ${(data.detailImages || []).length} 张，细节与场景素材可能不足。`);

      const dimensions = analyzeDimensions(data, sku);
      if (!dimensions.product) findings.push(dimensions.note);

      const facts = buildFacts(data, sku);
      const card = {
        offerId,
        collectedAt: data.collectedAt,
        selectedSku: sku,
        facts,
        dimensions,
        missing: findings,
        sellingPoints: [],
        audience: '',
        ozanCategory: '',
        keywordsRu: [],
      };

      mkdirSync(runDir, { recursive: true });
      const jsonPath = path.join(runDir, '02-understand.json');
      const mdPath = path.join(runDir, STAGE_FILES.understand);
      writeFileSync(jsonPath, JSON.stringify(card, null, 2), 'utf8');
      writeFileSync(mdPath, markdownCard(data, sku, facts, dimensions, offerId), 'utf8');

      const summary = [
        `商品理解卡（${offerId}）`,
        `- 标题：${data.productName || '（缺失）'}`,
        `- 选定 SKU：${sku ? (sku.name || sku.specDesc) : '（未选择）'}`,
        `- 事实条目：${facts.length} 条`,
        `- 本体尺寸：${dimensions.product ? '已有' : '缺失'}`,
        `- 图片：主图 ${(data.images || []).length}、详情图 ${(data.detailImages || []).length}`,
      ].join('\n');

      return report(
        'understand',
        findings.length ? 'warning' : 'ready',
        summary,
        findings,
        '把卖点（附依据）、人群场景、Ozon 类目与俄语关键词补进 02-understand.md，然后进入规划阶段。',
        runDir,
        jsonPath,
      );
    },
  });
}

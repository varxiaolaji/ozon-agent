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
  report,
} from '../../shared/runtime.js';

export const name = 'ouzan-plan';

export const inject = ['tools', 'systemPrompt', 'workingDirectory'];

const GUIDE = `## 规划阶段

目标：把理解卡变成一套有明确表达目标的 Ozon 套图规划，写入 \`03-plan.json\` 和 \`03-plan.md\`。

题目要求（TECH-001）每张图都要有明确目标，合理覆盖：
主图（主体 + 1–2 个核心卖点）、细节图（有素材依据的工艺/材质/接口）、卖点图（事实核对后的优势）、
功能图（真实功能或操作方式）、尺寸图（选定 SKU 的本体尺寸）、场景图（合理的生活/工作环境）。

规则：
- 尺寸图只能用本体尺寸；缺少本体尺寸时省略尺寸图并说明，不得用包装尺寸代替。
- 每张图的参考素材必须来自采集结果（主图/详情图 URL）。
- 不得编造参数、功能、认证与卖点；缺素材的类型可以省略，但要写理由。
- 图片数量与类型分配由商品特点决定，并在规划里说明理由。

规划完成后用 \`ouzan_plan\` 校验覆盖度与尺寸图条件，再进入生成阶段。`;

const SHOT_TYPES = ['主图', '细节图', '卖点图', '功能图', '尺寸图', '场景图'];

function shot(id, type, goal, ratio, references, facts, mustNot) {
  return { id, type, goal, ratio, references, copyRu: '', facts, mustNot };
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ouzan:plan', order: 602, text: GUIDE }),
    'ouzan.plan.section()',
  );

  ctx.tools.register({
    name: 'ouzan_plan',
    description:
      '基于理解卡生成套图规划（03-plan.json / 03-plan.md）：按主图、细节、卖点、功能、尺寸、场景六类给出镜头、比例、参考素材、事实依据与文案槽位，并校验尺寸图条件。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offerUrl: { type: 'string', description: '商品详情页 URL，用于定位 offerId 与工作目录。' },
        runDir: { type: 'string', description: '本商品的工作目录绝对路径；省略时使用会话工作区下的 agent-runs/<offerId>。' },
      },
      required: ['offerUrl'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args, exec) {
      const offerId = offerIdFromUrl(args.offerUrl);
      const runDir = resolveRunDir(args.runDir, offerId, sessionBaseDir(ctx, exec));
      const understandPath = path.join(runDir, '02-understand.json');
      const card = readJson(understandPath);

      if (!offerId) {
        return report('plan', 'blocked', '无法从 URL 识别 offerId。', [], '请提供完整商品链接。', runDir);
      }
      if (!card) {
        return report('plan', 'blocked', `规划阶段缺少输入：${understandPath}`, [
          '理解卡 JSON 不存在；请先运行 ouzan_understand。',
        ], '先完成理解阶段，再生成套图规划。', runDir);
      }

      const findings = [];
      const references = [];
      const collect = readJson(path.join(runDir, STAGE_FILES.collect));
      if (collect && Array.isArray(collect.images)) references.push(...collect.images.slice(0, 4));
      if (collect && Array.isArray(collect.detailImages)) references.push(...collect.detailImages.slice(0, 4));
      if (card.selectedSku && card.selectedSku._skuImage) references.push(card.selectedSku._skuImage);
      const hasProductDims = Boolean(card.dimensions && card.dimensions.product);
      const sellingPoints = Array.isArray(card.sellingPoints) ? card.sellingPoints.filter(Boolean) : [];

      if (!sellingPoints.length) findings.push('理解卡没有卖点：卖点图与主图文案会缺依据。');
      if (!hasProductDims) findings.push('缺少本体尺寸：不生成尺寸图，需在规划里说明。');
      if (!references.length) findings.push('没有可用的参考图 URL：细节图与场景图的参考素材需要人工补充。');

      const shots = [];
      shots.push(shot('shot-01', '主图', '完整商品主体 + 1–2 个核心卖点，画面干净，适合首屏', '1:1', references, card.facts.slice(0, 3), ['不得出现未确认的认证或功能']));
      shots.push(shot('shot-02', '细节图', '展示有素材依据的材质、做工或接口细节', '1:1', references, [], ['不得虚构纹理或结构']));
      if (sellingPoints.length) {
        shots.push(shot('shot-03', '卖点图', '把已核对的核心优势视觉化，配俄语文案', '3:4', references, sellingPoints, ['不得夸大']));
      }
      shots.push(shot('shot-04', '功能图', '展示真实功能或使用方式，不暗示不存在的效果', '3:4', references, [], ['不得展示未确认功能']));
      if (hasProductDims) {
        shots.push(shot('shot-05', '尺寸图', '清晰标注选定 SKU 的本体尺寸', '3:4', references, [card.dimensions.product], ['不得使用包装尺寸']));
      }
      shots.push(shot('shot-06', '场景图', '把商品放入合理的俄罗斯生活/工作场景', '3:4', references, [], ['不得改变商品主体']));

      const omitted = [];
      if (!hasProductDims) omitted.push({ type: '尺寸图', reason: '缺少商品本体尺寸' });
      if (!sellingPoints.length) omitted.push({ type: '卖点图', reason: '理解卡没有卖点' });

      const plan = {
        offerId,
        selectedSku: card.selectedSku || null,
        dimensions: card.dimensions || null,
        shots,
        omitted,
        reasoning: '按 TECH-001 的六类套图组织：主图负责首屏，细节与功能负责可信度，卖点负责转化，尺寸与场景负责决策辅助；缺本体尺寸时不生成尺寸图。',
        shotTypes: SHOT_TYPES,
      };

      mkdirSync(runDir, { recursive: true });
      const jsonPath = path.join(runDir, '03-plan.json');
      const mdPath = path.join(runDir, STAGE_FILES.plan);
      writeFileSync(jsonPath, JSON.stringify(plan, null, 2), 'utf8');
      writeFileSync(mdPath, renderPlan(plan), 'utf8');

      return report(
        'plan',
        findings.length ? 'warning' : 'ready',
        `套图规划（${offerId}）：${shots.length} 个镜头${omitted.length ? `，省略 ${omitted.length} 类` : ''}。`,
        findings,
        '把每个镜头的文案要点补进 03-plan.json 的 copyRu，然后进入生成阶段。',
        runDir,
        jsonPath,
      );
    },
  });
}

function renderPlan(plan) {
  const lines = [
    `# 套图规划 · ${plan.offerId}`,
    '',
    plan.reasoning,
    '',
    '| 镜头 | 类型 | 比例 | 目标 | 参考素材 | 文案槽位 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...plan.shots.map((item) => `| ${item.id} | ${item.type} | ${item.ratio} | ${item.goal} | ${item.references.length} 张 | ${item.copyRu || '（待填）'} |`),
  ];
  if (plan.omitted.length) {
    lines.push('', '## 省略的类型', '');
    for (const item of plan.omitted) lines.push(`- ${item.type}：${item.reason}`);
  }
  if (plan.dimensions && plan.dimensions.note) {
    lines.push('', '## 尺寸说明', '', plan.dimensions.note);
  }
  return lines.join('\n');
}

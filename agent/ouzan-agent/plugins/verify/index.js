import path from 'node:path';
import { existsSync } from 'node:fs';
import {
  STAGES,
  STAGE_FILES,
  REPORT_SCHEMA,
  renderReport,
  offerIdFromUrl,
  resolveRunDir,
  sessionBaseDir,
  readJson,
  readText,
  report,
} from '../../shared/runtime.js';

export const name = 'ouzan-verify';

export const inject = ['tools', 'systemPrompt', 'workingDirectory'];

const GUIDE = `## 校验阶段

目标：交付前逐项核对，把结论写入 \`05-verify.md\`。

检查清单（对应 TECH-001）：
1. 阶段产物齐全：01-collect.json、02-understand.json、03-plan.json、04-generate.json、05-verify.md。
2. 选定 SKU 明确，采集与理解指向同一个 SKU。
3. 尺寸图条件：没有本体尺寸时不得出现尺寸图；有本体尺寸时尺寸图应存在。
4. 套图类型覆盖：主图、场景为必选；细节、卖点、功能按素材取舍，取舍要有记录。
5. 生成结果：04-generate.json 里失败的镜头要列出；成功镜头应有文案与文件。
6. 俄语文案：copyRu 必须是俄语，不能含中文。
7. 单位：尺寸 cm、重量 g；包装尺寸不得当作本体尺寸。
8. 事实与红线：无假 logo、水印、未确认参数。

结论分三档：通过、带风险通过、阻断。阻断项必须修复后才能交付。`;

function hasRu(value) {
  return /[а-яА-ЯёЁ]/.test(String(value || ''));
}

function hasCn(value) {
  return /[\u4e00-\u9fa5]/.test(String(value || ''));
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ouzan:verify', order: 604, text: GUIDE }),
    'ouzan.verify.section()',
  );

  ctx.tools.register({
    name: 'ouzan_verify',
    description:
      '交付前校验：检查五阶段产物、选定 SKU、尺寸图条件、套图类型覆盖、生成失败镜头、俄语文案与单位一致性，输出阻断项与风险项。',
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
      const findings = [];
      const lines = [`交付校验（${offerId}）`, ''];

      for (const stage of STAGES) {
        const file = path.join(runDir, STAGE_FILES[stage]);
        const exists = existsSync(file);
        lines.push(`- ${exists ? '✓' : '✗'} ${STAGE_FILES[stage]}`);
        if (!exists) findings.push(`缺少阶段产物 ${STAGE_FILES[stage]}。`);
      }

      const collect = readJson(path.join(runDir, STAGE_FILES.collect));
      const card = readJson(path.join(runDir, '02-understand.json'));
      const plan = readJson(path.join(runDir, '03-plan.json'));
      const record = readJson(path.join(runDir, '04-generate.json'));
      const reference = readJson(path.join(runDir, '02b-reference.json'));
      const understand = readText(path.join(runDir, STAGE_FILES.understand));

      if (!reference) {
        findings.push('缺少 02b-reference.json：没有 Ozon 参考分析，无法确认风格来源。');
      } else {
        if (!reference.styleSummary) findings.push('Ozon 参考分析没有 styleSummary：生成阶段没有沿用参考风格。');
        if (!Array.isArray(reference.images) || reference.images.length === 0) findings.push('参考分析没有提取到图片。');
      }

      if (collect) {
        if (String(collect.offerId || '') !== offerId) findings.push('采集 JSON 的 offerId 与当前商品不一致。');
        if (!Array.isArray(collect.skuList) || collect.skuList.length === 0) findings.push('采集结果没有 SKU。');
        if (!Array.isArray(collect.images) || collect.images.length === 0) findings.push('采集结果没有主图。');
        const dims = collect.packageDimensions || {};
        const axes = [dims.length_cm, dims.width_cm, dims.height_cm].map(Number).filter((value) => Number.isFinite(value));
        if (axes.some((value) => value > 1000)) findings.push('包装尺寸疑似毫米当成厘米，交付前必须核对单位。');
      } else {
        findings.push('采集 JSON 缺失或无法解析。');
      }

      if (!card) {
        findings.push('缺少 02-understand.json：无法核对选定 SKU 与本体尺寸。');
      } else {
        if (!card.selectedSku) findings.push('理解卡没有选定 SKU。');
        const hasProductDims = Boolean(card.dimensions && card.dimensions.product);
        const hasSizeShot = plan && Array.isArray(plan.shots)
          ? plan.shots.some((shot) => shot.type === '尺寸图')
          : false;
        if (!hasProductDims && hasSizeShot) {
          findings.push('没有本体尺寸却规划了尺寸图：必须删除或改为说明缺失。');
        }
        if (hasProductDims && plan && !hasSizeShot) {
          findings.push('已有本体尺寸但规划里没有尺寸图。');
        }
      }

      if (plan && Array.isArray(plan.shots)) {
        const types = new Set(plan.shots.map((shot) => shot.type));
        if (!types.has('主图')) findings.push('规划缺少主图。');
        if (!types.has('场景图')) findings.push('规划缺少场景图。');
        if (plan.shots.some((shot) => !shot.references || shot.references.length === 0)) {
          findings.push('有镜头没有参考素材：核对是否使用了商品真实图片。');
        }
        if (plan.shots.some((shot) => hasCn(shot.copyRu))) {
          findings.push('规划里的 copyRu 含中文：画面文案必须是俄语。');
        }
      } else if (plan === null && card) {
        findings.push('缺少 03-plan.json。');
      }

      if (record && Array.isArray(record.jobs)) {
        const failed = record.jobs.filter((job) => job.status === 'failed');
        if (failed.length) findings.push(`${failed.length} 个生成镜头失败：${failed.map((job) => job.id).join(', ')}。`);
        const missingCopy = record.jobs.filter((job) => job.status === 'ok' && !hasRu(job.copyRu));
        if (missingCopy.length) findings.push(`有 ${missingCopy.length} 个镜头没有俄语文案：${missingCopy.map((job) => job.id).join(', ')}。`);
        const noFile = record.jobs.filter((job) => job.status === 'ok' && !job.file);
        if (noFile.length) findings.push(`有 ${noFile.length} 个镜头没有输出文件：${noFile.map((job) => job.id).join(', ')}。`);
      } else if (record === null) {
        findings.push('缺少 04-generate.json。');
      }

      const copyText = String(understand || '') + '\n' + (record && Array.isArray(record.jobs) ? record.jobs.map((job) => job.copyRu).join('\n') : '');
      if (!hasRu(copyText)) findings.push('理解卡与生成文案里没有俄语内容。');

      const blocking = findings.filter((item) =>
        item.startsWith('缺少阶段产物')
        || item.includes('不一致')
        || item.includes('无法解析')
        || item.includes('必须删除')
        || item.includes('没有选定 SKU'));
      const status = blocking.length ? 'blocked' : (findings.length ? 'warning' : 'ready');

      lines.push('', `状态：${status}`, '', '## 发现', '');
      if (findings.length === 0) lines.push('- 无');
      else for (const item of findings) lines.push(`- ${item}`);

      return report(
        'verify',
        status,
        lines.join('\n'),
        findings,
        status === 'blocked' ? '先补齐阻断项，再重新运行校验。' : '把校验结论与剩余风险写入 05-verify.md 后交付。',
        runDir,
      );
    },
  });
}

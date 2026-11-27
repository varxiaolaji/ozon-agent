import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  REPORT_SCHEMA,
  renderReport,
  offerIdFromUrl,
  resolveRunDir,
  sessionBaseDir,
  readJson,
  report,
} from '../../shared/runtime.js';
import { generateImage, cliVersion } from '../../shared/imagine.js';

export const name = 'ouzan-generate';

export const inject = ['tools', 'systemPrompt', 'workingDirectory', 'userQuestions'];

const GUIDE = `## 生成阶段

目标：按 \`03-plan.json\` 的镜头清单生成俄语套图，写入 \`04-generate.json\` 与 \`outputs/\`。

- 俄语文案：由当前模型在规划阶段写进 \`copyRu\`，不调用外部文案 API。
- 图片：调用即梦画布 CLI（\`dreamina-canvas\`），以 1688 商品主图做图生图。

规则：
- 每张图只使用规划里已核对的事实，不新增参数、功能或认证。
- 俄语文案要短、准确、自然；生成失败的单张图要记录原因，不伪造成功。
- 生成结果按 \`outputs/<shot-id>.png\` 保存，便于与规划逐张核对。
- 先用 \`dryRun: true\` 检查将发送的提示词，再正式生成。
- 同一镜头最多重试 2 次；仍不合格就停下来，让用户在「换提示词方向 / 换参考图 / 人工修图 / 放弃这张」里选，不要无限重试消耗积分。
- 每次重试前先说明这次要改什么、为什么改；没有明确改动方向就不要重试。`;

function asText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.ru === 'string') return value.ru;
    try { return JSON.stringify(value); } catch (_) { return ''; }
  }
  return String(value);
}

function shotPrompt(plan, shot, style) {
  const product = asText(plan.selectedSku && (plan.selectedSku.name || plan.selectedSku.specDesc));
  const copy = asText(shot.copyRu);
  const styleText = asText(style);
  const parts = [
    '商业电商商品图，用于 Ozon 商品套图。',
    `镜头类型：${asText(shot.type)}。`,
    `表达目标：${asText(shot.goal)}。`,
    `商品：${product || plan.offerId}。`,
  ];
  if (styleText) parts.push(`参考风格（来自 Ozon 参考商品）：${styleText}`);
  if (copy) parts.push(`画面俄语文案：${copy}。`);
  parts.push('商品一致性：材质、纹理、颜色、结构、配件数量必须与参考图一致，不得改变或美化商品本体。');
  parts.push('禁止：水印、AI生成/即梦AI 等平台标识、平台承诺或认证字样、假 logo、错误文字、变形与多余结构。');
  parts.push('要求：文字清晰无裁切。');
  return parts.join('\n');
}

function copyMessages(plan, shot) {
  const facts = (shot.facts || []).map((fact) => (typeof fact === 'string' ? fact : `${fact.field}: ${fact.value}`)).slice(0, 8);
  return [
    {
      role: 'system',
      content: '你是 Ozon 俄语电商文案。只输出一句 40–70 字符的俄语短文案，不含中文，不虚构参数，不加引号或解释。',
    },
    {
      role: 'user',
      content: [
        `镜头类型：${shot.type}`,
        `表达目标：${shot.goal}`,
        `已确认事实：${facts.join('；') || '无'}`,
      ].join('\n'),
    },
  ];
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ouzan:generate', order: 603, text: GUIDE }),
    'ouzan.generate.section()',
  );

  ctx.tools.register({
    name: 'ouzan_generate',
    description:
      '按套图规划调用即梦画布 CLI 生成图片（以 1688 主图做图生图），保存到 outputs/ 并写入 04-generate.json；俄语文案由当前模型写入 copyRu，不调用外部文案 API；支持 dryRun 只预览提示词。',
    timeoutMs: 900000,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        offerUrl: { type: 'string', description: '商品详情页 URL，用于定位 offerId 与工作目录。' },
        runDir: { type: 'string', description: '本商品的工作目录绝对路径；省略时使用会话工作区下的 agent-runs/<offerId>。' },
        dryRun: { type: 'boolean', description: '只输出将发送的提示词，不调用即梦 CLI。' },
        confirmed: { type: 'boolean', description: '用户已确认提示词后才生成；省略时只返回预览，不调用即梦。' },
        only: { type: 'string', description: '只生成指定镜头 id，多个用逗号分隔，例如 shot-01,shot-02。' },
      },
      required: ['offerUrl'],
    },
    output: { schema: REPORT_SCHEMA, render: renderReport },
    async execute(args, exec) {
      const offerId = offerIdFromUrl(args.offerUrl);
      const runDir = resolveRunDir(args.runDir, offerId, sessionBaseDir(ctx, exec));
      const planPath = path.join(runDir, '03-plan.json');
      const plan = readJson(planPath);

      if (!offerId) {
        return report('generate', 'blocked', '无法从 URL 识别 offerId。', [], '请提供完整商品链接。', runDir);
      }
      if (!plan || !Array.isArray(plan.shots)) {
        return report('generate', 'blocked', `生成阶段缺少输入：${planPath}`, [
          '套图规划 JSON 不存在；请先运行 ouzan_plan。',
        ], '先完成规划阶段，再生成套图。', runDir);
      }

      const dryRun = args.dryRun === true;
      const confirmed = args.confirmed === true;
      const previousRecord = readJson(path.join(runDir, '04-generate.json'));
      const attempts = previousRecord && previousRecord.attempts ? previousRecord.attempts : {};
      const findings = [];

      const reference = readJson(path.join(runDir, '02b-reference.json'));
      const style = reference && reference.styleSummary ? String(reference.styleSummary).slice(0, 1200) : '';
      if (!style) findings.push('没有 Ozon 参考风格结论（02b-reference.json 的 styleSummary 为空），生成图可能与参考风格不一致。');

      let cli = '';
      if (!dryRun) {
        try {
          cli = await cliVersion();
        } catch (error) {
          return report('generate', 'blocked', '即梦画布 CLI 不可用。', [
            String((error && error.message) || error).slice(0, 400),
          ], '确认 dreamina-canvas 已安装并完成 auth login 后重试。', runDir);
        }
      }

      const only = args.only ? String(args.only).split(/[,，\s]+/).filter(Boolean) : [];
      const shots = plan.shots.filter((shot) => only.length === 0 || only.includes(shot.id));
      if (!shots.length) {
        return report('generate', 'blocked', `没有匹配的镜头：${args.only}`, [], '检查 03-plan.json 里的镜头 id。', runDir);
      }

      if (!dryRun && !confirmed) {
        const preview = shots
          .map((shot) => `【${shot.id} · ${shot.type}】\n${shotPrompt(plan, { ...shot, copyRu: asText(shot.copyRu) }, style)}`)
          .join('\n\n');
        return report('generate', 'warning', `生成前预览（未调用即梦）：\n\n${preview}`, [
          '把提示词给用户确认；要改文案就改 03-plan.json 的 copyRu，要改画面就调整这里的方向。',
        ], '用户确认或修改后，再调用 ouzan_generate { confirmed: true } 生成。', runDir);
      }

      const overLimit = shots.filter((shot) => (attempts[shot.id] || 0) >= 2);
      if (overLimit.length) {
        return report('generate', 'blocked', `以下镜头已重试 2 次，需要用户决定：${overLimit.map((shot) => shot.id).join(', ')}`, [
          '同一镜头超过重试上限，继续生成可能浪费积分。',
        ], '换参考图、换提示词方向或人工修图后，再让用户确认是否重试。', runDir);
      }

      const outputDir = path.join(runDir, 'outputs');
      mkdirSync(outputDir, { recursive: true });
      const jobs = [];

      for (const shot of shots) {
        const job = {
          id: shot.id,
          type: shot.type,
          ratio: shot.ratio,
          copyRu: shot.copyRu || '',
          imagePrompt: '',
          file: '',
          status: 'pending',
          error: '',
        };
        try {
          if (!job.copyRu && !dryRun) {
            let answer;
            try {
              answer = await ctx.userQuestions.ask({
                questions: [{
                  id: 'ouzan-copy',
                  header: '缺少俄语文案',
                  question: `${shot.type}（${shot.id}）没有俄语文案，直接生成会缺少画面文字。你希望怎么处理？`,
                  options: [
                    { label: '跳过这张', description: '继续生成其他镜头，这张留空。' },
                    { label: '停止，我先补 03-plan.json', description: '补齐 copyRu 后重跑生成。' },
                  ],
                }],
                ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
                signal: exec.signal,
              });
            } catch (error) {
              return report('generate', 'blocked', '用户取消了缺少俄语文案的确认。', [
                String((error && error.message) || error).slice(0, 200),
              ], '补齐 03-plan.json 的 copyRu 后重跑。', runDir);
            }
            const chosen = (answer.answers && answer.answers[0] && answer.answers[0].selected) || [];
            if (chosen.some((item) => String(item).startsWith('停止'))) {
              return report('generate', 'blocked', '用户选择先补齐俄语文案。', ['有镜头缺少 copyRu。'], '在 03-plan.json 补齐 copyRu 后重跑。', runDir);
            }
            job.status = 'skipped';
            job.error = '缺少俄语文案，已按用户选择跳过';
            jobs.push(job);
            continue;
          }
          job.imagePrompt = shotPrompt(plan, { ...shot, copyRu: job.copyRu }, style);
          if (dryRun) {
            job.status = 'dry-run';
            jobs.push(job);
            continue;
          }
          job.file = await generateImage({
            prompt: job.imagePrompt,
            ratio: shot.ratio === '1:1' ? '1:1' : '3:4',
            output: path.join(outputDir, `${shot.id}.png`),
            title: `${shot.type}-${shot.id}`,
            referenceImage: (shot.references || [])[0],
          });
          job.status = 'ok';
          attempts[shot.id] = (attempts[shot.id] || 0) + 1;
        } catch (error) {
          job.status = 'failed';
          job.error = String((error && error.message) || error).slice(0, 500);
        }
        jobs.push(job);
      }

      const record = {
        offerId,
        generatedAt: new Date().toISOString(),
        dryRun,
        attempts,
        api: {
          image: { provider: 'dreamina-canvas', version: cli || 'unknown' },
        },
        jobs,
      };
      const jsonPath = path.join(runDir, '04-generate.json');
      writeFileSync(jsonPath, JSON.stringify(record, null, 2), 'utf8');
      writeFileSync(path.join(runDir, '04-generate.md'), renderRecord(record), 'utf8');

      const ok = jobs.filter((job) => job.status === 'ok').length;
      const failed = jobs.filter((job) => job.status === 'failed').length;
      if (failed) findings.push(`${failed} 个镜头生成失败，见 04-generate.json 的 error。`);
      if (dryRun) findings.push('这是 dryRun 预览，没有调用外部 API。');

      return report(
        'generate',
        failed ? 'warning' : 'ready',
        `生成阶段（${offerId}）：${jobs.length} 个镜头，成功 ${ok}，失败 ${failed}${dryRun ? '，dry-run' : ''}。`,
        findings,
        '检查 outputs/ 里的图片与 04-generate.json，然后进入校验阶段。',
        runDir,
        jsonPath,
      );
    },
  });
}

function renderRecord(record) {
  const lines = [
    `# 生成记录 · ${record.offerId}`,
    '',
    `- 时间：${record.generatedAt}`,
    `- dryRun：${record.dryRun}`,
    `- 图像：${record.api.image.provider} ${record.api.image.version}`,
    '',
    '| 镜头 | 类型 | 状态 | 文案 | 文件 |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...record.jobs.map((job) => `| ${job.id} | ${job.type} | ${job.status} | ${job.copyRu || '（空）'} | ${job.file ? path.basename(job.file) : '-'} |`),
  ];
  return lines.join('\n');
}

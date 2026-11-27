import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** 五阶段产物统一落在工作区的这个目录下。 */
export const RUN_ROOT = 'agent-runs';

/** 阶段标识，顺序即流水线顺序。 */
export const STAGES = ['collect', 'understand', 'plan', 'generate', 'verify'];

/** 每个阶段写入的产物文件名。 */
export const STAGE_FILES = {
  collect: '01-collect.json',
  understand: '02-understand.md',
  plan: '03-plan.md',
  generate: '04-generate.md',
  verify: '05-verify.md',
};

/** 工具统一返回结构，六个阶段共用。 */
export const REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    stage: { type: 'string', description: '阶段标识。' },
    status: { type: 'string', enum: ['ready', 'warning', 'blocked'], description: 'ready 可继续；warning 有缺口但可继续；blocked 必须先补齐。' },
    summary: { type: 'string', description: '阶段结论与关键信息摘要。' },
    findings: { type: 'array', items: { type: 'string' }, description: '逐条发现，含缺失项与风险。' },
    next: { type: 'string', description: '进入下一阶段前必须完成的事。' },
    runDir: { type: 'string', description: '本商品的工作目录绝对路径。' },
    savedTo: { type: 'string', description: '本次写入的文件绝对路径；没有写文件时为空。' },
  },
  required: ['stage', 'status', 'summary', 'findings', 'next', 'runDir'],
};

/** 所有工具共用的输出渲染。 */
export function renderReport(_args, value) {
  const lines = [value.summary];
  if (value.findings.length) lines.push('', ...value.findings.map((item) => `- ${item}`));
  if (value.next) lines.push('', `下一步：${value.next}`);
  return [{ type: 'text', text: lines.join('\n') }];
}

/** 从 1688 详情页 URL 里取出 offerId；取不到返回空串。 */
export function offerIdFromUrl(value) {
  const match = String(value || '').match(/\/offer\/([1-9]\d{5,19})\.html/);
  return match ? match[1] : '';
}

/** 解析本商品的工作目录：显式 runDir 优先（相对路径按会话目录解析），否则 `<baseDir>/agent-runs/<offerId>`。 */
export function resolveRunDir(runDir, offerId, baseDir) {
  const root = baseDir || process.cwd();
  if (runDir) return path.resolve(root, runDir);
  return path.resolve(root, RUN_ROOT, offerId || 'unassigned');
}

/**
 * 当前会话的工作目录。
 *
 * Host 进程的 `process.cwd()` 只是客户端启动目录，不是会话工作区；插件必须优先用
 * `ctx.workingDirectory.get(session)`，否则产物会落到启动目录而不是用户选的工作区。
 */
export function sessionBaseDir(ctx, exec) {
  try {
    const service = ctx && ctx.workingDirectory;
    const session = exec && exec.agent && exec.agent.session;
    const dir = service && typeof service.get === 'function' ? service.get(session) : null;
    if (typeof dir === 'string' && dir) return dir;
  } catch (_) { }
  return process.cwd();
}

/** 读取文本文件；不存在或不可读返回 null。 */
export function readText(file) {
  try {
    if (!existsSync(file) || !statSync(file).isFile()) return null;
    return readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
}

/** 读取 JSON；解析失败返回 null。 */
export function readJson(file) {
  const text = readText(file);
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** 判断一个值是否为空（null/undefined/空串/空数组/空对象）。 */
export function isEmpty(value) {
  if (value == null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/** 组装统一报告。 */
export function report(stage, status, summary, findings, next, runDir, savedTo) {
  return { stage, status, summary, findings: findings || [], next: next || '', runDir, savedTo: savedTo || '' };
}

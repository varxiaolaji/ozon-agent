import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * 即梦画布 CLI 封装（dreamina-canvas）。
 * 生成走 CLI 的画布节点，产物下载到本地；不使用任何 HTTP API 配置。
 */
const MODEL = process.env.OUZAN_IMAGE_MODEL || 'seedream_5.0_lite';

/** 解析 CLI：环境变量 → 安装器默认目录 → PATH。 */
function resolveCli() {
  const candidates = [
    process.env.OUZAN_DREAMINA_CLI,
    path.join(os.homedir(), 'bin', 'dreamina-canvas.exe'),
    'dreamina-canvas',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === 'dreamina-canvas' || existsSync(candidate)) return candidate;
  }
  return 'dreamina-canvas';
}

const CLI = resolveCli();

function run(args, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    execFile(CLI, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error((stderr || stdout || error.message || 'CLI 调用失败').slice(0, 500)));
        return;
      }
      resolve(String(stdout || ''));
    });
  });
}

function lastJson(text) {
  const lines = String(text || '').trim().split('\n').filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    try {
      return JSON.parse(lines[index]);
    } catch (_) {}
  }
  throw new Error(`CLI 输出不是 JSON：${String(text).slice(0, 300)}`);
}

async function cliJson(args) {
  const output = await run(args);
  const data = lastJson(output);
  if (data.ok !== true) throw new Error(`CLI 返回失败：${JSON.stringify(data.error || data).slice(0, 400)}`);
  return data.data || {};
}

let canvasId = '';

async function ensureCanvas() {
  if (canvasId) return canvasId;
  const current = await cliJson(['canvas', 'current', '--format', 'json']);
  const bound = current.currentCanvas && current.currentCanvas.canvas && current.currentCanvas.canvas.projectId;
  if (bound) {
    canvasId = bound;
    return canvasId;
  }
  const created = await cliJson(['canvas', 'create', '鸥赞套图', '--use', '--non-interactive', '--format', 'json']);
  const projectId = created.project && created.project.projectId;
  if (!projectId) throw new Error('创建画布失败：没有返回 projectId');
  canvasId = projectId;
  return canvasId;
}

async function uploadLocal(file, name) {
  const data = await cliJson(['resource', 'upload', '--file', file, '--name', name, '--format', 'json']);
  return data.resourceId || (data.resource && data.resource.resourceId) || '';
}

async function importImageNode(projectId, resourceId, title) {
  const data = await cliJson([
    'node', 'create', 'image',
    '--project-id', projectId,
    '--title', title,
    '--resource-id', resourceId,
    '--import-kind', 'local_upload',
    '--format', 'json',
  ]);
  return (data.node && data.node.nodeId) || data.nodeId || '';
}

async function downloadTo(url, file) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`下载参考图失败 HTTP ${response.status}`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
}

/** 生成一张图并下载到 output；有商品参考图时走图生图，保持商品外观。 */
export async function generateImage({ prompt, ratio = '1:1', output, title = '商品图', referenceImage }) {
  const projectId = await ensureCanvas();
  let ref = '';
  if (referenceImage) {
    try {
      const local = /^https?:\/\//i.test(referenceImage)
        ? await downloadTo(referenceImage, path.join(path.dirname(output), 'main-ref.jpg'))
        : referenceImage;
      const uploadedId = await uploadLocal(local, '商品参考图');
      if (uploadedId) {
        const nodeId = await importImageNode(projectId, uploadedId, '商品参考图');
        if (nodeId) ref = 'node:' + nodeId;
      }
    } catch (_) {
      ref = '';
    }
  }

  const args = [
    'node', 'create', 'image',
    '--project-id', projectId,
    '--mode', ref ? 'i2i' : 't2i',
    '--model', MODEL,
    '--ratio', ratio,
    '--resolution', '2K',
    '--count', '1',
    '--prompt', String(prompt).slice(0, 4000),
    '--title', String(title).slice(0, 40),
  ];
  if (ref) args.push('--ref', ref);
  args.push('--run', '--non-interactive', '--format', 'json');
  const created = await cliJson(args);
  const submitId = created.submission && created.submission.submitId;
  if (!submitId) throw new Error('生成提交失败：没有返回 submitId');

  const waited = await cliJson(['operation', 'wait', submitId, '--project-id', projectId, '--format', 'json']);
  const resourceId = waited.resourceId
    || (waited.resources && waited.resources[0] && waited.resources[0].resourceId)
    || (waited.resource && waited.resource.resourceId);
  if (!resourceId) throw new Error('等待完成但没有返回 resourceId');

  mkdirSync(path.dirname(output), { recursive: true });
  try {
    if (existsSync(output)) unlinkSync(output);
  } catch (_) {}
  await cliJson(['resource', 'download', resourceId, '--project-id', projectId, '--output', output, '--format', 'json']);
  return output;
}

/** CLI 是否可用（不触发网络）。 */
export async function cliVersion() {
  const data = await cliJson(['version', '--format', 'json']);
  return data.version || 'unknown';
}

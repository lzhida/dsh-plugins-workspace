/**
 * 构建闸门的纯逻辑：源码级预检、构建输出结构化解析、clean 目标解析。
 *
 * ## 纪律
 *
 * - 预检**只告警、不阻断**：VitePress 版本的配置字段千差万别，源码级正则最多
 *   给出提示，绝不能替用户决定「不能构建」。
 * - 不执行用户配置源码——`config.mts` 是任意 TS/JS，只能按文本解析，require/eval
 *   等于在插件进程里跑用户代码。
 * - clean 的删除路径必须「解析后仍在 docsRoot 内」且只能是
 *   `.vitepress/dist` / `.vitepress/cache` 两个固定目标；绝对路径、`..` 越界、
 *   其他一律拒绝。
 *
 * @module dsh-vitepress/build
 */
import { realpathSync } from 'node:fs';
import { access, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import { isAbsoluteRoot, isEscapingDocsRoot } from './store.ts';

/** 预检发现：code 稳定，message 给人看。 */
export interface PreflightFinding {
  code: string;
  message: string;
}

/** 可注入的文件访问面（测试用）。 */
export interface PreflightDeps {
  readText?: (path: string) => Promise<string>;
  exists?: (path: string) => Promise<boolean>;
  listMarkdown?: (docsRootAbs: string) => Promise<string[]>;
}

/** 去掉 TS/JS 行注释与块注释，避免注释里的关键字误触发预检。 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 取字符串字面量的值；没写字符串字面量时返回 undefined。 */
function stringLiteral(source: string, key: string): string | undefined {
  const match = new RegExp(`\\b${key}\\s*:\\s*(['"\`])([^'"\`]*)\\1`).exec(
    source,
  );
  return match?.[2];
}

/**
 * 解析 config 源码的预检项。
 *
 * 只认源码文本，不执行。所有发现都是告警级别的。
 */
export function analyzeConfigSource(source: string): string[] {
  const text = stripComments(source);
  const warnings: string[] = [];

  const base = stringLiteral(text, 'base');
  if (base !== undefined && (!base.startsWith('/') || !base.endsWith('/'))) {
    warnings.push(
      `base=${JSON.stringify(base)} 应以 / 开头并以 / 结尾，否则静态资源路径可能错位。`,
    );
  }

  if (!/\bfavicon\s*:/.test(text) && !/\bhead\s*:/.test(text)) {
    warnings.push(
      '配置没有 favicon / head 声明，站点图标与自定义 head 可能缺失。',
    );
  }

  if (!/\blang\s*:/.test(text) && !/\blocales\s*:/.test(text)) {
    warnings.push('配置没有 lang / locales 声明，页面语言属性可能不正确。');
  }

  return warnings;
}

/** 解析首页 frontmatter：home 布局但缺 hero 时告警。 */
export function analyzeHomeSource(source: string): string[] {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1];
  if (frontmatter === undefined) return [];
  if (!/^\s*layout\s*:\s*['"]?home\b/m.test(frontmatter)) return [];
  if (!/^\s*hero\s*:/m.test(frontmatter)) {
    return ['首页 index.md 使用 layout: home 但没有 hero，首页会缺少主视觉。'];
  }
  return [];
}

/** 默认文件访问面。 */
const defaultDeps: Required<PreflightDeps> = {
  readText: (path: string) => readFile(path, 'utf8'),
  exists: async (path: string) => {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  listMarkdown: async (docsRootAbs: string) => {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === '.vitepress' || entry.name === 'node_modules')
          continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.endsWith('.md')) found.push(full);
      }
    };
    await walk(docsRootAbs);
    return found;
  },
};

/**
 * VitePress 配置文件候选名，按优先级排列。
 *
 * 与 `vitepress_init` 生成的 `config.mts` 对齐，但构建闸门不依赖 init 工具，
 * 独立扫描以免和别的工具耦合。
 */
export const CONFIG_CANDIDATES: readonly string[] = [
  'config.mts',
  'config.ts',
  'config.mjs',
  'config.js',
];

/**
 * 找到 docsRoot 下真实存在的 VitePress 配置文件。
 *
 * 一个都没找到时返回默认的 `config.mts` 路径——预检会把它报成「未找到配置」，
 * 这比返回一个假路径更诚实。
 *
 * @param root 项目根绝对路径。
 * @param docsRoot 文档目录（相对 root）。
 * @param deps 可注入的文件访问面。
 */
export async function resolveConfigPath(
  root: string,
  docsRoot: string,
  deps: Pick<PreflightDeps, 'exists'> = {},
): Promise<string> {
  const exists = deps.exists ?? defaultDeps.exists;
  const vitepressDir = join(resolve(root, docsRoot), '.vitepress');
  for (const name of CONFIG_CANDIDATES) {
    const candidate = join(vitepressDir, name);
    if (await exists(candidate).catch(() => false)) return candidate;
  }
  return join(vitepressDir, 'config.mts');
}

/**
 * 构建前预检：只返回告警，永不抛错阻断构建。
 *
 * @param root 项目根绝对路径。
 * @param docsRoot 文档目录（相对 root）。
 * @param configPath 配置文件绝对路径。
 * @param deps 可注入的文件访问面。
 */
export async function runPreflight(
  root: string,
  docsRoot: string,
  configPath: string,
  deps: PreflightDeps = {},
): Promise<PreflightFinding[]> {
  const readText = deps.readText ?? defaultDeps.readText;
  const exists = deps.exists ?? defaultDeps.exists;
  const listMarkdown = deps.listMarkdown ?? defaultDeps.listMarkdown;
  const docsRootAbs = resolve(root, docsRoot);
  const findings: PreflightFinding[] = [];
  const add = (code: string, message: string): void => {
    findings.push({ code, message });
  };

  let configSource: string | undefined;
  try {
    configSource = await readText(configPath);
  } catch {
    add('config-missing', `未找到 ${configPath}，将使用 VitePress 默认配置。`);
  }

  if (configSource !== undefined) {
    for (const message of analyzeConfigSource(configSource)) {
      add('config', message);
    }
    if (/\bsidebar\s*:/.test(stripComments(configSource))) {
      // 有 sidebar 声明就不必再提示。
    } else {
      const pages = await listMarkdown(docsRootAbs).catch(() => [] as string[]);
      if (pages.length > 1) {
        add(
          'sidebar',
          `发现 ${pages.length} 个 Markdown 页面但配置没有 sidebar，多页站点可能缺少侧边导航。`,
        );
      }
    }
  }

  try {
    const home = await readText(join(docsRootAbs, 'index.md'));
    for (const message of analyzeHomeSource(home)) add('home-hero', message);
  } catch {
    // 没有 index.md 不算错误——可能站点首页叫 README.md 或另有入口。
  }

  for (const name of ['vercel.json', 'netlify.toml']) {
    if (await exists(join(root, name)).catch(() => false)) {
      add(
        'deploy-config',
        `发现 ${name}，部署前请核对 base 与部署路径是否一致。`,
      );
    }
  }
  if (await exists(join(root, '.github', 'workflows')).catch(() => false)) {
    add(
      'deploy-config',
      '发现 .github/workflows，部署前请核对 base 与部署路径是否一致。',
    );
  }

  return findings;
}

/** 构建输出的结构化解析结果。 */
export interface ParsedBuildOutput {
  warnings: string[];
  deadLinks: string[];
  errors: string[];
  stderrTail: string;
  stdoutTail: string;
}

/** 保留尾部摘要，避免把整段构建日志塞进工具返回。 */
function tail(text: string, limit = 4000): string {
  return text.length <= limit ? text : text.slice(-limit);
}

/**
 * 去掉 ANSI 转义序列。
 *
 * VitePress 构建日志默认带颜色，控制码会破坏行首匹配（`(!)`、`✖`），
 * 也会把不可见字符塞进工具返回值。
 */
const ANSI_PATTERN = new RegExp(String.raw`\u001B\[[0-9;]*[A-Za-z]`, 'g');

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

/**
 * 结构化解析 stdout/stderr。
 *
 * VitePress 的 warning/dead link 文案随版本变化，这里用宽松匹配：
 * 命中关键字的行整行收集；死链区块内的列表项逐条收集（区块标题不计入），兼容箭头与不带箭头的裸路径两种形态。
 */
export function parseBuildOutput(
  stdout: string,
  stderr: string,
): ParsedBuildOutput {
  const warnings: string[] = [];
  const deadLinks: string[] = [];
  const errors: string[] = [];
  const cleanStdout = stripAnsi(stdout);
  const cleanStderr = stripAnsi(stderr);
  const lines = [...cleanStdout.split(/\r?\n/), ...cleanStderr.split(/\r?\n/)];

  let inDeadLinkBlock = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length === 0) {
      // 空行代表一个区块结束，避免后续段落被误收进死链。
      inDeadLinkBlock = false;
      continue;
    }

    // VitePress 1.x 构建失败时逐条打印的形态：
    // `(!) Found dead link ./missing in file guide/intro.md`。
    // 这一行同时命中 `(!)` 的 warning 规则，必须在 warning 判定之前拦下，
    // 否则真实死链会被记成一条 warning、`deadLinks` 永远是空数组。
    const found = /Found dead link\s+(\S+)\s+in file\s+(\S+)/i.exec(line);
    if (found !== null) {
      deadLinks.push(`${found[2]} -> ${found[1]}`);
      continue;
    }

    // 区块标题本身不是死链，只作为进入区块的信号。
    if (/dead\s*links?\b/i.test(line)) {
      inDeadLinkBlock = true;
      continue;
    }
    // 区块内的列表项一律收集：VitePress 各版本既输出 `x -> y`，
    // 也输出不带箭头的裸路径，二者都要算作一条死链。
    if (inDeadLinkBlock && /^\s*[-*]\s+\S/.test(line)) {
      deadLinks.push(line.replace(/^\s*[-*]\s+/, ''));
      continue;
    }
    // 其它非空行（非标题、非列表项）意味着死链区块结束。
    inDeadLinkBlock = false;

    if (/\bwarn(?:ing)?\b/i.test(line) || /^\(!\)/.test(line)) {
      warnings.push(line);
      continue;
    }
    if (/\berror\b|^\s*✖/i.test(line)) {
      errors.push(line);
    }
  }

  return {
    warnings,
    deadLinks,
    errors,
    stderrTail: tail(stderr),
    stdoutTail: tail(stdout),
  };
}

/** 失败时固定给出的四条常见原因，便于模型据日志逐条排查。 */
export const BUILD_FAILURE_CAUSES: readonly string[] = [
  'VitePress 版本不匹配（确认项目内 vitepress 版本与 Node 版本兼容）',
  '配置语法错误（检查 .vitepress/config.mts）',
  '资源缺失（检查 Markdown 里的图片、链接与静态资源路径）',
  '依赖未安装（在项目根执行 pnpm install / pnpm add -D vitepress）',
];

/** clean 目标：枚举名 → docsRoot 下的相对路径。 */
const CLEAN_RELATIVE: Record<'dist' | 'cache', string> = {
  dist: '.vitepress/dist',
  cache: '.vitepress/cache',
};

/** clean 的解析结果。 */
export type CleanTarget = 'all' | 'dist' | 'cache';

/**
 * realpath 解析；目标不存在（如还没构建过）时回退文本路径本身。
 * 用于把 symlink / junction 还原成真实位置后再做越界判定。
 */
function realpathOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * 解析 clean 的 target 参数；绝对路径、`..`、分隔符或其他值一律拒绝。
 *
 * @returns 规范化后的目标，或错误信息（含「越界」字样）。
 */
export function parseCleanTarget(
  raw: unknown,
): { ok: true; target: CleanTarget } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true, target: 'all' };
  if (typeof raw !== 'string') {
    return {
      ok: false,
      message: 'clean 的 target 必须是 dist / cache / all 之一。',
    };
  }
  const value = raw.trim().replace(/^\.\//, '');
  if (value === 'all' || value === 'dist' || value === 'cache') {
    return { ok: true, target: value };
  }
  if (value === CLEAN_RELATIVE.dist) return { ok: true, target: 'dist' };
  if (value === CLEAN_RELATIVE.cache) return { ok: true, target: 'cache' };
  if (
    isAbsolute(raw) ||
    isAbsoluteRoot(raw) ||
    raw.includes('..') ||
    /[\\/]/.test(raw)
  ) {
    return {
      ok: false,
      message: `clean 目标越界：只允许 .vitepress/dist 与 .vitepress/cache（收到 ${JSON.stringify(raw)}）。`,
    };
  }
  return {
    ok: false,
    message: `clean 目标只允许 dist / cache / all（收到 ${JSON.stringify(raw)}）。`,
  };
}

/**
 * 解析 clean 真正要删的绝对路径，并逐个验证仍在 docsRoot 内。
 *
 * 判定基于 **realpath 后的真实位置**：若 `.vitepress`（或其上层）是指向
 * docsRoot 之外的 symlink / junction，纯文本的 relative 校验会放行，rm
 * 就会穿出 docsRoot 删掉外部目录——先还原真实路径再校验。
 *
 * @throws Error 当 root/docsRoot 非法或解析后越界。
 */
export function resolveCleanPaths(
  root: string,
  docsRoot: string,
  target: CleanTarget,
): { docsRootAbs: string; paths: string[] } {
  if (!isAbsoluteRoot(root)) {
    throw new Error(`root 必须是绝对路径（收到 ${JSON.stringify(root)}）。`);
  }
  if (isEscapingDocsRoot(docsRoot)) {
    throw new Error(
      `clean 目标越界：docsRoot ${JSON.stringify(docsRoot)} 不是位于项目根内的相对路径。`,
    );
  }
  const docsRootAbs = resolve(root, docsRoot);
  const realDocsRoot = realpathOrSelf(docsRootAbs);
  const realVpDir = realpathOrSelf(resolve(realDocsRoot, '.vitepress'));
  const vpRel = relative(realDocsRoot, realVpDir);
  if (
    vpRel === '' ||
    isAbsolute(vpRel) ||
    vpRel.startsWith('..') ||
    vpRel.includes(`..`)
  ) {
    throw new Error(
      `clean 目标越界：${realVpDir} 不在 docsRoot（${realDocsRoot}）内。`,
    );
  }
  const names: Array<'dist' | 'cache'> =
    target === 'all' ? ['dist', 'cache'] : [target];
  const paths = names.map((name) => {
    const candidate = realpathOrSelf(
      resolve(realDocsRoot, CLEAN_RELATIVE[name]),
    );
    const rel = relative(realDocsRoot, candidate);
    if (
      rel === '' ||
      isAbsolute(rel) ||
      rel.startsWith('..') ||
      rel.includes(`..`)
    ) {
      throw new Error(
        `clean 目标越界：${candidate} 不在 docsRoot（${realDocsRoot}）内。`,
      );
    }
    return candidate;
  });
  // 返回 realpath 后的 docsRoot，与 paths 同源，调用方据此算相对路径不会错位。
  return { docsRootAbs: realDocsRoot, paths };
}

/**
 * VitePress 项目检测纯函数（卡 1）。
 *
 * 设计要点（用户 2026-12-01 裁定）：检测不能只看「有没有 vitepress 依赖」——
 * 不同项目架构差异极大（monorepo 子包、非标准 docs 目录、Vue vs 纯 TS），
 * 故本模块综合三路信号 + 一路上下文信号，并接受调用方 hints 补足盲区：
 *
 *   1. dependency 信号：根（或 hints 指定的子包）package.json 的
 *      dependencies / devDependencies / peerDependencies 里是否有 vitepress；
 *   2. structure 信号：`.vitepress/config.{mts,ts,js,mjs}` 是否存在；
 *   3. script 信号：docs:dev / docs:build / docs:preview 脚本值里
 *      `vitepress dev|build|preview <dir>` 的反解；
 *   4. context 信号（仅展示，不参与 hasVitepress 判定）：projectKind
 *      = vue / other，来自 vue / @vitejs/plugin-vue 依赖或根目录浅层 .vue 文件。
 *
 * 返回体是本系列的数据契约：卡 4 的 vitepress_detect 工具、引导链路与
 * bootstrap 决策都消费这里的字段，**字段名与语义不得随意变更**。
 *
 * 文件系统访问一律经注入的 {@link DetectFs} 读接口（便于单测，不需要真磁盘）；
 * 探测范围有硬边界：只探根、`docs/`、`hints.docsRoot` 与 `hints.packageDirs`
 * 这几处，**绝不做全树递归**（大仓性能红线）。
 *
 * @module dsh-vitepress/detect
 */
import { readFile, readdir } from 'node:fs/promises';

/** 检测置信度：none = 判定为「不是 VitePress 项目」。 */
export type DetectConfidence = 'high' | 'medium' | 'low' | 'none';

/** 项目类型上下文信号（仅展示，不作门禁）。 */
export type ProjectKind = 'vue' | 'other';

/** 单条命中信号（供工具返回体与引导文案引用）。 */
export interface DetectSignal {
  /** 信号类别。 */
  kind: 'dependency' | 'structure' | 'script' | 'context';
  /** 人类可读说明（中文，直接进工具返回体）。 */
  detail: string;
  /** 相关文件/目录路径（相对项目根，无关联时为 null）。 */
  path: string | null;
}

/** 检测结果（卡 4 起的数据契约，字段稳定）。 */
export interface DetectResult {
  /** 是否判定为 VitePress 项目（三路信号任一命中即 true）。 */
  hasVitepress: boolean;
  /** 置信度：三路齐备 high、两路 medium、单路 low、无命中 none。 */
  confidence: DetectConfidence;
  /** 承载 .vitepress 的项目根（相对入参 root；'.' 表示就是入参 root 本身）。 */
  projectRoot: string;
  /** 文档源目录（相对 projectRoot；'.' 表示项目根即文档根）。 */
  docsRoot: string | null;
  /** 命中的配置文件路径（相对入参 root；无命中为 null）。 */
  configPath: string | null;
  /** 项目类型上下文信号。 */
  projectKind: ProjectKind;
  /** 全部命中信号（按探测顺序）。 */
  signals: DetectSignal[];
  /** 实际用到的 hints 键（便于排查「为什么和预期不一致」）。 */
  hintsUsed: string[];
  /** 实际探测过的候选目录（`<projectRoot>|<docsRoot>`），便于排查。 */
  probed: string[];
}

/**
 * 调用方提示：补足「检测纯函数看不到」的项目知识。
 *
 * 全部可选——不传时按默认探测（根 + docs/）；传了就在默认之外追加探测点。
 */
export interface DetectHints {
  /** 文档源目录（相对项目根），如 'docs'、'website'、'packages/site/docs'。 */
  docsRoot?: string;
  /**
   * monorepo 子包目录（相对入参 root）：每个子包按独立项目根探测
   * （先 `<pkg>/docs/.vitepress`，再 `<pkg>/.vitepress`）。上限 10 个。
   */
  packageDirs?: string[];
}

/**
 * 检测用文件系统读接口（注入式）。
 *
 * 路径统一用**正斜杠**分隔（Windows 上 Node fs 同样接受），实现方负责
 * 把入参原样交给 fs 层；文件/目录不存在返回 null，**不抛错**。
 */
export interface DetectFs {
  /** 读文本文件；不存在或不可读返回 null。 */
  readFile(path: string): Promise<string | null>;
  /** 列目录条目名（非递归）；不存在返回 null。 */
  readDir(path: string): Promise<string[] | null>;
}

/** 支持的配置文件扩展名（顺序即探测优先级）。 */
export const CONFIG_EXTENSIONS = ['mts', 'ts', 'js', 'mjs'] as const;

/** 视为「文档脚本」的 npm script 名。 */
export const DOC_SCRIPT_NAMES = [
  'docs:dev',
  'docs:build',
  'docs:preview',
] as const;

/** VitePress CLI 子命令集合（脚本反解用）。 */
const VITEPRESS_SUBCOMMANDS = new Set(['dev', 'build', 'preview']);

/** hints.packageDirs 上限（防呆：不让调用方把全仓子包灌进来）。 */
const MAX_PACKAGE_DIRS = 10;

/** 根目录浅层 .vue 文件的展示上限（context 信号只做抽样说明）。 */
const MAX_VUE_SAMPLE = 3;

/** 统一路径分隔符并去掉首尾多余分隔符（内部路径一律正斜杠）。 */
function normalizePath(input: string): string {
  const slashed = input.replace(/\\/g, '/');
  const collapsed = slashed.replace(/\/{2,}/g, '/');
  if (collapsed === '/') return '/';
  return collapsed.replace(/\/+$/, '');
}

/** 拼接正斜杠路径（空段与 '.' 段自动跳过）。 */
function joinPath(base: string, ...segments: string[]): string {
  let out = normalizePath(base);
  if (out === '.') out = '';
  for (const raw of segments) {
    const segment = normalizePath(raw).replace(/^\/+/, '');
    if (segment.length === 0 || segment === '.') continue;
    out = out === '' ? segment : `${out}/${segment}`;
  }
  return out === '' ? '.' : out;
}

/** 相对路径归一：'./docs' → 'docs'，'' → '.'。 */
function normalizeRelative(input: string): string {
  const normalized = normalizePath(input).replace(/^\/+/, '');
  return normalized.length === 0 ? '.' : normalized;
}

/** 解析 JSON 文本；解析失败返回 null（损坏的 package.json 不抛错）。 */
function parseJsonObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** 取对象型字段；非对象返回空对象。 */
function objectField(
  source: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = source[key];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/** 取字符串型字段；非字符串返回 null。 */
function stringField(
  source: Record<string, unknown>,
  key: string,
): string | null {
  const value = source[key];
  return typeof value === 'string' ? value : null;
}

/** 三个依赖字段里是否声明了某包（任一即命中）。 */
function declaredIn(
  pkg: Record<string, unknown>,
  dependencyName: string,
): string | null {
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = objectField(pkg, field);
    if (typeof deps[dependencyName] === 'string') return field;
  }
  return null;
}

/**
 * 按空白切分脚本值，但保留引号包裹的片段为一个 token（`"my docs"` 不拆开）。
 *
 * @param value npm script 的字符串值。
 * @returns token 列表（引号已剥离）。
 */
function tokenizeScript(value: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (const char of value.trim()) {
    if (quote !== null) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/**
 * 从 npm script 值反解 VitePress 子命令与文档目录。
 *
 * 识别形态（官方 `vitepress init` 生成的就是第一种）：
 *   `vitepress dev docs` / `vitepress build docs` / `vitepress preview docs`
 *   `vitepress dev`（无目录参数 = 当前目录）
 * 也接受带路径前缀的写法（`node_modules/.bin/vitepress dev docs`），
 * 以及子命令后带选项的写法（`vitepress dev --port 5173 docs`）。
 *
 * @param scriptValue npm script 的字符串值。
 * @returns 命中的子命令与目录（无目录参数时 docsRoot 为 '.'）；非 VitePress 脚本返回 null。
 */
export function parseVitepressScript(
  scriptValue: string,
): { command: string; docsRoot: string } | null {
  const tokens = tokenizeScript(scriptValue);
  const vitepressIndex = tokens.findIndex((token) => {
    const bare = token.replace(/\.(cmd|exe|ps1)$/i, '');
    return (
      bare === 'vitepress' ||
      bare.endsWith('/vitepress') ||
      bare.endsWith('\\vitepress')
    );
  });
  if (vitepressIndex < 0) return null;
  const command = tokens[vitepressIndex + 1];
  if (command === undefined || !VITEPRESS_SUBCOMMANDS.has(command)) {
    return null;
  }
  // 子命令之后可能跟选项（--port 5173 之类）：跳过以 '-' 开头的 token，
  // 取第一个非选项 token 作为文档目录。
  for (let index = vitepressIndex + 2; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) break;
    if (token.startsWith('-')) {
      // 选项可能带独立取值（--port 5173）：纯数字取值一并跳过。
      const next = tokens[index + 1];
      if (next !== undefined && /^\d+$/.test(next)) index += 1;
      continue;
    }
    return { command, docsRoot: normalizeRelative(token) };
  }
  return { command, docsRoot: '.' };
}

/** 一个探测候选：项目根 + 该根下的文档目录。 */
interface ProbeCandidate {
  projectRoot: string;
  docsRoot: string;
}

/** 组装探测候选（去重 + 有界）。 */
function buildCandidates(hints: DetectHints | undefined): ProbeCandidate[] {
  const candidates: ProbeCandidate[] = [];
  const push = (projectRoot: string, docsRoot: string): void => {
    const normalizedProject = normalizeRelative(projectRoot);
    const normalizedDocs = normalizeRelative(docsRoot);
    const key = `${normalizedProject}|${normalizedDocs}`;
    if (
      candidates.some((item) => `${item.projectRoot}|${item.docsRoot}` === key)
    ) {
      return;
    }
    candidates.push({
      projectRoot: normalizedProject,
      docsRoot: normalizedDocs,
    });
  };

  // 显式 hint 优先：调用方比纯函数更懂项目结构。
  if (hints?.docsRoot !== undefined && hints.docsRoot.trim().length > 0) {
    push('.', hints.docsRoot);
  }
  // 官方默认布局。
  push('.', 'docs');
  // monorepo 子包：先猜 <pkg>/docs，再猜子包根即文档根。
  for (const pkg of (hints?.packageDirs ?? []).slice(0, MAX_PACKAGE_DIRS)) {
    if (pkg.trim().length === 0) continue;
    push(pkg, 'docs');
    push(pkg, '.');
  }
  // 兜底：项目根即文档根（`vitepress dev .` 形态）。
  push('.', '.');
  return candidates;
}

/** 计算置信度。 */
function confidenceOf(
  dependency: boolean,
  structure: boolean,
  script: boolean,
): DetectConfidence {
  const hits = [dependency, structure, script].filter(Boolean).length;
  if (hits === 0) return 'none';
  if (hits === 3) return 'high';
  if (hits === 2) return 'medium';
  return 'low';
}

/**
 * 检测一个目录是否为 VitePress 项目。
 *
 * @param root 项目根（绝对路径或相对路径均可；内部只做字符串拼接）。
 * @param fs 注入的文件系统读接口。
 * @param hints 可选提示（docsRoot / packageDirs），用于非标准布局。
 * @returns 检测结果；任何一步失败都降级为「该信号未命中」，绝不抛错。
 */
export async function detectVitePressProject(
  root: string,
  fs: DetectFs,
  hints?: DetectHints,
): Promise<DetectResult> {
  const signals: DetectSignal[] = [];
  const hintsUsed: string[] = [];
  const probed: string[] = [];
  const candidates = buildCandidates(hints);
  if (hints?.docsRoot !== undefined && hints.docsRoot.trim().length > 0) {
    hintsUsed.push('docsRoot');
  }
  if ((hints?.packageDirs ?? []).length > 0) hintsUsed.push('packageDirs');

  // —— 信号 1：依赖声明（根 package.json + hints 子包各自的 package.json）
  // 各项目根的 package.json 只读一次，后续信号复用同一份缓存（避免重复 IO）。
  const packages = new Map<string, Record<string, unknown> | null>();
  const packageRoots = new Set<string>(['.']);
  for (const candidate of candidates) packageRoots.add(candidate.projectRoot);
  for (const packageRoot of packageRoots) {
    packages.set(
      packageRoot,
      parseJsonObject(
        await fs.readFile(joinPath(root, packageRoot, 'package.json')),
      ),
    );
  }
  const rootPackage = packages.get('.') ?? null;

  let dependencyHit: { field: string; projectRoot: string } | null = null;
  for (const packageRoot of packageRoots) {
    const pkg = packages.get(packageRoot) ?? null;
    if (pkg === null) continue;
    const field = declaredIn(pkg, 'vitepress');
    if (field === null) continue;
    if (dependencyHit === null) {
      dependencyHit = { field, projectRoot: packageRoot };
    }
  }
  const hasDependency = dependencyHit !== null;
  if (dependencyHit !== null) {
    const where =
      dependencyHit.projectRoot === '.'
        ? '项目根 package.json'
        : `${dependencyHit.projectRoot}/package.json`;
    signals.push({
      kind: 'dependency',
      detail: `${where} 的 ${dependencyHit.field} 声明了 vitepress`,
      path: joinPath(dependencyHit.projectRoot, 'package.json'),
    });
  }

  // —— 信号 2：.vitepress 配置文件（有界探测，不做全树递归）
  let structureHit: {
    projectRoot: string;
    docsRoot: string;
    path: string;
  } | null = null;
  for (const candidate of candidates) {
    const probeKey = `${candidate.projectRoot}|${candidate.docsRoot}`;
    if (probed.includes(probeKey)) continue;
    probed.push(probeKey);
    for (const extension of CONFIG_EXTENSIONS) {
      const relativePath = joinPath(
        candidate.projectRoot,
        candidate.docsRoot,
        '.vitepress',
        `config.${extension}`,
      );
      const content = await fs.readFile(joinPath(root, relativePath));
      if (content === null) continue;
      structureHit = {
        projectRoot: candidate.projectRoot,
        docsRoot: candidate.docsRoot,
        path: normalizeRelative(relativePath),
      };
      break;
    }
    if (structureHit !== null) break;
  }
  const hasStructure = structureHit !== null;
  if (structureHit !== null) {
    signals.push({
      kind: 'structure',
      detail: `命中 VitePress 配置文件 ${structureHit.path}`,
      path: structureHit.path,
    });
  }

  // —— 信号 3：docs:* 脚本反解（根与 hints 子包的 package.json 都看）
  // 脚本命中同样要记住它属于哪个项目根：monorepo 下 docsRoot 是相对该子包
  // 的，若只回填 docsRoot 不回填 projectRoot，下游会按根目录解析而指向不存在
  // 的路径（卡 4 引导链路据此建站，会建错位置）。
  let scriptHit: {
    name: string;
    command: string;
    docsRoot: string;
    projectRoot: string;
  } | null = null;
  for (const packageRoot of packageRoots) {
    const pkg = packages.get(packageRoot) ?? null;
    if (pkg === null) continue;
    const scripts = objectField(pkg, 'scripts');
    for (const scriptName of DOC_SCRIPT_NAMES) {
      const value = stringField(scripts, scriptName);
      if (value === null) continue;
      const parsed = parseVitepressScript(value);
      if (parsed === null) continue;
      if (scriptHit === null) {
        scriptHit = { name: scriptName, ...parsed, projectRoot: packageRoot };
      }
      break;
    }
    if (scriptHit !== null) break;
  }
  const hasScript = scriptHit !== null;
  if (scriptHit !== null) {
    signals.push({
      kind: 'script',
      detail: `npm script ${scriptHit.name} = vitepress ${scriptHit.command} ${scriptHit.docsRoot}`,
      path: joinPath(scriptHit.projectRoot, 'package.json'),
    });
  }

  // —— 信号 4：项目类型上下文（vue / other，仅展示）
  let projectKind: ProjectKind = 'other';
  const vueDependency =
    rootPackage === null
      ? null
      : (declaredIn(rootPackage, 'vue') ??
        declaredIn(rootPackage, '@vitejs/plugin-vue'));
  if (vueDependency !== null) {
    projectKind = 'vue';
    signals.push({
      kind: 'context',
      detail: `根 package.json 的 ${vueDependency} 声明了 Vue 依赖`,
      path: 'package.json',
    });
  } else {
    const rootEntries = await fs.readDir(joinPath(root, '.'));
    const vueFiles = (rootEntries ?? []).filter((entry) =>
      entry.toLowerCase().endsWith('.vue'),
    );
    if (vueFiles.length > 0) {
      projectKind = 'vue';
      const sample = vueFiles.slice(0, MAX_VUE_SAMPLE).join(', ');
      signals.push({
        kind: 'context',
        detail: `根目录浅层存在 .vue 单文件组件（${sample}）`,
        path: null,
      });
    }
  }

  const hasVitepress = hasDependency || hasStructure || hasScript;

  // 文档根决策优先级：结构命中 > 脚本反解 > 依赖命中 > 显式 hint > 默认 'docs'。
  // projectRoot 必须与 docsRoot 成对回填：docsRoot 的语义是「相对 projectRoot」，
  // 只回填其一会让下游（卡 4 引导链路）在 monorepo 下按错误基准解析路径。
  let projectRoot = '.';
  let docsRoot: string | null = null;
  if (structureHit !== null) {
    projectRoot = structureHit.projectRoot;
    docsRoot = structureHit.docsRoot;
  } else if (scriptHit !== null) {
    projectRoot = scriptHit.projectRoot;
    docsRoot = scriptHit.docsRoot;
  } else if (dependencyHit !== null) {
    projectRoot = dependencyHit.projectRoot;
    docsRoot =
      hints?.docsRoot !== undefined && hints.docsRoot.trim().length > 0
        ? normalizeRelative(hints.docsRoot)
        : 'docs';
  } else if (
    hints?.docsRoot !== undefined &&
    hints.docsRoot.trim().length > 0
  ) {
    docsRoot = normalizeRelative(hints.docsRoot);
  }

  return {
    hasVitepress,
    confidence: confidenceOf(hasDependency, hasStructure, hasScript),
    projectRoot,
    docsRoot: hasVitepress ? docsRoot : null,
    configPath: structureHit === null ? null : structureHit.path,
    projectKind,
    signals,
    hintsUsed,
    probed,
  };
}

/**
 * 基于真实磁盘的 {@link DetectFs} 实现（卡 4 的 vitepress_detect 工具用）。
 *
 * 所有读操作失败（不存在、权限、损坏）都降级为 null，绝不向调用方抛错——
 * 检测是「尽力而为」的只读探测，任何 IO 异常都不应让工具调用失败。
 *
 * @returns 可直接传给 {@link detectVitePressProject} 的读接口。
 */
export function createNodeDetectFs(): DetectFs {
  return {
    async readFile(path: string): Promise<string | null> {
      try {
        return await readFile(path, 'utf8');
      } catch {
        return null;
      }
    },
    async readDir(path: string): Promise<string[] | null> {
      try {
        return await readdir(path);
      } catch {
        return null;
      }
    },
  };
}

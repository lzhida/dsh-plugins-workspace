/**
 * 一次性 `vitepress build <docsRoot>` 的进程层。
 *
 * ## 与 serve 进程层的边界
 *
 * 卡 3 的 `process.ts` 管的是**长驻** dev / build --watch 进程（有端口、有
 * 运行表）；本模块管**一次性**构建（无端口、跑完即退）。两者共用
 * `resolveVitepressEntry`（本地入口优先）与整树 kill 语义，但运行表各自独立：
 * `vitepress_serve` 的 stop 不该误杀一次性的 build，反之亦然。
 *
 * ## 生命周期
 *
 * 每次 run 把子进程登记进 active 集合；退出/超时/abort 时从集合移除并整树
 * kill。插件卸载时 `stopAll()` 由 index.ts 的 ctx.effect 调用，保证不留孤儿。
 *
 * @module dsh-vitepress/build-process
 */
import { spawn, type ChildProcess } from 'node:child_process';

import { defaultKillTree, resolveVitepressEntry } from './process.ts';
import { parseBuildOutput } from './build.ts';

/** 缺省构建超时：5 分钟。 */
export const DEFAULT_BUILD_TIMEOUT_MS = 5 * 60_000;

/**
 * 超时杀树后等待进程树退出（close 事件）的宽限；超了就兜底 settle，
 * 不让调用方在杀进程卡住时永久挂起。
 */
export const KILL_GRACE_MS = 5_000;

/** 一次性构建参数：只有 `build <docsRoot>`，绝不带 `--watch`。 */
export function buildBuildArgs(docsRoot: string): string[] {
  return ['build', docsRoot === '.' ? '.' : docsRoot];
}

/**
 * 判断 spawn 失败是不是「可执行文件/依赖根本不存在」。
 *
 * Node 找不到命令时抛的是 ENOENT（Windows 上 `shell:false` 找不到 `.cmd`
 * 包装器同样是 ENOENT），所以按 `code` 判断比抠 message 文案稳；文案只在
 * 退回到 PATH 上的全局 vitepress 时再兜一层底。
 *
 * @param error spawn 抛出的错误。
 * @param local 入口是否来自项目本地 node_modules。
 */
function isMissingExecutable(
  error: NodeJS.ErrnoException,
  local: boolean,
): boolean {
  if (error.code === 'ENOENT') return true;
  if (local) return false;
  const message = error.message.toLowerCase();
  return message.includes('enoent') || message.includes('not found');
}

/** 可注入依赖（测试用）。 */
export interface BuildManagerDeps {
  spawn?: typeof spawn;
  killTree?: (child: ChildProcess) => Promise<void>;
  now?: () => number;
  resolveEntry?: typeof resolveVitepressEntry;
  defaultTimeoutMs?: number;
}

/** 一次构建的输入。 */
export interface BuildRunInput {
  root: string;
  docsRoot: string;
  outDir: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** 一次构建的结果（JSON 可序列化）。 */
export interface BuildRunResult {
  ok: boolean;
  root: string;
  docsRoot: string;
  outDir: string;
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  /** 依赖缺失、spawn 失败等无法归到 exit code 的原因。 */
  reason?: string;
  /** vitepress 根本没跑起来（未安装 / 找不到可执行文件）。 */
  dependencyMissing: boolean;
  warnings: string[];
  deadLinks: string[];
  errors: string[];
  stderrTail: string;
  stdoutTail: string;
}

/** 构建管理器：一次构建一个子进程，支持卸载时整树清理。 */
export interface BuildManager {
  run(input: BuildRunInput): Promise<BuildRunResult>;
  stopAll(): Promise<void>;
}

/** 结果骨架；durationMs 由调用处的 now() 填充。 */
function baseResult(input: BuildRunInput, now: () => number, started: number) {
  return {
    ok: false,
    root: input.root,
    docsRoot: input.docsRoot,
    outDir: input.outDir,
    durationMs: now() - started,
    exitCode: null as number | null,
    timedOut: false,
    aborted: false,
    dependencyMissing: false,
    warnings: [] as string[],
    deadLinks: [] as string[],
    errors: [] as string[],
    stderrTail: '',
    stdoutTail: '',
  };
}

/**
 * 构造构建管理器。
 *
 * @param deps 可注入依赖；缺省使用真实 spawn / killTree / 系统时钟。
 */
export function createBuildManager(deps: BuildManagerDeps = {}): BuildManager {
  const spawnImpl = deps.spawn ?? spawn;
  const killTree = deps.killTree ?? defaultKillTree;
  const now = deps.now ?? (() => Date.now());
  const resolveEntry = deps.resolveEntry ?? resolveVitepressEntry;
  const defaultTimeoutMs = deps.defaultTimeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
  const active = new Set<ChildProcess>();

  const killActive = async (child: ChildProcess): Promise<void> => {
    // 杀树成功才移出跟踪；kill 失败时保留注册，stopAll 与卸载清理还有
    // 机会再杀。先删再杀的话，kill 一失败进程就失去跟踪变成孤儿。
    try {
      await killTree(child);
      active.delete(child);
    } catch {
      // 杀树失败：保留跟踪，交给 stopAll / 卸载清理兜底。
    }
  };

  return {
    async run(input: BuildRunInput): Promise<BuildRunResult> {
      const started = now();
      const timeoutMs =
        typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
          ? Math.max(1, Math.floor(input.timeoutMs))
          : defaultTimeoutMs;

      const entry = resolveEntry(input.root);
      const args = [...entry.leadingArgs, ...buildBuildArgs(input.docsRoot)];

      let child: ChildProcess;
      try {
        child = spawnImpl(entry.command, args, {
          cwd: input.root,
          env: process.env,
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ...baseResult(input, now, started),
          reason: `无法启动 vitepress：${message}`,
          errors: [`无法启动 vitepress：${message}`],
        };
      }
      active.add(child);

      let stdout = '';
      let stderr = '';
      let spawnError: Error | undefined;
      const MAX_CAPTURE = 200_000;
      child.stdout?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stdout = (stdout + text).slice(-MAX_CAPTURE);
      });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderr = (stderr + text).slice(-MAX_CAPTURE);
      });
      // spawn 失败必须以 error 事件处理，否则 ENOENT 变成未捕获异常杀死宿主。
      child.once('error', (error: Error) => {
        spawnError = error;
      });

      const result = await new Promise<{
        exitCode: number | null;
        timedOut: boolean;
        aborted: boolean;
      }>((resolvePromise) => {
        let settled = false;
        let timedOutIntent = false;
        let grace: ReturnType<typeof setTimeout> | undefined;
        const settle = (value: {
          exitCode: number | null;
          timedOut: boolean;
          aborted: boolean;
        }): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (grace !== undefined) clearTimeout(grace);
          input.signal?.removeEventListener('abort', onAbort);
          resolvePromise(value);
        };
        const onAbort = (): void => {
          // 成功与失败都要收口：kill 抛错时绝不能让这次调用永久挂起。
          void killActive(child).then(
            () => settle({ exitCode: null, timedOut: false, aborted: true }),
            () => settle({ exitCode: null, timedOut: false, aborted: true }),
          );
        };
        const timer = setTimeout(() => {
          timedOutIntent = true;
          void killActive(child);
          // 等 close（进程树真正退出）再收口；宽限期内还没退就兜底 settle，
          // 避免杀进程卡住时调用方无限等待。close 到达时按超时语义上报。
          grace = setTimeout(() => {
            settle({ exitCode: null, timedOut: true, aborted: false });
          }, KILL_GRACE_MS);
          grace.unref?.();
        }, timeoutMs);
        input.signal?.addEventListener('abort', onAbort);
        if (input.signal?.aborted === true) {
          onAbort();
          return;
        }
        child.once('close', (code: number | null) => {
          settle({
            // 超时路径的退出码不进结果：进程是被本工具杀掉的。
            exitCode: timedOutIntent ? null : code,
            timedOut: timedOutIntent,
            aborted: false,
          });
        });
        child.once('error', () => {
          settle({
            exitCode: null,
            timedOut: timedOutIntent,
            aborted: false,
          });
        });
      });

      active.delete(child);
      const parsed = parseBuildOutput(stdout, stderr);
      const base = baseResult(input, now, started);
      const normalized: BuildRunResult = {
        ...base,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        aborted: result.aborted,
        warnings: parsed.warnings,
        deadLinks: parsed.deadLinks,
        errors: parsed.errors,
        stderrTail: parsed.stderrTail,
        stdoutTail: parsed.stdoutTail,
      };

      if (result.aborted) {
        return { ...normalized, reason: '构建已取消（收到 abort 信号）' };
      }
      if (result.timedOut) {
        return {
          ...normalized,
          reason: `构建超过 ${timeoutMs}ms 超时，已终止整个进程树`,
          errors: [
            ...normalized.errors,
            `构建超过 ${timeoutMs}ms 超时，已终止整个进程树`,
          ],
        };
      }
      if (spawnError !== undefined) {
        const message = spawnError.message;
        const hint = entry.local
          ? ''
          : '（未在项目 node_modules 里找到 vitepress，请先在项目根执行 pnpm add -D vitepress）';
        const reason = `无法启动 vitepress：${message}${hint}`;
        // 依赖缺失是根因，必须排在解析出来的错误之前，别被埋在末尾。
        return {
          ...normalized,
          reason,
          dependencyMissing: isMissingExecutable(spawnError, entry.local),
          errors: [reason, ...normalized.errors],
        };
      }
      if (result.exitCode === 0) {
        return { ...normalized, ok: true };
      }
      if (result.exitCode === null) {
        // 没有退出码说明进程是被信号打死的（既没超时也没收到 abort）。
        const reason = '构建进程异常终止（没有退出码，可能被外部信号杀死）';
        return {
          ...normalized,
          reason,
          errors: [reason, ...normalized.errors],
        };
      }
      return {
        ...normalized,
        errors:
          normalized.errors.length > 0
            ? normalized.errors
            : [
                `构建失败，退出码 ${result.exitCode}；stderr：${normalized.stderrTail}`,
              ],
      };
    },

    async stopAll(): Promise<void> {
      const children = [...active];
      active.clear();
      await Promise.all(children.map((child) => killTree(child)));
    },
  };
}

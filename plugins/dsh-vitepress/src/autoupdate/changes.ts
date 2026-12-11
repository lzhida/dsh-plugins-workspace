/**
 * 会话变更清单采集（扩 1）。
 *
 * 「会话内有实质变更」这一过滤条件只看**工作树当前状态**，不看会话事件流：
 * 会话结束时原会话的 agent 已经死亡，事件流里的工具调用要么不可读、
 * 要么需要重建投影；`git status --porcelain` 反而是唯一稳定且可独立验证的
 * 事实来源——它回答的是「现在工作区有没有没提交的改动」。
 *
 * 所有失败（git 不存在、目录不是仓库、权限问题）都**静默跳过**：过滤条件
 * 不该因为探测失败而打扰用户，更不该把一次文档更新变成错误弹窗。
 */

import { spawn } from 'node:child_process';

/** 一次 git 命令的原始结果。 */
export interface GitCommandResult {
  stdout: string;
  stderr: string;
  /** 进程退出码；0 表示成功。 */
  code: number;
}

/** git 执行器（可注入，便于单测替换真实 git）。 */
export interface GitRunner {
  run(args: string[], cwd: string): Promise<GitCommandResult>;
}

/** 一次变更探测的结果。 */
export interface SessionChangeSet {
  /** 是否有实质变更（工作树存在未提交改动）。 */
  hasChanges: boolean;
  /** 变更文件清单（相对仓库根，git 的原始顺序）。 */
  files: string[];
  /** 探测失败时的原因（成功时为 undefined）。 */
  error?: string;
}

/** 采集用的 git 参数：porcelain 输出 + 展开未跟踪目录。 */
export const GIT_STATUS_ARGS: readonly string[] = [
  'status',
  '--porcelain=v1',
  '-uall',
];

/**
 * 解析 `git status --porcelain=v1` 的输出。
 *
 * 每行形如 `XY path`；重命名/复制形如 `XY old -> new`，取新路径。
 * 路径可能带引号（core.quotePath 默认对非 ASCII 转义），这里做一次朴素反解义。
 */
export function parsePorcelainStatus(stdout: string): string[] {
  const files: string[] = [];
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trimEnd();
    if (line.length < 4) continue;
    const rest = line.slice(3).trim();
    if (rest.length === 0) continue;
    const arrow = rest.indexOf(' -> ');
    const target = arrow >= 0 ? rest.slice(arrow + 4) : rest;
    files.push(unquotePath(target.trim()));
  }
  return files;
}

/** 去掉 git 给路径加的引号并反转义（仅覆盖常见的 `\NNN` 八进制与 `\"` `\\`）。 */
function unquotePath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"') || value.length < 2) {
    return value;
  }
  const inner = value.slice(1, -1);
  return inner.replace(/\\([0-7]{3}|["\\])/g, (_match, seq: string) => {
    if (seq === '"' || seq === '\\') return seq;
    return String.fromCharCode(Number.parseInt(seq, 8));
  });
}

/**
 * 采集工作树的变更清单。
 *
 * @param cwd 仓库根目录（会话工作区）。
 * @param runner git 执行器。
 */
export async function collectSessionChanges(
  cwd: string,
  runner: GitRunner,
): Promise<SessionChangeSet> {
  let result: GitCommandResult;
  try {
    result = await runner.run([...GIT_STATUS_ARGS], cwd);
  } catch (error: unknown) {
    return {
      hasChanges: false,
      files: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (result.code !== 0) {
    return {
      hasChanges: false,
      files: [],
      error: result.stderr.trim() || `git status 退出码 ${result.code}`,
    };
  }
  const files = parsePorcelainStatus(result.stdout);
  return { hasChanges: files.length > 0, files };
}

/**
 * 真实 git 执行器：直接起 `git` 子进程，不经过 shell。
 *
 * 不用 shell 是刻意的——`git status --porcelain` 的输出要被逐行解析，
 * 走 shell 会引入引号与转义问题。另外 Node ≥18.20.2 禁止 `shell:false`
 * 起 `.bat/.cmd`（会抛 `EINVAL`），而 `git` 在 Windows 上是 `git.exe`，
 * 不受影响。
 *
 * @param deps 可注入的 spawn（仅测试用；生产走 `node:child_process` 的默认实现）。
 * @returns git 执行器。
 */
export function createNodeGitRunner(
  deps: {
    spawn?: typeof spawn;
  } = {},
): GitRunner {
  const spawnImpl = deps.spawn ?? spawn;
  return {
    run: (args: string[], cwd: string): Promise<GitCommandResult> =>
      new Promise<GitCommandResult>((resolve, reject) => {
        const child = spawnImpl('git', args, {
          cwd,
          shell: false,
          windowsHide: true,
        });
        let stdout = '';
        let stderr = '';
        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
          stdout += chunk;
        });
        child.stderr?.on('data', (chunk: string) => {
          stderr += chunk;
        });
        // 必须挂 'error' 监听：否则 ENOENT 会以未捕获异常的形式掀翻宿主进程。
        child.on('error', (error: Error) => {
          reject(error);
        });
        child.on('close', (code: number | null) => {
          resolve({ stdout, stderr, code: code ?? 0 });
        });
      }),
  };
}

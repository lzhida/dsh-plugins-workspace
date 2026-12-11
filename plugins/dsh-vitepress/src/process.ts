/**
 * vitepress 进程管理：手动按需启动 / 停止 / 查询。
 *
 * ## 为什么用 node:child_process 而非宿主 ctx.subprocess
 *
 * 本仓先例是直接 spawn：`plugins/dsh-victauri/src/cli.ts:38-62`（`windowsHide:
 * true`、显式平台分支）与 `plugins/dsh-kanban-mode/src/harvest/git-runner.ts:197`
 * （`shell: false`、超时终止）。选它的三个理由：
 *
 * 1. **需要拿到子进程句柄**：本模块要主动 `kill` 整棵进程树（Windows 上
 *    `taskkill /T /F` 兜底），并在卸载时 `await` 到进程真的退出。宿主
 *    `ctx.subprocess` 的托管语义是「服务 dispose 时自动终止」，拿不到这个
 *    同步点，卸载可能先于进程退出完成，留下孤儿 vitepress。
 * 2. **`scrubbedParentEnv` 会剔除所有 `DSH_*`**（dsh-subprocess types:41）：
 *    vitepress 本身不依赖 DSH_*，但用户的 `.env`/代理变量语义在两条路径下
 *    不一致会很难查；直接用 `process.env` 继承父进程最符合「手动跑一条命令」
 *    的预期。
 * 3. **端口探测需要读 stdout**：`vitepress dev` 会打印 `Local: http://...`，
 *    解析它比盲猜端口可靠；托管 seam 不一定暴露流。
 *
 * ⚠️ **不要**照 cli.ts 先例去 spawn `vitepress.cmd`：Node 从 18.20.2 / 20.12.2
 * 起（CVE-2024-27980）禁止 `shell: false` 时执行 `.bat/.cmd`，会同步抛
 * `EINVAL`。本模块改走 vitepress 的 JS 入口（见 {@link resolveVitepressEntry}）。
 * cli.ts 之所以能用裸名，是因为它执行的是 `.exe`（PATHEXT 可解析），而不是
 * npm 的 `.cmd` 包装脚本。
 *
 * ## 生命周期
 *
 * 每个进程都登记在 `ctx.effect` 的清理清单里（见 `index.ts`），卸载时
 * `await` 整树 kill 完成再返回——不留孤儿 vitepress 进程。
 *
 * ## 端口
 *
 * `dev` 从 5173 起、`preview` 从 4173 起顺延探测；stdout 解析成功则用解析值，
 * 失败回退探测值。被占用就试下一个（最多 {@link PORT_PROBE_ATTEMPTS} 个）。
 *
 * @module dsh-vitepress/process
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';

import type { ProjectMode } from './store.ts';

/** dev 模式起始端口（Vite 缺省）。 */
export const DEV_BASE_PORT = 5173;

/** preview 模式起始端口（Vite preview 缺省）。 */
export const PREVIEW_BASE_PORT = 4173;

/** 端口顺延尝试次数。 */
export const PORT_PROBE_ATTEMPTS = 10;

/** 启动后等待端口就绪的上限（毫秒）。 */
export const START_TIMEOUT_MS = 30_000;

/**
 * preview（`build --watch`）的启动宽限（毫秒）。
 *
 * `build --watch` 不打印端口、也不起 HTTP 服务，等满 {@link START_TIMEOUT_MS}
 * 毫无意义——只给一段短窗口让「启动即失败」（缺依赖、配置语法错）暴露出来。
 */
export const PREVIEW_GRACE_MS = 1_500;

/** connect 探测的超时（毫秒）：本机回环，连不上会立刻 ECONNREFUSED。 */
export const PORT_CONNECT_TIMEOUT_MS = 300;

/**
 * `stopAll` 等待「启动中的 start」的上限（毫秒）。
 *
 * 不能无限期等（dev 的端口等待最长 30s，卸载会被拖住），也不能不等（迟到的
 * start 会把进程登记进一张没人再看的表）。配合 `disposed` 标志：超时后不再
 * 等，而迟到的 start 会自己杀掉子进程。
 */
export const STOP_ALL_PENDING_TIMEOUT_MS = 2_000;

/** stdout 里识别端口的正则（Vite/VitePress 输出 `Local: http://localhost:5173/`）。 */
const PORT_LINE = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/i;

/** 运行中的进程记录。 */
export interface ServeHandle {
  /** 项目根（绝对路径）。 */
  root: string;
  /** 文档目录（相对 root）。 */
  docsRoot: string;
  /** 模式。 */
  mode: ProjectMode;
  /** 实际使用的端口。 */
  port: number;
  /** 可访问 URL（preview 模式为 `undefined`——它不起 HTTP 服务）。 */
  url: string | undefined;
  /** 子进程 pid（spawn 失败时可能未定义）。 */
  pid: number | undefined;
  /** 启动时刻（ISO）。 */
  startedAt: string;
}

/** 进程管理器可注入依赖（测试用）。 */
export interface ServeManagerDeps {
  /** spawn 替身（测试用）。 */
  spawn?: typeof spawn;
  /** 端口可用性探测（测试用）。 */
  isPortFree?: (port: number) => Promise<boolean>;
  /** 时钟（测试用）。 */
  now?: () => Date;
  /** 就绪等待超时毫秒。 */
  startTimeoutMs?: number;
  /** 提示出口（缺省 console.warn）。 */
  warn?: (message: string) => void;
  /**
   * 整树 kill 实现（测试用）。缺省走平台分支：Windows `taskkill /T /F`、
   * POSIX 进程组 SIGTERM。
   */
  killTree?: (child: ChildProcess) => Promise<void>;
}

/** 进程管理器对外面。 */
export interface ServeManager {
  /**
   * 启动一个项目的 vitepress 进程（同 root 已在运行则返回既有句柄）。
   *
   * @param input 项目根、docsRoot、模式与可选偏好端口。
   * @returns 运行句柄。
   */
  start(input: {
    root: string;
    docsRoot: string;
    mode: ProjectMode;
    port?: number;
  }): Promise<ServeHandle>;
  /**
   * 停止一个项目的进程（幂等：未运行返回 false）。
   *
   * @param root 项目根。
   * @returns 是否真的停掉了进程。
   */
  stop(root: string): Promise<boolean>;
  /**
   * 查询运行状态。
   *
   * @param root 可选：只查该项目；缺省返回全部。
   * @returns 句柄数组。
   */
  status(root?: string): ServeHandle[];
  /** 停止全部进程（卸载时调用，await 到进程真的退出）。 */
  stopAll(): Promise<void>;
}

/**
 * 探测端口是否空闲。
 *
 * ## 为什么要双栈 + connect 优先
 *
 * 1. **必须同时探 `::1` 与 `127.0.0.1`**：`vitepress dev` 在 Windows 上默认只绑
 *    `::1`（实测 `Get-NetTCPConnection` 显示 `LocalAddress=::1`）。只探
 *    `127.0.0.1` 会把已占端口判成空闲 → `--strictPort` 启动失败，或 Vite 自己
 *    顺延让 url 失真。
 *
 * 2. **光 bind 不够：wildcard 占用会被漏判**。Windows 的 `SO_REUSEADDR` 语义
 *    允许特定地址与 wildcard 共存绑定，所以别人绑了 `0.0.0.0` 或 `::` 时，
 *    `bind 127.0.0.1` 与 `bind ::1` **都返回成功**，端口其实已被占。更糟的是
 *    vitepress 随后也能「绑成功」，但客户端连上去会被**旧服务应答**——用户拿到
 *    一个指向别人服务的 url。`--strictPort` 拦不住这种情况。
 *
 *    因此先做 **connect 探测**：能连上就说明有人在听（无论它绑的是特定地址还是
 *    wildcard），判定为占用。连接被拒（`ECONNREFUSED`）才说明该栈真的空闲。
 *    再用 bind 兜底，捕捉「没有监听者但端口被系统保留」的情况。
 *
 * 地址族不可用（`EADDRNOTAVAIL`/`EAFNOSUPPORT`，无 IPv6 的机器）按
 * 「该地址族不可用但不算占用」处理。
 *
 * @param port 待探测端口。
 * @returns 端口可用则为 true。
 */
export async function defaultIsPortFree(port: number): Promise<boolean> {
  type Verdict = 'free' | 'busy' | 'unsupported';

  /** connect 探测：连得上 = 有人在听。 */
  const canConnect = (host: string): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = connect({ port, host });
      const done = (result: boolean): void => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(result);
      };
      socket.setTimeout(PORT_CONNECT_TIMEOUT_MS);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
    });

  /** bind 探测：捕捉「无监听但端口被保留」与地址族不可用。 */
  const canBind = (host: string): Promise<Verdict> =>
    new Promise((resolve) => {
      const server = createServer();
      server.once('error', (error: NodeJS.ErrnoException) => {
        resolve(
          error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT'
            ? 'unsupported'
            : 'busy',
        );
      });
      server.once('listening', () => {
        server.close(() => resolve('free'));
      });
      server.listen(port, host);
    });

  const hosts = ['127.0.0.1', '::1'] as const;
  const [connections, binds] = await Promise.all([
    Promise.all(hosts.map(async (host) => canConnect(host))),
    Promise.all(hosts.map(async (host) => canBind(host))),
  ]);

  // 有人在听（含 wildcard 占用）→ 一定不可用。
  if (connections.some((connected) => connected)) return false;
  // bind 被拒 → 端口被保留或被占。
  if (binds.includes('busy')) return false;
  return binds.includes('free');
}

/**
 * 构造 `vitepress dev|build --watch` 的完整参数表。
 *
 * `preview` 模式对应「静态重建」：`vitepress build --watch`（用户裁定三下
 * preview 的语义是静态产物重建，不是 `vitepress preview` 服务）。
 *
 * `dev` 追加 `--strictPort`：否则 Vite 在端口被抢占时会自己再顺延，而我们
 * 返回给用户的 `url` 就可能是错的。端口由本模块统一分配，必须严格。
 *
 * @param mode 项目模式。
 * @param docsRoot 文档目录（相对 root）。
 * @param port dev 模式的端口（preview 忽略）。
 * @returns 完整参数数组（可直接交给 spawn）。
 */
export function buildServeArgs(
  mode: ProjectMode,
  docsRoot: string,
  port?: number,
): string[] {
  const docsArg = docsRoot === '.' ? '.' : docsRoot;
  if (mode !== 'dev') return ['build', docsArg, '--watch'];
  const args = ['dev', docsArg];
  if (port !== undefined) args.push('--port', String(port), '--strictPort');
  return args;
}

/**
 * 定位 vitepress 的可执行入口。
 *
 * ## 为什么不 spawn `vitepress.cmd`
 *
 * Windows 上 npm/pnpm 的 bin 是 `.cmd` 包装脚本，而 Node 从 18.20.2 / 20.12.2
 * 起（CVE-2024-27980）**禁止** `shell: false` 时 spawn `.bat/.cmd`——直接同步
 * 抛 `EINVAL`（本机 Node 26.3.1 实测）。改用 `shell: true` 又会把含空格的
 * docsRoot 拼进命令行，重新引入引号注入问题。
 *
 * ## 做法
 *
 * 直接起 vitepress 的 JS 入口：`<root>/node_modules/vitepress/bin/vitepress.js`，
 * 用当前 node 解释器执行。这样既绕开 `.cmd` 限制，又能命中**项目本地**安装的
 * vitepress（用户 `pnpm add -D vitepress` 后就在那儿），不依赖 PATH。
 *
 * 本地找不到时回退到 PATH 上的裸命令名（POSIX 可直接执行；Windows 上会走到
 * `error` 事件，由调用方转成明确的工具错误）。
 *
 * @param root 项目根绝对路径。
 * @param exists 文件存在性探测（测试用）。
 * @returns 可执行文件与前置参数。
 */
export function resolveVitepressEntry(
  root: string,
  exists: (path: string) => boolean = existsSync,
): { command: string; leadingArgs: string[]; local: boolean } {
  const local = join(root, 'node_modules', 'vitepress', 'bin', 'vitepress.js');
  if (exists(local)) {
    return { command: process.execPath, leadingArgs: [local], local: true };
  }
  // 回退：交给 PATH。POSIX 下裸名可用；Windows 下大概率 ENOENT，
  // 调用方会把 error 事件转成「请在项目里安装 vitepress」的明确提示。
  return { command: 'vitepress', leadingArgs: [], local: false };
}

/**
 * 杀掉子进程**整棵树**（缺省实现）。
 *
 * vitepress 会派生 esbuild 等子进程，只杀父进程会留孤儿占住端口。Windows 用
 * `taskkill /PID <pid> /T /F` 连树一起杀；POSIX 因为 spawn 时设了 `detached`，
 * 子进程是进程组长，对 `-pid` 发 SIGTERM 即可覆盖整组。
 *
 * @param child 子进程。
 */
export async function defaultKillTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.once('error', () => {
        try {
          child.kill('SIGKILL');
        } catch {
          // 进程可能已退出。
        }
        resolve();
      });
      killer.once('exit', () => resolve());
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // 进程可能已退出。
    }
  }
}

/**
 * 创建进程管理器。
 *
 * @param deps 可注入依赖。
 * @returns 管理器。
 */
export function createServeManager(deps: ServeManagerDeps = {}): ServeManager {
  const spawnImpl = deps.spawn ?? spawn;
  const isPortFree = deps.isPortFree ?? defaultIsPortFree;
  const now = deps.now ?? (() => new Date());
  const startTimeoutMs = deps.startTimeoutMs ?? START_TIMEOUT_MS;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const killTree = deps.killTree ?? defaultKillTree;
  const running = new Map<
    string,
    { handle: ServeHandle; child: ChildProcess }
  >();
  /**
   * 启动中的占位（root → 启动 promise）。
   *
   * `running.set` 要等端口就绪之后才发生，若期间同一 root 再来一次 `start`，
   * 只查 `running` 会双 spawn：两个进程抢同一个端口，后写入者覆盖前者，前者
   * 从此从表里消失变孤儿。占位让并发 `start` 复用同一个启动过程。
   */
  const pendingStarts = new Map<string, Promise<ServeHandle>>();
  /**
   * 管理器是否已停止接收新启动（`stopAll` 之后为 true）。
   *
   * `stopAll` 不能无限期等一个卡在 30s 端口超时里的 start，但又不能不等——
   * 否则那个 start 落定后会把进程登记进一张没人再看一眼的表。折中：`stopAll`
   * 立旗后只等一个短上限，而 `start` 在真正登记之前检查这个旗子，发现已停止
   * 就**自己把刚起的进程杀掉并抛错**。两条路径合起来保证「卸载后零孤儿」。
   */
  let disposed = false;

  const allocatePort = async (
    mode: ProjectMode,
    preferred: number | undefined,
  ): Promise<number> => {
    const base = mode === 'dev' ? DEV_BASE_PORT : PREVIEW_BASE_PORT;
    if (preferred !== undefined && (await isPortFree(preferred))) {
      return preferred;
    }
    for (let offset = 0; offset < PORT_PROBE_ATTEMPTS; offset += 1) {
      const candidate = base + offset;
      if (preferred !== undefined && candidate === preferred) continue;
      if (await isPortFree(candidate)) return candidate;
    }
    throw new Error(
      `端口顺延失败：${mode} 模式从 ${base} 起连续 ${PORT_PROBE_ATTEMPTS} 个端口都被占用。`,
    );
  };

  return {
    async start(input) {
      const existing = running.get(input.root);
      if (existing !== undefined) return existing.handle;

      // 并发占位：同一 root 的第二个 start 直接复用第一个的启动过程。
      const pending = pendingStarts.get(input.root);
      if (pending !== undefined) return pending;

      const starting = (async (): Promise<ServeHandle> => {
        const port = await allocatePort(input.mode, input.port);
        const entry = resolveVitepressEntry(input.root);
        const args = buildServeArgs(input.mode, input.docsRoot, port);
        const finalArgs = [...entry.leadingArgs, ...args];

        const child = spawnImpl(entry.command, finalArgs, {
          cwd: input.root,
          // 继承父进程环境：用户手动跑命令时也是这个环境。
          env: process.env,
          windowsHide: true,
          // POSIX 下让子进程成为进程组长，便于整组 kill。
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        // ⚠️ 必须立刻挂 'error'：spawn 失败（ENOENT/EACCES/EINVAL）会以
        // 'error' 事件异步抛出，没有监听器时 Node 会当成未捕获异常**直接
        // 杀掉整个宿主进程**。这是「工具失败」与「宿主崩溃」的分界。
        let spawnError: Error | undefined;
        child.once('error', (error: Error) => {
          spawnError = error;
        });

        let detectedPort: number | undefined;
        let stderrTail = '';
        const onChunk = (chunk: Buffer): void => {
          const text = chunk.toString('utf8');
          const match = PORT_LINE.exec(text);
          if (match !== null) {
            const parsed = Number.parseInt(match[1] ?? '', 10);
            if (Number.isInteger(parsed) && parsed > 0) detectedPort = parsed;
          }
        };
        child.stdout?.on('data', onChunk);
        child.stderr?.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          stderrTail = `${stderrTail}${text}`.slice(-2000);
          onChunk(chunk);
        });

        // 等就绪。dev 等 stdout 里的 `Local: http://…`（拿到真实端口）；
        // preview 跑 `build --watch`，**不打印端口也不起服务**——只给一段短
        // 宽限让启动失败（如语法错误）有机会暴露，不能空等满 30s。
        const waitMs = input.mode === 'dev' ? startTimeoutMs : PREVIEW_GRACE_MS;
        const deadline = Date.now() + waitMs;
        while (detectedPort === undefined && Date.now() < deadline) {
          if (spawnError !== undefined || child.exitCode !== null) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        if (spawnError !== undefined) {
          const hint = entry.local
            ? ''
            : '（未在项目 node_modules 里找到 vitepress，请先在项目根执行 pnpm add -D vitepress）';
          throw new Error(`无法启动 vitepress：${spawnError.message}${hint}`);
        }
        // 启动即退出（配置语法错、缺依赖）必须抛错，不能登记一个死 pid：
        // 否则 status 永远显示在跑、用户拿到的 url 点开是连接失败，而 exit
        // 事件早在挂监听器之前就发过了，running 里的条目再也不会被清掉。
        if (child.exitCode !== null) {
          const detail = stderrTail.trim();
          throw new Error(
            `vitepress 启动即退出（code=${child.exitCode}）${detail === '' ? '' : `：${detail}`}`,
          );
        }
        const actualPort = detectedPort ?? port;
        if (input.mode === 'dev' && detectedPort === undefined) {
          // 进程活着但没解析出端口：仍可用（探测值通常就是实际值），但
          // 返回的 url 不如解析值可靠，值得告警一句便于排查。
          warn(
            `vitepress 未在 ${startTimeoutMs}ms 内打印端口，按探测值 ${port} 处理；若 url 打不开请手动确认端口。`,
          );
        }

        // 卸载已经发生：不能把进程登记进一张没人再看的表，自己杀掉并报错。
        if (disposed) {
          try {
            await killTree(child);
          } catch {
            // 杀失败也不该掩盖「已卸载」这个事实。
          }
          throw new Error(
            '插件已卸载，取消本次 vitepress 启动（未留下孤儿进程）。',
          );
        }

        const handle: ServeHandle = {
          root: input.root,
          docsRoot: input.docsRoot,
          mode: input.mode,
          port: actualPort,
          // preview 是 `build --watch`，根本没有 HTTP 服务——给一个 URL 会把
          // 用户引到 404。只有 dev 才有可访问端点。
          url:
            input.mode === 'dev'
              ? `http://localhost:${actualPort}/`
              : undefined,
          pid: child.pid,
          startedAt: now().toISOString(),
        };
        running.set(input.root, { handle, child });
        child.once('exit', () => {
          // 只删自己这一条：stop 后立刻 start 会换成新 child，旧 child 的
          // exit 事件晚到时不能把新进程从表里删掉。
          if (running.get(input.root)?.child === child) {
            running.delete(input.root);
          }
        });
        return handle;
      })();

      pendingStarts.set(input.root, starting);
      try {
        return await starting;
      } finally {
        pendingStarts.delete(input.root);
      }
    },

    async stop(root) {
      // 若该 root 正在启动中，先等它落定——否则这里 running 还没条目会返回
      // false，而启动完成后进程被登记下来，再没人 stop 它。
      const pending = pendingStarts.get(root);
      if (pending !== undefined) {
        try {
          await pending;
        } catch {
          // 启动失败：本来就没有进程要停。
          return false;
        }
      }
      const entry = running.get(root);
      if (entry === undefined) return false;
      running.delete(root);
      await killTree(entry.child);
      return true;
    },

    status(root) {
      if (root !== undefined) {
        const entry = running.get(root);
        return entry === undefined ? [] : [entry.handle];
      }
      return [...running.values()].map((entry) => entry.handle);
    },

    async stopAll() {
      // 先立旗：此后任何仍在启动中的 start 一旦落定就会自行杀掉自己的子进程，
      // 不再登记——这样即使卸载不等它，也绝不会留下孤儿。
      disposed = true;
      const pending = [...pendingStarts.values()];
      if (pending.length > 0) {
        // 等一个短上限即可：disposed 已保证迟到的 start 会自杀，卸载不必
        // 陪跑到 dev 的 30s 端口超时。
        await Promise.race([
          Promise.allSettled(pending),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, STOP_ALL_PENDING_TIMEOUT_MS);
            (timer as { unref?: () => void }).unref?.();
          }),
        ]);
      }
      const entries = [...running.entries()];
      running.clear();
      await Promise.all(
        entries.map(async ([, entry]) => killTree(entry.child)),
      );
    },
  };
}

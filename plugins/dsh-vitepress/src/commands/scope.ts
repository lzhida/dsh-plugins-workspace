/**
 * 命令面作用域解析（卡 4）：把「当前会话」映射到「工作区 + 已登记项目」。
 *
 * 与工具面共用同一套判定（`src/tools/project-tools.ts` 的
 * `resolveCallerWorkspace`）：会话创建时的 `session.header.cwd` → 工作区注册表
 * `resolveByPath` 反查 → 工作区 id。命令与工具看到的是同一份工作区归属，
 * 不会出现「工具写进 A 工作区、命令改的是 B 工作区」的错位。
 *
 * @module dsh-vitepress/commands/scope
 */
import type { Context } from '@deepseek-ai/cordis';

import {
  loadWorkspaceUnit,
  resolveConfigDir,
  type VitePressProject,
  type WorkspaceUnit,
} from '../store.ts';
import {
  resolveCallerWorkspace,
  type WorkspaceFace,
} from '../tools/project-tools.ts';
import { askUser } from './ask.ts';

/** 命令调用上下文（宿主 `CommandInvocation` 的用得到部分）。 */
export interface CommandInvocationFace {
  /** 完整斜杠命令行里命令名之后的部分（含分隔符与后缀）。 */
  rawInput: string;
  /** 接收该命令的确切 agent。 */
  agent: { session: { header: { cwd?: string } } };
  /** 取消信号。 */
  signal?: AbortSignal;
}

/** 命令依赖（测试可注入）。 */
export interface CommandScopeDeps {
  /** 解析插件配置目录（默认按 `$DSH_HOME` 推导）。 */
  configDir?: () => string;
  /** 告警出口。 */
  warn?: (message: string) => void;
}

/** 命令作用域：工作区归属 + 该工作区的配置单元 + 已登记项目。 */
export interface CommandScope {
  workspace: { id: string; path: string };
  unit: WorkspaceUnit;
  projects: VitePressProject[];
}

/** 命令作用域解析失败（带稳定 code，message 直接进 UI）。 */
export class CommandError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
  }
}

/** 命令返回值（与宿主 `CommandResult` 结构一致）。 */
export interface CommandOutcome {
  kind: 'success' | 'error';
  text: string;
}

/**
 * 解析命令作用域。
 *
 * @param ctx cordis 上下文。
 * @param invocation 命令调用上下文。
 * @param deps 依赖。
 * @returns 作用域。
 */
export async function resolveCommandScope(
  ctx: Context,
  invocation: CommandInvocationFace,
  deps: CommandScopeDeps = {},
): Promise<CommandScope> {
  const warn = deps.warn ?? (() => {});
  const configDir = deps.configDir ?? resolveConfigDir;
  const workspaces = (ctx as { get?: (key: string) => unknown }).get?.(
    'workspaceRegistry',
  ) as WorkspaceFace | undefined;
  if (workspaces === undefined) {
    throw new CommandError(
      'workspaceUnavailable',
      '宿主未提供工作区注册表（workspaceRegistry），无法判定当前会话属于哪个工作区；文档配置按工作区隔离，不能在无归属时改动。',
    );
  }
  const workspace = await resolveCallerWorkspace(workspaces, {
    agent: invocation.agent,
  } as never);
  const unit = await loadWorkspaceUnit(configDir(), workspace.id, warn);
  return { workspace, unit, projects: unit.projects };
}

/**
 * 从命令行尾部解析出用户显式给的参数（去掉首尾空白与引号）。
 *
 * @param invocation 命令调用上下文。
 * @returns 参数文本；没有则为 undefined。
 */
export function readCommandArgument(
  invocation: CommandInvocationFace,
): string | undefined {
  const raw = invocation.rawInput.trim();
  if (raw.length === 0) return undefined;
  return raw.replace(/^["']|["']$/g, '').trim();
}

/**
 * 选项目：只有一个就直接用；多个则让用户选。
 *
 * 用户取消时返回 undefined——调用方必须中止，**不能默认选第一个**。
 *
 * @param ctx cordis 上下文。
 * @param invocation 命令调用上下文。
 * @param projects 已登记项目。
 * @returns 选中的项目；用户取消返回 undefined。
 */
export async function pickProject(
  ctx: Context,
  invocation: CommandInvocationFace,
  projects: ReadonlyArray<VitePressProject>,
): Promise<VitePressProject | undefined> {
  if (projects.length === 1) return projects[0];
  const answer = await askUser(
    ctx,
    'vitepress-project',
    '当前工作区登记了多个项目，要改哪一个？',
    projects.map((project) => ({ label: project.root })),
    invocation.signal,
  );
  if (answer.kind !== 'answered') return undefined;
  const picked = answer.selected[0] ?? '';
  return projects.find((project) => project.root === picked);
}

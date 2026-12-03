/**
 * 面板里的纯逻辑（不碰 DOM，可直接单测）。
 *
 * 把这些从组件里抽出来有两个理由：
 * - 端口输入的边界（1..65535、空串=自动分配）是**规则**不是界面，
 *   抽出来才能用单测钉死，避免将来改成 `<input type=number>` 时悄悄放宽；
 * - 工作区选择与草稿同步涉及「旧值是否还有效」的判断，组件里写很容易漏分支。
 *
 * @module dsh-vitepress/client/logic
 */

import { classifyPanelError, PanelRequestError } from './api.ts';
import { PORT_MAX, PORT_MIN, WORKSPACE_STORAGE_KEY } from './constants.ts';
import type { PanelProject, PanelWorkspace, TFn } from './types.ts';

/** 端口输入解析结果：合法时给出端口（空串 = 自动分配，port 为 undefined）。 */
export type PortInputResult =
  { ok: true; port: number | undefined } | { ok: false };

/**
 * 解析端口输入。
 *
 * 只接受十进制数字串：宿主侧同样按「1..65535 的整数」校验，
 * 前端放水只会把 400 留给用户看。空串表示「让宿主自动分配端口」。
 */
export function parsePortInput(raw: string): PortInputResult {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, port: undefined };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < PORT_MIN || value > PORT_MAX)
    return { ok: false };
  return { ok: true, port: value };
}

/**
 * 选出应当生效的工作区 id。
 *
 * 当前选择仍在列表里就保持不变（刷新列表不该把用户切走），
 * 否则退到第一个；列表为空则没有选择。
 */
export function pickWorkspaceId(
  current: string | null,
  workspaces: PanelWorkspace[],
): string | null {
  if (workspaces.length === 0) return null;
  if (
    current !== null &&
    workspaces.some((workspace) => workspace.id === current)
  )
    return current;
  return workspaces[0]?.id ?? null;
}

/**
 * 同步单个站点的端口草稿。
 *
 * 用户正在编辑的草稿（`dirty`）不覆盖——服务端状态回来时不能把用户敲到一半的
 * 端口冲掉；没编辑过的才跟随服务端回填（比如宿主自动分配了端口）。
 */
export function syncPortDraft(
  drafts: Record<string, string>,
  dirty: Record<string, boolean>,
  project: PanelProject,
): Record<string, string> {
  if (dirty[project.root] === true) return drafts;
  const next = project.port === undefined ? '' : String(project.port);
  if (drafts[project.root] === next) return drafts;
  return { ...drafts, [project.root]: next };
}

/**
 * 把异常翻译成面板可直接展示的一行文案。
 *
 * 分类（超时 / 宿主不可达 / 被拒 / 未知）由 `classifyPanelError` 判定，
 * 这里只负责补上人类可读的前缀——分类逻辑留在 api.ts 便于单测。
 */
export function describePanelError(error: unknown, t: TFn): string {
  const kind = classifyPanelError(error);
  const detail =
    error instanceof PanelRequestError || error instanceof Error
      ? error.message
      : String(error);
  if (kind === 'timeout') return `${t('error.timeout')} (${detail})`;
  if (kind === 'unavailable') return `${t('error.unavailable')} (${detail})`;
  if (kind === 'rejected') return `${t('error.rejected')}: ${detail}`;
  return detail;
}

/**
 * 读取上次选择的工作区 id。
 *
 * 面板挂在侧栏、宿主刷新不重置 UI，记住上次选择能省掉每次重新选工作区。
 * localStorage 在隐私模式/受限环境里可能抛错，所以整体吞掉异常退回 null。
 */
export function readStoredWorkspaceId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const value = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    return value === null || value === '' ? null : value;
  } catch {
    return null;
  }
}

/** 记住本次选择的工作区 id（失败静默——记忆只是便利功能，不值得弹错）。 */
export function writeStoredWorkspaceId(id: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (id === null) {
      localStorage.removeItem(WORKSPACE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(WORKSPACE_STORAGE_KEY, id);
  } catch {
    // 忽略：存储不可用不影响面板主流程。
  }
}

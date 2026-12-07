/**
 * 看板模式工具的注册入口。
 *
 * 机制：工具规格照 vendored sdk 垫片（plugins/dsh-kanban/src/host/sdk.ts）
 * 的 defineTool 结构兼容重实现（见 define-tool.ts），经宿主 tools.register
 * 逐个注册——与上游 registerTaskboardTools 的注册面完全同形
 * （ToolDefinition{name,description,parameters,output:{schema,render},execute}）。
 *
 * 注销口径：宿主 register 返回 disposer（注销函数），本模块逐个收集并交还
 * 一个总清理函数——插件卸载时逐个注销，避免 hot-reload 后同 scope 重名触发
 * 宿主 ToolCompositionError。
 *
 * 工具集：三个看板只读/调度工具（kanban_*）+ 一个收割工具
 * （kanban_harvest，收敛任务分支成果回目标分支；它服务的是宿主根层的
 * kanban_* 看板工具族，故同挂 kanban_ 前缀，与之同形同源）。
 *
 * 降级口径（对齐 src/index.ts 既有容错风格）：tools 服务缺失 → console.warn
 * 后跳过全部工具注册（预设与 skill 注册互不连累）；单个工具 register 抛错
 * → 只 warn 该工具，其余照常注册；全部成功 → 打固定成功日志。
 *
 * @module dsh-kanban-mode/tools/register
 */

import { buildHarvestTool } from './harvest.ts';
import { buildPlanCheckTool } from './plan-check.ts';
import { buildReadyCardsTool } from './ready-cards.ts';
import { buildScheduleRunTool } from './schedule-run.ts';
import { describeError } from '../skill/register.ts';
import type { ToolDefinition } from './define-tool.ts';

/** 工具注册名（与实现文件一一对应）。 */
export const KANBAN_TOOL_NAMES = [
  'kanban_ready_cards',
  'kanban_plan_check',
  'kanban_schedule_run',
  'kanban_harvest',
] as const;

/**
 * 宿主 tools 服务的本地窄接口（照宿主 ToolContextFace.register 面）。
 *
 * register 收一个宿主形状的 ToolDefinition（必填成员齐：name / description /
 * parameters / output.schema / output.render / execute），返回一个注销函数
 * （宿主 rc.5 与 alpha 0.2.3-alpha.4 契约一致）。
 */
export interface ToolsService {
  /** 注册一个工具定义（结构由宿主 registry 消费），返回注销函数。 */
  register(tool: ToolDefinition): () => void;
}

/** 工具注册上下文（本地窄接口：tools 注入 + ctx.get 软读取面）。 */
export interface KanbanToolsContext {
  /** 宿主 tools 注册表；服务缺失时本模块降级为「只打日志」。 */
  tools?: ToolsService;
  /** cordis Context 的服务软读取（工具 execute 时惰性取板服务用）。 */
  get?(name: string): unknown;
}

/**
 * 把看板模式工具注册到宿主 tools 注册表。
 *
 * 降级口径：tools 服务缺失 → console.warn 后返回空清理函数（不注册、不抛）；
 * 单个工具注册失败 → warn 该工具后继续注册其余工具；全部成功 →
 * `[dsh-kanban-mode] registered N kanban tools`。
 *
 * 返回值是「注销全部已注册工具」的清理函数：宿主 register 返回的 disposer
 * 逐个收集在这里，调用方（插件入口）挂进 ctx.effect，插件卸载时逐个注销。
 * @param ctx - 插件上下文（tools 注入 + 软读取面）。
 * @returns 注销全部已注册工具的清理函数（无工具注册时是空操作）。
 */
export function registerKanbanTools(ctx: KanbanToolsContext): () => void {
  const tools = ctx.tools;
  if (tools === undefined) {
    console.warn('[dsh-kanban-mode] tools 服务不可用，跳过看板模式工具注册');
    return () => {};
  }
  const definitions: ToolDefinition[] = [
    buildReadyCardsTool(ctx),
    buildPlanCheckTool(),
    buildScheduleRunTool(ctx),
    buildHarvestTool(ctx),
  ];
  const disposers: Array<() => void> = [];
  let registered = 0;
  for (const definition of definitions) {
    try {
      const disposer = tools.register(definition);
      registered += 1;
      // 宿主契约保证返回 disposer；这里再兜一层，宿主实现若返回非函数，
      // 跳过它而不是让卸载期的清理流程抛错。
      if (typeof disposer === 'function') disposers.push(disposer);
    } catch (error) {
      console.warn(
        `[dsh-kanban-mode] 注册工具 ${definition.name} 失败：${describeError(error)}`,
      );
    }
  }
  console.log(`[dsh-kanban-mode] registered ${registered} kanban tools`);
  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch (error) {
        console.warn(
          `[dsh-kanban-mode] 注销看板模式工具失败：${describeError(error)}`,
        );
      }
    }
  };
}

/**
 * 客户端半区的宿主服务窄接口。
 *
 * 只声明本插件实际使用的方法面（structural typing 对齐宿主运行时对象），
 * **不 import 宿主包类型**：client 半区的产物被宿主以 classic script 加载，
 * 运行时靠 `require('react')` 与模块表服务注入获得能力；类型上保持自包含
 * 即可通过 tsc 校验，也让 client 半区能被单独打包（不牵连 host 侧 node 依赖）。
 *
 * 契约来源（@deepseek-ai/dsh-client-locale / @deepseek-ai/dsh-client-ui-slots）：
 * - `locale.bind(ns)` 返回的 t 在每次调用时按当前激活语言解析；
 * - `locale.register(ns, dict)` 注册字典，返回注销器；
 * - `slots.inject(slot, registrar)` 占位注册，返回注销器；
 * - `slots.register(options, component)` 注册渲染体，返回注销器。
 *
 * @module dsh-vitepress/client/types
 */

/** 翻译函数（`locale.bind(ns)` 的返回面）。 */
export type TFn = (key: string) => string;

/** locale 快照（revision 随语言切换 / 字典注册递增）。 */
export interface LocaleSnapshot {
  active: string;
  revision: number;
}

/** locale 服务面：字典绑定 / 注册 + 快照订阅（语言切换即时联动）。 */
export interface LocaleFace {
  bind(ns: string): TFn;
  register(ns: string, dict: unknown): () => void;
  getSnapshot(): LocaleSnapshot;
  subscribe(fn: () => void): () => void;
}

/**
 * 插槽注册 options。
 *
 * - 面板插槽：`main` 用 key = 面板 id；
 * - 侧栏图标插槽：`sidebar.panellist` 用 id + order + label；
 * - `inject()` 的返回值是**渲染时传给组件 props 的服务包**。
 */
export interface SlotOptions {
  /** 插槽名（main / sidebar.panellist …）。 */
  name: string;
  /** keyed 插槽的 key（main 面板 = 面板 id）。 */
  key?: string;
  /** 侧栏图标插槽的 id（= 面板 id）。 */
  id?: string;
  /** 侧栏图标排序（小到大；宿主据此排布）。 */
  order?: number;
  /** 侧栏图标标签（返回本地化文案）。 */
  label?: () => string;
  /** 字典命名空间（宿主据此选语言）。 */
  locale?: string;
  /** 插槽注入物（渲染时传给组件 props）。 */
  inject(): Record<string, unknown>;
}

/** slots 服务面：占位注册 + 条件注册。 */
export interface SlotsFace {
  inject(slot: string, registrar: () => unknown): () => void;
  register(options: SlotOptions, component: unknown): () => void;
}

/**
 * layout 服务面（可选）：面板开关。
 *
 * `selectPanel(面板 id)` 打开面板；`selectPanel(null)` 关闭当前面板。
 * 宿主未提供该服务时为 undefined——面板仍可注册，只是没有快捷开关。
 */
export interface LayoutFace {
  selectPanel(id: string | null): void;
}

/** 本插件 apply 收到的客户端上下文（inject 声明的服务全部挂为属性）。 */
export interface ClientContext {
  effect(fn: () => unknown, label?: string): void;
  locale?: LocaleFace;
  slots?: SlotsFace;
  /**
   * 软取服务（宿主 client runtime 的 get 面）。
   *
   * layout 服务用软取而非硬 inject：插槽回调的上下文（sidebar.panellist）
   * 没有 layout——直接读 `ctx.layout` 会抛 "cannot get property 'layout'
   * without inject"，导致整个插槽注册崩溃。软取拿不到时降级为无面板开关。
   */
  get?(name: string): unknown;
}

/** 客户端插件导出面（loader 只读 name/inject/apply）。 */
export interface ClientPluginExports {
  name: string;
  inject: string[];
  apply(ctx: ClientContext): void;
}

/* ------------------------------------------------------------------ *
 * 面板数据契约
 *
 * 与宿主 host/panel-routes.ts 的返回体一一对应。这里**重声明**而不 import
 * host 源码：client 半区要能被 esbuild 单独打成浏览器包，不能把 host 侧的
 * node 依赖（workspace/home-paths 之类）拖进来。字段名与 host 保持一致，
 * 改 host 返回体时必须同步改这里。
 * ------------------------------------------------------------------ */

/** 文档站运行模式。 */
export type PanelMode = 'dev' | 'preview';

/** 单个文档站条目。 */
export interface PanelProject {
  /** 站点根目录（绝对路径）。 */
  root: string;
  /** 文档目录（相对站点的子目录名）。 */
  docsRoot: string;
  /** 运行模式。 */
  mode: PanelMode;
  /** 配置端口（未指定为自动分配时缺省）。 */
  port?: number;
  /** 是否正在运行。 */
  running: boolean;
  /** 实际监听端口（自动分配时由宿主回填）。 */
  runningPort?: number;
  /** 访问地址。 */
  url?: string;
  /** 宿主进程 pid。 */
  pid?: number;
  /** 启动时间（ISO 字符串）。 */
  startedAt?: string;
}

/** 知识桥接配置 + 索引状态。 */
export interface PanelKnowledge {
  enabled: boolean;
  exportEnabled: boolean;
  tokenBudget: number;
  /** 已索引条目数；宿主未建索引时为 null。 */
  indexedCount: number | null;
}

/** 会话结束自动更新配置 + 待办。 */
export interface PanelAutoUpdate {
  /** 总开关；默认 false。 */
  enabled: boolean;
  /** 用户是否已确认过执行策略；未确认时首次触发会先问一次。 */
  confirmed?: boolean;
  /** 因没有活体 agent 而没能执行、留给手动命令接手的待办。 */
  pending: { at: string; files: string[] } | null;
}

/** 工作区面板状态。 */
export interface PanelState {
  workspaceId: string;
  enabled: boolean;
  defaultTheme: string;
  i18n: { enabled: boolean };
  knowledge: PanelKnowledge;
  autoUpdate: PanelAutoUpdate;
  projects: PanelProject[];
}

/** 工作区条目。 */
export interface PanelWorkspace {
  id: string;
  path: string;
  title: string;
}

/** 工作区列表响应。 */
export interface PanelWorkspacesResponse {
  workspaces: PanelWorkspace[];
  /** 宿主能否枚举工作区；false 时 workspaces 为空。 */
  available: boolean;
}

/**
 * 设置补丁。
 *
 * 宿主对 settings 走**严格白名单**校验，未知键直接 400，
 * 所以这里只能出现白名单内的字段，不能顺手塞别的东西。
 */
export interface PanelSettingsPatch {
  enabled?: boolean;
  defaultTheme?: string;
  i18n?: { enabled?: boolean };
  knowledge?: {
    enabled?: boolean;
    exportEnabled?: boolean;
    tokenBudget?: number;
  };
  /**
   * 只能改 `enabled`。
   *
   * `confirmed` / `pending` 归插件自己管（确认走会话内问答、待办由钩子写），
   * 面板插手会破坏「谁确认过」这件事的可信度，所以宿主侧也只放行 `enabled`。
   */
  autoUpdate?: { enabled?: boolean };
}

/** serve 接口（start/stop/status）的统一返回体。 */
export interface PanelServeResult {
  action: 'start' | 'stop' | 'status';
  root: string;
  running?: boolean;
  mode?: PanelMode;
  port?: number;
  url?: string;
  pid?: number;
  startedAt?: string;
  stopped?: boolean;
}

declare global {
  /**
   * 构建期由 esbuild `define` 注入的面板 CSS 文本。
   *
   * 声明在全局作用域而非模块作用域：esbuild 的 define 只替换**自由标识符**，
   * 一旦变成 import 绑定就不会被替换，产物里会留下 undefined 引用。运行时
   * 由 `theme.ts` 在模块体同步注入 `<style data-plugin-css="dsh-vitepress">`。
   */
  const __PANEL_CSS__: string;
}

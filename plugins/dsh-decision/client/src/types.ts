/**
 * decision-tools 客户端自包含类型面（不 import 宿主包——bundle 经宿主
 * factory 注入的 require 解析 react，其余一律窄接口）。
 *
 * 形状对齐 plugins/dsh-llm-fallback/client/src/types.ts（同仓先例），
 * 目录/远端面取窄接口（兜底模型下拉消费 remote.models.catalog()，
 * 0.2.x 的 remote.session.modelCatalog() 保留为 legacy 回退级）。
 *
 * @module dsh-decision/client/types
 */

/** 宿主注入的 require（factory 闭包内可用）。 */
export type ClientRequire = (id: string) => unknown;

/** 双语文案函数（locale.bind 的产物或静态回退）。 */
export type TFn = (key: string) => string;

/** locale 服务最小面。 */
export type LocaleSnapshot = { active: string; revision: number };
export type LocaleFace = {
  bind(ns: string): TFn;
  register(ns: string, dict: unknown): () => void;
  getSnapshot(): LocaleSnapshot;
  subscribe(listener: () => void): () => void;
};

/** configForms 服务最小面。 */
export type MutationOp = { op: 'set'; path: string[]; value: unknown };
export type ConfigSnapshot = {
  status: string;
  value: Record<string, unknown> | null;
  writable: boolean;
  revision: number;
};
export type ConfigScope = {
  getSnapshot(): ConfigSnapshot;
  subscribe(listener: () => void): () => void;
  mutate(ops: MutationOp[], revision: number): Promise<void>;
};
export type ConfigFormsFace = {
  get(ns: string): ConfigScope;
  whileServed(ns: string[], register: () => () => void): () => void;
};

/** slots 服务最小面。 */
export type SlotOptions = {
  name: string;
  key: string;
  locale: string;
  inject: () => { t: TFn };
};
export type SlotsFace = {
  inject(slot: string, registrar: () => () => void): () => void;
  register(options: SlotOptions, component: unknown): () => void;
};

/** 宿主模型目录条目（模型目录返回形状，窄接口）。 */
export type CatalogModel = { id: string; name?: string | null };
export type CatalogGroup = {
  id: string;
  name?: string | null;
  models: CatalogModel[];
};
export type ModelCatalogResponse = {
  ok: boolean;
  value?: {
    groups?: CatalogGroup[];
    failures?: Array<{ id: string }>;
  } | null;
};

/**
 * remote.session 服务最小面。
 *
 * 0.3.0-rc.2 起宿主把模型目录迁到 `models` Remote 命名空间
 * （`remote.models.catalog()`），session 面不再提供 `modelCatalog`——
 * 这里保留为**可选**的 legacy 回退级（0.2.x 宿主仍有效）。
 */
export type RemoteSessionFace = {
  modelCatalog?(): Promise<ModelCatalogResponse>;
};

/**
 * remote.models 命名空间最小面（0.3.0-rc.2 的模型目录面）。
 * 返回 RemoteResult 包装：成功为 `{ ok: true, value: { groups, failures } }`。
 */
export type ModelsNamespaceFace = {
  catalog?(): Promise<ModelCatalogResponse>;
};

/** remote 服务最小面（模型目录数据源）。 */
export type RemoteFace = {
  models?: ModelsNamespaceFace;
  session?: RemoteSessionFace;
};

/** 客户端插件上下文（effect 为可选——client fiber 上可用）。 */
export type ClientContext = {
  effect(fn: () => () => void, label?: string): void;
  locale?: LocaleFace;
  configForms: ConfigFormsFace;
  slots: SlotsFace;
  remote?: RemoteFace;
};

/** 客户端插件三符号。 */
export type ClientPluginExports = {
  name: string;
  inject: string[];
  apply(ctx: ClientContext): void;
};

/** 配置卡插槽 props（宿主注入 view）。 */
export type CardProps = {
  view?: 'summary' | 'page';
  t?: TFn;
};

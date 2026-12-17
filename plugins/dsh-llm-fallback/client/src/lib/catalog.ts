/**
 * 模型目录快照的最小形状（供路由组成员挑选使用）。
 *
 * @module dsh-llm-fallback/client/lib/catalog
 */

import type { CatalogGroup, CatalogModel } from '../types.ts';

/** 目录条目的最小形状。 */
export type GroupLike = Pick<CatalogGroup, 'id'> & {
  models: Array<Pick<CatalogModel, 'id'> & { name?: string }>;
};

/**
 * 目录快照的最小形状：路由组成员挑选的数据源。
 *
 * `unverifiedProviders` 收录目录查询**失败**的 provider id（宿主
 * buildModelCatalog 把 listModels 抛错的 provider 放进 failures 而非
 * groups）。null/undefined 整体表示目录不可用（未加载/加载失败）。
 */
export interface CatalogSnapshotLike {
  groups: GroupLike[];
  /** 目录查询失败的 provider id 集。 */
  unverifiedProviders?: ReadonlySet<string>;
}

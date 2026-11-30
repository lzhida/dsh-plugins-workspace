/**
 * 兜底模型下拉的纯函数（route value 与选项构造）。
 *
 * value='' 表示「会话当前的模型（默认）」——与裁判路由的既有语义一致
 * （fallbackProvider/fallbackModel 显式配置 → 会话当前模型 → arbiter-unavailable，
 * 见 README「兜底级联」与契约 §10）。
 *
 * @module dsh-decision/client/lib/fallback-route
 */
import type { CatalogGroup } from '../types.ts';

/** 下拉选项（group 为折叠键；groupLabel 为 <optgroup> 显示名，缺省回退 group）。 */
export type RouteOption = {
  value: string;
  label: string;
  group?: string;
  groupLabel?: string;
};

/** 默认项（会话当前模型）的 value。 */
export const SESSION_MODEL_VALUE = '';

/** provider/model 拼成下拉 value；两者皆空 = 会话当前模型（''）。 */
export function routeValueOf(provider: string, model: string): string {
  if (provider === '' && model === '') return SESSION_MODEL_VALUE;
  return `${provider}/${model}`;
}

/** 下拉 value 拆回 provider/model（首个 '/' 分割；''=会话当前模型）。 */
export function splitRouteValue(value: string): {
  provider: string;
  model: string;
} {
  if (value === '') return { provider: '', model: '' };
  const index = value.indexOf('/');
  if (index < 0) return { provider: '', model: value };
  return {
    provider: value.slice(0, index),
    model: value.slice(index + 1),
  };
}

/**
 * 构造下拉选项：
 * 1. 第一项固定「会话当前的模型（默认）」（value=''）；
 * 2. 目录按 provider 分组展开（label=model.name ?? model.id）；
 * 3. 存量值（provider/model）不在目录里时插一条保留项，不丢单。
 */
export function buildRouteOptions(
  groups: readonly CatalogGroup[],
  currentProvider: string,
  currentModel: string,
  sessionLabel: string,
): RouteOption[] {
  const options: RouteOption[] = [
    { value: SESSION_MODEL_VALUE, label: sessionLabel },
  ];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const model of group.models) {
      const value = routeValueOf(group.id, model.id);
      if (seen.has(value)) continue;
      seen.add(value);
      options.push({
        value,
        label: model.name ?? model.id,
        group: group.id,
        groupLabel: group.name || group.id,
      });
    }
  }
  const current = routeValueOf(currentProvider, currentModel);
  if (current !== SESSION_MODEL_VALUE && !seen.has(current)) {
    options.splice(1, 0, { value: current, label: current });
  }
  return options;
}

/**
 * 运行时状态区块（0.7.0 路由组面板化）：今日计数、路由组配置快照
 * （成员实时冷却标记）、冷却中 route（含决策来源与预计重置时间）、
 * 会话粘性路由记录与最近组内切换事件的只读展示。
 *
 * 数据来自插件宿主 HTTP 路由（/dsh-llm-fallback/status，仅本机回环），
 * 由 useRuntimeStatus 加载与轮询；ready 态才渲染，加载失败时区块整体
 * 不出现（配置卡其余功能不受影响）。
 *
 * shadcn/ui 映射：标题行沿用 section 样式，计数用 Badge，行卡沿用
 * border+surface 布局，刷新按钮 → Button(outline, sm)。
 *
 * @module dsh-llm-fallback/client/components/StatusSection
 */

import * as React from 'react';
import type { RuntimeStatusState } from '../hooks.ts';
import type { TFn } from '../types.ts';
import { SectionCard } from './fields.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';

/** 运行时状态区块 props。 */
export interface StatusSectionProps {
  t: TFn;
  state: RuntimeStatusState;
  onReload(): void;
}

/** 冷却决策来源 → 字典键（quota.ts 五种来源；未知来源显示原文）。 */
const SOURCE_KEYS: Record<string, string> = {
  'reported-reset': 'runtimeSrcReported',
  'quota-window': 'runtimeSrcQuota',
  'retry-after': 'runtimeSrcRetryAfter',
  breaker: 'runtimeSrcBreaker',
  default: 'runtimeSrcDefault',
};

/** 毫秒时间戳 → 本地时刻（HH:mm:ss；非法值回退原文）。 */
function formatClock(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime())
    ? String(ms)
    : date.toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
}

/** 运行时状态区块（只读；非 ready 态不渲染）。 */
export function StatusSection(props: StatusSectionProps): React.ReactElement {
  const { t, state } = props;
  if (state.status !== 'ready') {
    return <React.Fragment />;
  }
  const { value } = state;
  const recent = value.recent.slice(0, 8);
  const sticky = value.groupRoutes.slice(0, 6);
  const badgeClass =
    'rounded-md border-border bg-background px-2 py-0.5 text-xs leading-5 font-medium tabular-nums';
  return (
    <SectionCard
      title={t('runtimeTitle')}
      testId="status-section"
      action={
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-xs"
          onClick={props.onReload}
          aria-label={t('runtimeReload')}
        >
          {t('runtimeReload')}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" className={badgeClass}>
          {t('runtimeAttempts') + ' ' + String(value.totals.attempts)}
        </Badge>
        <Badge variant="outline" className={badgeClass}>
          {t('runtimeFailures') + ' ' + String(value.totals.failures)}
        </Badge>
        <Badge variant="outline" className={badgeClass}>
          {t('runtimeSwitches') + ' ' + String(value.totals.switches)}
        </Badge>
        <Badge variant="outline" className={badgeClass}>
          {t('runtimeCooldowns') + ' ' + String(value.cooldowns.length)}
        </Badge>
      </div>

      {/* 路由组快照：成员列表 + 实时冷却标记。 */}
      <div className="flex flex-col gap-1.5">
        <div className="text-[11px] font-medium tracking-wide text-muted-foreground">
          {t('runtimeGroups')}
        </div>
        {value.groups.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            {t('runtimeGroupsEmpty')}
          </div>
        ) : (
          value.groups.map((group) => (
            <div
              key={group.name}
              className="rounded-md border border-border bg-background px-2.5 py-1.5"
            >
              <div className="flex items-baseline gap-2">
                <span className="text-[13px] font-medium">
                  {group.displayName}
                </span>
                {group.description ? (
                  <span className="truncate text-xs text-muted-foreground">
                    {group.description}
                  </span>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {group.members.map((member, index) => (
                  <Badge
                    key={member.provider + '/' + member.model}
                    variant="outline"
                    className={
                      member.cooling
                        ? 'rounded-md border-amber-600/50 bg-amber-500/10 px-2 py-0.5 text-xs leading-5 tabular-nums text-amber-700 dark:text-amber-400'
                        : badgeClass
                    }
                    title={
                      (member.reasoningEffort ?? '') +
                      (member.maxTokens !== undefined
                        ? ' · maxTokens ' + String(member.maxTokens)
                        : '')
                    }
                  >
                    {member.cooling ? t('runtimeCooling') + ' · ' : ''}
                    {member.provider + '/' + member.model}
                    {member.reasoningEffort
                      ? ' · ' + member.reasoningEffort
                      : ''}
                    {index === 0 ? ' · ' + t('runtimeMemberPrimary') : ''}
                  </Badge>
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 冷却中 route：决策来源 + 预计重置时刻。 */}
      {value.cooldowns.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="text-[11px] font-medium tracking-wide text-muted-foreground">
            {t('runtimeCooldownRoutes')}
          </div>
          {value.cooldowns.map((entry) => (
            <div
              key={entry.route}
              className="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px]"
            >
              <span className="min-w-0 flex-1 truncate">{entry.route}</span>
              <span className="text-xs text-muted-foreground">
                {SOURCE_KEYS[entry.source ?? 'default'] !== undefined
                  ? t(SOURCE_KEYS[entry.source ?? 'default'])
                  : (entry.source ?? '')}
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {formatClock(entry.untilMs)}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {/* 会话粘性路由：会话 → 最近实际服务成员。 */}
      <div className="flex flex-col gap-1.5">
        <div className="text-[11px] font-medium tracking-wide text-muted-foreground">
          {t('runtimeSticky')}
        </div>
        {sticky.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            {t('runtimeStickyEmpty')}
          </div>
        ) : (
          sticky.map((route) => (
            <div
              key={route.sessionId}
              className="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px]"
            >
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {route.sessionId}
              </span>
              <span className="shrink-0 truncate">
                {route.group + ' → ' + route.member}
              </span>
              {route.switches > 0 ? (
                <Badge
                  variant="outline"
                  className="shrink-0 rounded-md border-border bg-background px-2 py-0.5 text-xs leading-5 font-medium tabular-nums"
                  title={t('runtimeStickySeqHint')}
                >
                  {'×' + String(route.switches)}
                </Badge>
              ) : null}
            </div>
          ))
        )}
      </div>

      {/* 最近组内切换事件。 */}
      <div className="flex flex-col gap-1.5">
        <div className="text-[11px] font-medium tracking-wide text-muted-foreground">
          {t('runtimeRecent')}
        </div>
        {recent.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            {t('runtimeRecentEmpty')}
          </div>
        ) : (
          recent.map((event, index) => (
            <div
              key={String(event.at) + '-' + String(index)}
              className="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-[13px]"
            >
              <span className="min-w-0 flex-1 truncate">
                {event.from + ' → ' + event.to}
                <span className="ml-1.5 text-xs text-muted-foreground">
                  {event.reason}
                </span>
              </span>
            </div>
          ))
        )}
      </div>
    </SectionCard>
  );
}

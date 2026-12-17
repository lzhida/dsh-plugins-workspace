/**
 * 配置卡容器：两个渲染位 + 完整配置表单。
 *
 * - `view === 'summary'`：插件列表行/详情头的一句话说明（在调用任何
 *   hook 之前提前返回，符合 hooks 规则）。
 * - 其余（`view === 'page'`）：插件详情页「配置」区块的完整表单——
 *   运行时状态面板（只读）、启用开关、失败候选冷却、模型路由组、保存/
 *   放弃操作区。
 *
 * 0.7.0 起路由组是唯一机制：旧回退队列/时间窗/候选级覆盖的 UI 已随
 * 服务端移除，表单只编辑 enabled + 冷却/熔断四字段 + groups。
 *
 * 状态模型：
 * - configForms 快照订阅（scope.getSnapshot/subscribe 契约）；
 * - 单一草稿对象（null = 无未保存编辑），保存闸 = isDirty（脏检查）+
 *   revision 一致性（冲突检测，err.code SETTINGS_CONFLICT 同映射）；
 * - 模型目录共享（useModelCatalog，供 GroupsSection 挑选成员）；
 * - locale 快照订阅（useLocaleTick）驱动语言切换即时重渲染。
 *
 * 样式体系：Tailwind 工具类（shadcn/ui 语义 token，theme.css 映射宿主
 * --dsw-alias-*），文本色在卡片根节点显式声明，不依赖宿主容器继承链。
 *
 * @module dsh-llm-fallback/client/components/FallbackCard
 */

import * as React from 'react';
import { useLocaleTick, useModelCatalog, useRuntimeStatus } from '../hooks.ts';
import type { CatalogSnapshotLike } from '../lib/catalog.ts';
import {
  beginDraft,
  buildMutations,
  groupsValid,
  isDirty,
  readSavedSettings,
  resolveView,
  type DraftState,
  type GroupInput,
} from '../lib/settings.ts';
import type {
  CardProps,
  ConfigScope,
  LocaleFace,
  RemoteFace,
  TFn,
} from '../types.ts';
import { cn } from '../lib/cn.ts';
import { NumberRow, SectionCard, SwitchRow } from './fields.tsx';
import { GroupsSection } from './GroupsSection.tsx';
import { StatusSection } from './StatusSection.tsx';
import { Button } from './ui/button.tsx';

/** 配置卡 props（t 由 plugin 层注入；scope/remote 来自客户端上下文）。 */
export interface FallbackCardProps extends CardProps {
  t: TFn;
  scope: ConfigScope;
  remote: RemoteFace;
  /** locale 服务（组合未含 dsh-client-locale 时缺省——静态英文回退）。 */
  locale?: LocaleFace;
}

/** 配置卡入口：按 view 分发（summary 不进 hooks）。 */
export function FallbackCard(props: FallbackCardProps): React.ReactElement {
  if (props.view === 'summary') {
    return <span>{props.t('intro')}</span>;
  }
  return <FallbackCardPage {...props} />;
}

/** 保存错误态（conflict = revision 冲突；groupsInvalid = 路由组非法阻止保存）。 */
type SaveError = 'conflict' | 'failed' | 'groupsInvalid' | null;

/** 完整配置表单（page 视图）。 */
function FallbackCardPage(props: FallbackCardProps): React.ReactElement {
  const { t, scope, remote, locale } = props;

  // 语言联动（bump 重渲染）与配置快照订阅。
  useLocaleTick(locale);
  const [snap, setSnap] = React.useState(scope.getSnapshot());
  React.useEffect(
    () => scope.subscribe(() => setSnap(scope.getSnapshot())),
    [scope],
  );

  // 草稿与操作态。
  const [draft, setDraft] = React.useState<DraftState | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SaveError>(null);

  // 模型目录（GroupsSection 成员挑选数据源）。
  const { cat } = useModelCatalog(remote);

  // 运行时状态面板：只读展示，失败静默不渲染。
  const runtime = useRuntimeStatus();

  // 成员挑选用的目录快照：仅目录 ready 时提供（loading/error/idle → null）。
  const catalogSnapshot = React.useMemo<CatalogSnapshotLike | null>(
    () =>
      cat.status === 'ready'
        ? { groups: cat.groups, unverifiedProviders: cat.unverified }
        : null,
    [cat],
  );

  // 快照 → 已保存视图 → 叠加草稿 → 保存闸。
  const saved = React.useMemo(
    () => readSavedSettings(snap.value, snap.revision),
    [snap],
  );
  const view = resolveView(saved, draft);
  const dirty = isDirty(view, saved);
  const writable = snap.writable;

  /** 取当前草稿（无草稿则从已保存视图初始化——旧版 beginDraft）。 */
  function ensureDraft(): DraftState {
    const base = draft ?? beginDraft(saved);
    if (draft === null) setDraft(base);
    return base;
  }

  /** 草稿不可变更新（函数式收口：所有编辑先 ensureDraft 再覆盖字段）。 */
  function patchDraft(patch: (base: DraftState) => Partial<DraftState>): void {
    const base = ensureDraft();
    setDraft({ ...base, ...patch(base) });
  }

  /** 路由组编辑（GroupsSection 回传整组不可变新数组）。 */
  function changeGroups(groups: GroupInput[]): void {
    if (!writable || busy) return;
    patchDraft(() => ({ groups }));
    setError(null);
  }

  function discard(): void {
    setDraft(null);
    setError(null);
  }

  function save(): void {
    if (busy || !writable) return;
    const revision = draft?.revision ?? snap.revision;
    if (draft !== null && snap.revision !== draft.revision) {
      setError('conflict');
      return;
    }
    // 路由组非法 → 阻止保存并提示（宿主 resolveConfig 会拒绝非法组，
    // 在写入前拦截，避免用户存了永远不生效/报错的路由组）。
    if (!groupsValid(view.groups)) {
      setError('groupsInvalid');
      return;
    }
    setBusy(true);
    setError(null);
    scope
      .mutate(buildMutations(view), revision)
      .then(() => {
        setBusy(false);
        discard();
      })
      .catch((err: { code?: string } | null) => {
        setBusy(false);
        setError(
          err && err.code === 'SETTINGS_CONFLICT' ? 'conflict' : 'failed',
        );
      });
  }

  // 非.ready 快照：显示 loading / unavailable。
  if (snap.status !== 'ready') {
    const notice =
      snap.status === 'unavailable' ? t('unavailable') : t('loading');
    return (
      <div className="py-1 text-[13px] text-muted-foreground">{notice}</div>
    );
  }

  // 状态行文案（只读 / 冲突 / 非法 / 失败 / 保存中 / 未保存）。
  const statusText: string | null = !writable
    ? t('readonly')
    : error === 'conflict'
      ? t('conflict')
      : error === 'groupsInvalid'
        ? t('groupsInvalid')
        : error === 'failed'
          ? t('failed')
          : busy
            ? t('saving')
            : dirty
              ? t('dirty')
              : null;

  return (
    <div className="flex flex-col gap-3 py-1 text-foreground">
      <div className="rounded-lg border border-border border-l-2 border-l-primary/60 bg-surface px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
        {t('intro')}
      </div>

      <StatusSection t={t} state={runtime.state} onReload={runtime.reload} />

      <SectionCard title={t('sectionBasics')}>
        <SwitchRow
          checked={view.enabled}
          disabled={!writable || busy}
          onChange={() => patchDraft(() => ({ enabled: !view.enabled }))}
          label={t('enabled')}
          hint={t('enabledDesc')}
        />
      </SectionCard>

      <SectionCard title={t('sectionCooldown')}>
        <SwitchRow
          checked={view.cooldownEnabled}
          disabled={!writable || busy}
          onChange={() =>
            patchDraft(() => ({ cooldownEnabled: !view.cooldownEnabled }))
          }
          label={t('cooldownEnabled')}
          hint={t('cooldownEnabledHint')}
        />
        <div className="h-px bg-border" />
        <NumberRow
          label={t('cooldownMs')}
          hint={t('cooldownMsHint')}
          value={view.cooldownMs}
          disabled={!writable || busy}
          onChange={(n) => patchDraft(() => ({ cooldownMs: n }))}
        />
        <div className="h-px bg-border" />
        <SwitchRow
          checked={view.cooldownBreakerEnabled}
          disabled={!writable || busy}
          onChange={() =>
            patchDraft(() => ({
              cooldownBreakerEnabled: !view.cooldownBreakerEnabled,
            }))
          }
          label={t('cooldownBreaker')}
          hint={t('cooldownBreakerHint')}
        />

        {view.cooldownBreakerEnabled && (
          <>
            <div className="h-px bg-border" />
            <NumberRow
              label={t('cooldownBreakerCapMs')}
              hint={t('cooldownBreakerCapMsHint')}
              value={view.cooldownBreakerCapMs}
              disabled={!writable || busy}
              onChange={(n) => patchDraft(() => ({ cooldownBreakerCapMs: n }))}
            />

            <NumberRow
              label={t('cooldownStabilizationMs')}
              hint={t('cooldownStabilizationMsHint')}
              value={view.cooldownStabilizationMs}
              disabled={!writable || busy}
              onChange={(n) =>
                patchDraft(() => ({ cooldownStabilizationMs: n }))
              }
            />
          </>
        )}
      </SectionCard>

      <GroupsSection
        t={t}
        groups={view.groups}
        catalog={catalogSnapshot}
        writable={writable}
        busy={busy}
        invalid={!groupsValid(view.groups)}
        onChange={changeGroups}
      />

      <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2.5 shadow-sm">
        <div
          className={cn(
            'flex min-w-0 items-center gap-2 text-xs',
            error ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {statusText ? (
            <span
              className={cn(
                'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
                error
                  ? 'bg-destructive'
                  : busy
                    ? 'animate-pulse bg-primary'
                    : dirty
                      ? 'bg-primary'
                      : 'bg-muted-foreground',
              )}
            />
          ) : null}
          <span className="truncate">{statusText}</span>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="outline" disabled={!dirty || busy} onClick={discard}>
            {t('discard')}
          </Button>
          <Button disabled={!dirty || busy || !writable} onClick={save}>
            {busy ? t('saving') : t('save')}
          </Button>
        </div>
      </div>
    </div>
  );
}

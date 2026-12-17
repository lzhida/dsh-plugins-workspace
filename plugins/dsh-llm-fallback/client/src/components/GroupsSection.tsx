/**
 * 模型路由组区块（groups，0.7.0）：组列表 + 成员有序编辑。
 *
 * 数据流转与时间窗区块一致：路由组数组作为 FallbackCard 单一草稿的普通
 * 字段（groups）流转，脏检查、revision 冲突检测与保存载荷全部走既有
 * 保存闸（buildMutations 同步扩展）。合法性在保存时由 groupsValid 把关
 * （非法阻止保存），本组件只做受控编辑，输入过程不丢字。
 *
 * 成员从宿主模型目录挑选（经 CatalogPicker 同一份 useModelCatalog 数据，
 * 由父级传入 CatalogSnapshotLike）；本插件注册的路由组 provider（provider
 * id 等于当前草稿里任一已配置组名）不出现在挑选列表里——禁止自嵌套。
 *
 * @module dsh-llm-fallback/client/components/GroupsSection
 */

import * as React from 'react';

import type { CatalogSnapshotLike } from '../lib/catalog.ts';
import type { GroupInput, GroupMemberInput } from '../lib/settings.ts';
import type { TFn } from '../types.ts';
import { SectionCard } from './fields.tsx';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';

/** 区块 props：状态全部来自 FallbackCard 的统一草稿流。 */
export interface GroupsSectionProps {
  t: TFn;
  groups: ReadonlyArray<GroupInput>;
  /** 模型目录快照（ready 时提供；null = 不可用，不显示挑选器）。 */
  catalog: CatalogSnapshotLike | null;
  writable: boolean;
  busy: boolean;
  /** 保存闸判定的路由组非法态（显示红字提示；编辑到合法即消失）。 */
  invalid: boolean;
  onChange(groups: GroupInput[]): void;
}

/** 不可变更新第 gi 个组（越界 no-op）。 */
function patchGroup(
  groups: ReadonlyArray<GroupInput>,
  index: number,
  writer: (group: GroupInput) => GroupInput,
): GroupInput[] {
  return groups.map((group, i) => (i === index ? writer(group) : group));
}

/** 不可变更新第 gi 个组的第 mi 个成员。 */
function patchMember(
  groups: ReadonlyArray<GroupInput>,
  gi: number,
  mi: number,
  writer: (member: GroupMemberInput) => GroupMemberInput,
): GroupInput[] {
  return patchGroup(groups, gi, (group) => ({
    ...group,
    members: group.members.map((member, i) =>
      i === mi ? writer(member) : member,
    ),
  }));
}

/** 生成一个未被占用的新组名（group1、group2…）。 */
function freshGroupName(groups: ReadonlyArray<GroupInput>): string {
  const used = new Set(groups.map((g) => g.name));
  let n = groups.length + 1;
  while (used.has(`group${n}`)) n += 1;
  return `group${n}`;
}

/** 模型路由组区块：组列表 + 成员有序编辑 + 从目录挑选成员。 */
export function GroupsSection(props: GroupsSectionProps): React.ReactElement {
  const { t, groups, catalog, writable, busy, invalid, onChange } = props;
  const locked = !writable || busy;

  /** 目录里可选作成员的 provider/model 列表（排除路由组自身的 provider）。 */
  const options = React.useMemo(() => {
    const groupNames = new Set(groups.map((group) => group.name));
    const list: Array<{
      key: string;
      provider: string;
      model: string;
      label: string;
    }> = [];
    for (const group of catalog?.groups ?? []) {
      if (groupNames.has(group.id)) continue;
      for (const model of group.models) {
        list.push({
          key: `${group.id}/${model.id}`,
          provider: group.id,
          model: model.id,
          label:
            typeof model.name === 'string' &&
            model.name.length > 0 &&
            model.name !== model.id
              ? `${model.name} (${model.id})`
              : model.id,
        });
      }
    }
    return list;
  }, [catalog, groups]);

  function edit(next: GroupInput[]): void {
    onChange(next);
  }

  function addGroup(): void {
    edit([
      ...groups,
      {
        name: freshGroupName(groups),
        displayName: '',
        description: '',
        members: [],
      },
    ]);
  }

  function addMember(gi: number, key: string): void {
    const picked = options.find((opt) => opt.key === key);
    if (!picked) return;
    edit(
      patchGroup(groups, gi, (group) => ({
        ...group,
        members: [
          ...group.members,
          { provider: picked.provider, model: picked.model },
        ],
      })),
    );
  }

  function moveMember(gi: number, mi: number, delta: number): void {
    const target = mi + delta;
    const group = groups[gi];
    if (!group || target < 0 || target >= group.members.length) return;
    const members = group.members.slice();
    const tmp = members[mi];
    members[mi] = members[target];
    members[target] = tmp;
    edit(patchGroup(groups, gi, (g) => ({ ...g, members })));
  }

  /** 成员输入框录入 maxTokens（空串=清除覆盖；非法/非正整数不落草稿）。 */
  function editMemberMaxTokens(gi: number, mi: number, text: string): void {
    edit(
      patchMember(groups, gi, mi, (m) => {
        const next: GroupMemberInput = { provider: m.provider, model: m.model };
        if (m.reasoningEffort !== undefined)
          next.reasoningEffort = m.reasoningEffort;
        const parsed = Number(text);
        if (text.length > 0 && Number.isInteger(parsed) && parsed > 0) {
          next.maxTokens = parsed;
        }
        return next;
      }),
    );
  }

  return (
    <SectionCard
      title={t('sectionGroups')}
      hint={t('groupsHint')}
      testId="groups-section"
      action={
        <Button
          size="sm"
          variant="outline"
          className="h-7 shrink-0 px-2.5 text-xs"
          disabled={locked}
          onClick={addGroup}
        >
          {t('groupsAdd')}
        </Button>
      }
    >
      {groups.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
          {t('groupsEmpty')}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {groups.map((group, gi) => (
            <div
              key={gi}
              className="flex flex-col gap-2.5 rounded-lg border border-border-l2 bg-background p-3"
            >
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t('groupName')}
                  </span>
                  <Input
                    value={group.name}
                    placeholder={t('groupNamePlaceholder')}
                    disabled={locked}
                    aria-label={`${t('groupName')} ${gi + 1}`}
                    className="h-7 w-[140px] text-[13px] font-medium"
                    onChange={(event) =>
                      edit(
                        patchGroup(groups, gi, (g) => ({
                          ...g,
                          name: event.target.value,
                        })),
                      )
                    }
                  />
                </div>
                <div className="flex min-w-[110px] flex-1 flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t('groupDisplayName')}
                  </span>
                  <Input
                    value={group.displayName}
                    placeholder={t('groupDisplayName')}
                    disabled={locked}
                    aria-label={`${t('groupDisplayName')} ${gi + 1}`}
                    className="h-7 w-full text-[13px]"
                    onChange={(event) =>
                      edit(
                        patchGroup(groups, gi, (g) => ({
                          ...g,
                          displayName: event.target.value,
                        })),
                      )
                    }
                  />
                </div>
                <div className="flex min-w-[110px] flex-1 flex-col gap-1">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t('groupDesc')}
                  </span>
                  <Input
                    value={group.description}
                    placeholder={t('groupDesc')}
                    disabled={locked}
                    aria-label={`${t('groupDesc')} ${gi + 1}`}
                    className="h-7 w-full text-[13px]"
                    onChange={(event) =>
                      edit(
                        patchGroup(groups, gi, (g) => ({
                          ...g,
                          description: event.target.value,
                        })),
                      )
                    }
                  />
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className="mb-0.5 shrink-0 hover:text-destructive"
                  disabled={locked}
                  aria-label={t('groupsRemove')}
                  title={t('groupsRemove')}
                  onClick={() => edit(groups.filter((_, i) => i !== gi))}
                >
                  ✕
                </Button>
              </div>

              <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                <span className="text-[11px] font-medium tracking-wide text-muted-foreground">
                  {t('groupMembers')}
                </span>
                {group.members.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-center text-xs text-muted-foreground">
                    {t('groupMembersEmpty')}
                  </div>
                ) : (
                  group.members.map((member, mi) => (
                    <div
                      key={mi}
                      className="flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1.5"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                        {member.provider}/{member.model}
                      </span>
                      <Input
                        value={member.reasoningEffort ?? ''}
                        placeholder={t('groupMemberEffortPlaceholder')}
                        disabled={locked}
                        aria-label={`${t('groupMemberEffort')} ${gi + 1}-${mi + 1}`}
                        className="h-7 w-[132px] shrink-0 text-xs"
                        onChange={(event) => {
                          const text = event.target.value;
                          edit(
                            patchMember(groups, gi, mi, (m) => {
                              const next: GroupMemberInput = {
                                provider: m.provider,
                                model: m.model,
                              };
                              if (text.length > 0) next.reasoningEffort = text;
                              if (m.maxTokens !== undefined)
                                next.maxTokens = m.maxTokens;
                              return next;
                            }),
                          );
                        }}
                      />
                      <Input
                        value={
                          member.maxTokens !== undefined
                            ? String(member.maxTokens)
                            : ''
                        }
                        placeholder={t('groupMemberMaxTokensPlaceholder')}
                        disabled={locked}
                        inputMode="numeric"
                        aria-label={`${t('groupMemberMaxTokens')} ${gi + 1}-${mi + 1}`}
                        className="h-7 w-[110px] shrink-0 text-xs"
                        onChange={(event) =>
                          editMemberMaxTokens(gi, mi, event.target.value)
                        }
                      />
                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          size="icon"
                          variant="ghost"
                          disabled={locked || mi === 0}
                          aria-label={t('moveUp')}
                          title={t('moveUp')}
                          onClick={() => moveMember(gi, mi, -1)}
                        >
                          ↑
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          disabled={locked || mi === group.members.length - 1}
                          aria-label={t('moveDown')}
                          title={t('moveDown')}
                          onClick={() => moveMember(gi, mi, 1)}
                        >
                          ↓
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="hover:text-destructive"
                          disabled={locked}
                          aria-label={t('remove')}
                          title={t('remove')}
                          onClick={() =>
                            edit(
                              patchGroup(groups, gi, (g) => ({
                                ...g,
                                members: g.members.filter((_, i) => i !== mi),
                              })),
                            )
                          }
                        >
                          ✕
                        </Button>
                      </div>
                    </div>
                  ))
                )}

                {options.length > 0 ? (
                  <select
                    aria-label={`${t('groupAddMember')} ${gi + 1}`}
                    disabled={locked}
                    value=""
                    className="h-7 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring disabled:cursor-default disabled:opacity-50"
                    onChange={(event) => {
                      addMember(gi, event.target.value);
                      event.target.value = '';
                    }}
                  >
                    <option value="">{t('groupAddMember')}</option>
                    {options.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.key} · {opt.label}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
      {invalid ? (
        <div className="text-xs text-destructive">{t('groupsInvalid')}</div>
      ) : null}
    </SectionCard>
  );
}

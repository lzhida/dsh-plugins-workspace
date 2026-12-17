/**
 * 模型目录 picker：搜索框 + 限高滚动列表 + 勾选。
 *
 * shadcn/ui 映射：搜索 → Input(type=search)，列表 → ScrollArea（限高
 * 280px，内部滚动），勾选行 → Checkbox；目录数据（groups/status/retry）
 * 由父级 useModelCatalog 提供并共享。
 *
 * @module dsh-llm-fallback/client/components/CatalogPicker
 */

import * as React from 'react';
import { filteredCatalogGroups } from '../lib/catalog.ts';
import type { CatalogGroup, TFn } from '../types.ts';
import { SectionCard } from './fields.tsx';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Checkbox } from './ui/checkbox.tsx';
import { Input } from './ui/input.tsx';
import { ScrollArea } from './ui/scroll-area.tsx';

/** picker 的目录数据与状态（父级共享）。 */
export interface CatalogData {
  groups: CatalogGroup[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  onRetry(): void;
}

/** 模型目录 picker props。 */
export interface CatalogPickerProps {
  t: TFn;
  /** 提示文案键（catalogHint）。 */
  hintKey: string;
  catalog: CatalogData;
  selected: Record<string, boolean>;
  onToggle(provider: string, model: string): void;
  writable: boolean;
  busy: boolean;
  search: string;
  onSearch(text: string): void;
}

/** 配置卡：可用模型目录（provider 分组 + 搜索 + 勾选）。 */
export function CatalogPicker(props: CatalogPickerProps): React.ReactElement {
  const { t, catalog } = props;
  const selectedCount = Object.values(props.selected).filter(Boolean).length;

  let body: React.ReactNode;
  if (catalog.status === 'loading' || catalog.status === 'idle') {
    body = (
      <div className="rounded-md border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
        {t('catalogLoading')}
      </div>
    );
  } else if (catalog.status === 'error') {
    body = (
      <div className="flex flex-col items-start gap-2">
        <div className="text-xs text-muted-foreground">{t('catalogError')}</div>
        <Button variant="outline" size="sm" onClick={catalog.onRetry}>
          {t('catalogRetry')}
        </Button>
      </div>
    );
  } else if (catalog.groups.length === 0) {
    body = (
      <div className="rounded-md border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
        {t('catalogEmpty')}
      </div>
    );
  } else {
    const visibleGroups = filteredCatalogGroups(catalog.groups, props.search);
    body = (
      <div className="flex flex-col gap-2">
        <Input
          type="search"
          className="h-8 bg-background"
          placeholder={t('catalogSearch')}
          aria-label={t('searchAria')}
          value={props.search}
          onChange={(event) => props.onSearch(event.target.value)}
        />
        {visibleGroups.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-3 py-3 text-center text-xs text-muted-foreground">
            {t('catalogNoMatch')}
          </div>
        ) : (
          <ScrollArea className="max-h-[300px] bg-background">
            <div className="flex flex-col gap-0.5 p-1.5">
              {visibleGroups.map((group) => (
                <div key={group.id} className="flex flex-col gap-0.5">
                  <div className="px-2 pt-1.5 pb-0.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
                    {group.id}
                  </div>
                  {group.models.map((model) => {
                    const key = group.id + '/' + model.id;
                    return (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition-colors duration-150 hover:bg-accent"
                      >
                        <Checkbox
                          checked={props.selected[key] === true}
                          disabled={!props.writable || props.busy}
                          onCheckedChange={() =>
                            props.onToggle(group.id, model.id)
                          }
                        />
                        <span className="min-w-0 truncate">
                          {model.name ?? model.id}
                        </span>
                        <span className="min-w-0 shrink-0 truncate text-xs text-muted-foreground">
                          {model.id}
                        </span>
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </ScrollArea>
        )}
      </div>
    );
  }

  return (
    <SectionCard
      title={t('catalog')}
      hint={t(props.hintKey)}
      action={
        selectedCount > 0 ? (
          <Badge
            variant="outline"
            className="border-border bg-secondary px-2 py-0.5 text-xs leading-4 font-medium tabular-nums text-foreground"
          >
            {String(selectedCount)}
          </Badge>
        ) : undefined
      }
    >
      {body}
    </SectionCard>
  );
}

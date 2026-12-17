/**
 * 配置卡复用的小型表单行组件（纯展示，状态与逻辑在 FallbackCard）。
 *
 * 布局对齐 shadcn Field 形态：左侧标签 + 次级说明，右侧控件；开关用
 * Switch、数值用 Input(type=number)。
 *
 * @module dsh-llm-fallback/client/components/fields
 */

import * as React from 'react';
import { parseCountInput } from '../lib/settings.ts';
import { cn } from '../lib/cn.ts';
import { Input } from './ui/input.tsx';
import { Switch } from './ui/switch.tsx';

/**
 * 区块卡片：统一配置卡的视觉分组（标题 + 可选说明/右侧操作 + 内容）。
 * 白底容器在宿主设置面板的背景上提供清晰边界，内部各行不再各自加框。
 */
export function SectionCard(props: {
  title: React.ReactNode;
  hint?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}): React.ReactElement {
  return (
    <section
      className={cn(
        'flex flex-col gap-2.5 rounded-lg border border-border bg-surface px-3.5 py-3',
        props.className,
      )}
      data-testid={props.testId}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="text-[13px] font-semibold leading-5 text-foreground">
            {props.title}
          </div>
          {props.hint ? (
            <div className="text-xs leading-relaxed text-muted-foreground">
              {props.hint}
            </div>
          ) : null}
        </div>
        {props.action ? (
          <div className="flex shrink-0 items-center gap-2">{props.action}</div>
        ) : null}
      </div>
      <div className="flex flex-col gap-2.5">{props.children}</div>
    </section>
  );
}

/** 左侧「标签 + 次级说明」组合（行布局共用）。 */
function FieldLabels(props: {
  label: string;
  hint: string;
}): React.ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[13px] font-medium leading-5 text-foreground">
        {props.label}
      </span>
      <span className="text-xs leading-relaxed text-muted-foreground">
        {props.hint}
      </span>
    </div>
  );
}

/** 开关行：Switch + 加粗标签 + 次级说明（启用 / 冷却共用）。 */
export function SwitchRow(props: {
  checked: boolean;
  disabled: boolean;
  onChange(): void;
  label: string;
  hint: string;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-3">
      <FieldLabels label={props.label} hint={props.hint} />
      <Switch
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={() => props.onChange()}
        aria-label={props.label}
      />
    </div>
  );
}

/** 数字行：左侧标签+说明，右侧 number 输入（非负整数解析）。 */
export function NumberRow(props: {
  label: string;
  hint: string;
  value: number;
  disabled: boolean;
  onChange(value: number): void;
}): React.ReactElement {
  return (
    <div className="flex items-center justify-between gap-3">
      <FieldLabels label={props.label} hint={props.hint} />
      <Input
        type="number"
        min={0}
        className="h-7 w-[96px] shrink-0 text-right tabular-nums"
        value={String(props.value)}
        disabled={props.disabled}
        onChange={(event) =>
          props.onChange(parseCountInput(event.target.value))
        }
      />
    </div>
  );
}

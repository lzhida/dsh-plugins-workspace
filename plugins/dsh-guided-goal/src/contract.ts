/**
 * 目标契约：固定 5 段 markdown objective 的渲染、解析与缺项判定。
 *
 * 5 段格式对齐 oh-my-pi 的 guided-goal（`## Objective` / `## Success criteria` /
 * `## Verification` / `## Boundaries` / `## Stop conditions`）。轮数预算折成
 * Stop conditions 的末条 bullet，让 objective 自洽——dsh goal-round-driver 每轮
 * 把 objective 原文随 `<goal_round>` 携带，契约必须不依赖外部上下文即可读懂。
 */

/** 契约的 5 个字段（顺序即 objective 里的段顺序）。 */
export type ContractField =
  | 'objective'
  | 'successCriteria'
  | 'verification'
  | 'boundaries'
  | 'stopConditions';

/** 固定段顺序。 */
export const CONTRACT_FIELDS: readonly ContractField[] = [
  'objective',
  'successCriteria',
  'verification',
  'boundaries',
  'stopConditions',
];

/** 字段 → objective 标题（英文，对齐 omp）。 */
export const SECTION_HEADINGS: Record<ContractField, string> = {
  objective: 'Objective',
  successCriteria: 'Success criteria',
  verification: 'Verification',
  boundaries: 'Boundaries',
  stopConditions: 'Stop conditions',
};

/** 缺项段落占位文案（供解析回读时识别为缺项）。 */
export const UNSET_TEXT = '未指定';

/** 缺项段落的占位 bullet（契约不完整时提示由 {@link incompleteFields} 给出）。 */
export const UNSET_BULLET = `- (${UNSET_TEXT})`;

/** 未在访谈里指定轮数时的默认上限。 */
export const DEFAULT_MAX_GOAL_ROUNDS = 8;

/** 接受的最大轮数上限（dsh-goal 只要求正整数，这里给一个防呆上界）。 */
export const MAX_GOAL_ROUNDS = 1000;

/** 一份目标契约（各列表为空数组表示该段缺项）。 */
export interface GoalContract {
  readonly objective: string;
  readonly successCriteria: readonly string[];
  readonly verification: readonly string[];
  readonly boundaries: readonly string[];
  readonly stopConditions: readonly string[];
}

/** 把任意文本压成单行（去首尾空白、内部换行/制表折成单个空格）。 */
export function singleLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** 把整数值夹到 [1, {@link MAX_GOAL_ROUNDS}]；非法（非整数或 < 1）返回 undefined。 */
export function clampMaxGoalRounds(value: number): number | undefined {
  if (!Number.isInteger(value) || value < 1) return undefined;
  return Math.min(value, MAX_GOAL_ROUNDS);
}

/** 渲染出的预算条目形态（用于回读/重渲染时去重，避免同一行出现两次）。 */
export const BUDGET_LINE_PATTERN = /^轮数上限：\d+ 轮（maxGoalRounds=\d+）/u;

/** Stop conditions 末尾的预算条目（不含 bullet 前缀，同时可供 {@link parseMaxGoalRounds} 回读）。 */
export function budgetLine(maxGoalRounds: number): string {
  return `轮数上限：${maxGoalRounds} 轮（maxGoalRounds=${maxGoalRounds}）；达到上限即停止并回报，不得自行加轮。`;
}

/** 该字段是否缺项。 */
export function isFieldEmpty(
  contract: GoalContract,
  field: ContractField,
): boolean {
  if (field === 'objective') return singleLine(contract.objective).length === 0;
  return contract[field].length === 0;
}

/** 契约里所有缺项的字段（按固定顺序）。 */
export function emptyFields(contract: GoalContract): readonly ContractField[] {
  return CONTRACT_FIELDS.filter((field) => isFieldEmpty(contract, field));
}

/** 会触发「模型可能自行判定完成」提示的缺项字段（只关心成功标准与验证方式）。 */
export function incompleteFields(
  contract: GoalContract,
): readonly ContractField[] {
  return (['successCriteria', 'verification'] as const).filter((field) =>
    isFieldEmpty(contract, field),
  );
}

/** 把契约渲染成固定 5 段 markdown objective（每段至少一条 bullet）。 */
export function renderObjective(
  contract: GoalContract,
  maxGoalRounds: number,
): string {
  const section = (heading: string, bullets: readonly string[]): string =>
    [
      `## ${heading}`,
      ...(bullets.length === 0
        ? [UNSET_BULLET]
        : bullets.map((item) => `- ${item}`)),
    ].join('\n');

  const objectiveText = singleLine(contract.objective);
  const list = (items: readonly string[]): string[] =>
    items.map(singleLine).filter((item) => item.length > 0);

  const sections: string[] = [
    section(
      SECTION_HEADINGS.objective,
      objectiveText.length === 0 ? [] : [objectiveText],
    ),
    section(SECTION_HEADINGS.successCriteria, list(contract.successCriteria)),
    section(SECTION_HEADINGS.verification, list(contract.verification)),
    section(SECTION_HEADINGS.boundaries, list(contract.boundaries)),
    section(SECTION_HEADINGS.stopConditions, [
      ...list(contract.stopConditions).filter(
        (item) => !BUDGET_LINE_PATTERN.test(item),
      ),
      budgetLine(maxGoalRounds),
    ]),
  ];
  return sections.join('\n\n');
}

const HEADING_PATTERN =
  /^#{2}\s*(Objective|Success criteria|Verification|Boundaries|Stop conditions)\s*$/iu;
const BULLET_PATTERN = /^\s*(?:[-*]|\d+\.)\s+(.*)$/u;

const HEADING_TO_FIELD: Record<string, ContractField> = Object.fromEntries(
  CONTRACT_FIELDS.map((field) => [
    SECTION_HEADINGS[field].toLowerCase(),
    field,
  ]),
) as Record<string, ContractField>;

/** 解析 5 段 markdown objective；五个标题齐全且 Objective 非空才返回契约。 */
export function parseContract(raw: string): GoalContract | undefined {
  const sections = new Map<ContractField, string[]>();
  let current: ContractField | undefined;
  for (const line of raw.split(/\r?\n/u)) {
    const heading = HEADING_PATTERN.exec(line);
    if (heading !== null) {
      const field = HEADING_TO_FIELD[heading[1].toLowerCase()];
      if (field === undefined) return undefined;
      current = field;
      if (!sections.has(field)) sections.set(field, []);
      continue;
    }
    if (current === undefined) continue;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const bucket = sections.get(current);
    if (bucket === undefined) continue;
    const bullet = BULLET_PATTERN.exec(line);
    if (bullet !== null) {
      bucket.push(bullet[1].trim());
      continue;
    }
    // 非 bullet 行：接到上一条；段内还没有条目时开启一条（容忍纯段落写法）。
    if (bucket.length > 0)
      bucket[bucket.length - 1] =
        `${bucket[bucket.length - 1]} ${trimmed}`.trim();
    else bucket.push(trimmed);
  }

  for (const field of CONTRACT_FIELDS) {
    if (!sections.has(field)) return undefined;
  }
  const items = (field: ContractField): string[] =>
    (sections.get(field) ?? [])
      .map(singleLine)
      .filter(
        (item) =>
          item.length > 0 && item !== UNSET_TEXT && item !== `(${UNSET_TEXT})`,
      );
  const objective = items('objective').join(' ').trim();
  if (objective.length === 0) return undefined;
  return {
    objective,
    successCriteria: items('successCriteria'),
    verification: items('verification'),
    boundaries: items('boundaries'),
    stopConditions: items('stopConditions'),
  };
}

/**
 * 从文本里读轮数上限：支持 `maxGoalRounds=12` 与「最多 12 轮 / 上限 12 轮」。
 * 读不到或非法（< 1）返回 undefined；超上界夹到 {@link MAX_GOAL_ROUNDS}。
 */
export function parseMaxGoalRounds(raw: string): number | undefined {
  const explicit = /maxGoalRounds\s*[=:：]\s*(\d+)/iu.exec(raw);
  if (explicit !== null) return clampMaxGoalRounds(Number(explicit[1]));
  const spoken = /(?:最多|上限|不超过|至多)\s*[：:=]?\s*(\d{1,5})\s*轮/u.exec(
    raw,
  );
  if (spoken !== null) return clampMaxGoalRounds(Number(spoken[1]));
  return undefined;
}

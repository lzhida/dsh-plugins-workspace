/**
 * 配置卡文案字典（zh / en）。
 *
 * 经 plugin.apply 注册进宿主 locale 服务（命名空间 DICT_NS）：当前语言即
 * dsh 的语言配置（Host 偏好存于设置 namespace `locale` 字段 `preference`，
 * 缺省回退浏览器语言，再回退 `en`，与 dsh-client-locale 内置语言目录
 * LOCALE_IDS `['zh','en']` 对齐）。locale 服务缺失（组合未含
 * dsh-client-locale）时 plugin.apply 回退本表 en 字典的静态 t，配置卡
 * 降级可用、apply 不抛错。
 *
 * zh/en 键集一致性由 client-bundle.test.ts 断言（缺译 / 漏译防回归）。
 *
 * @module dsh-llm-fallback/client/dict
 */

/** 文案字典类型：两语言同键集。 */
export type Dict = Record<'zh' | 'en', Record<string, string>>;

export const DICT: Dict = {
  zh: {
    title: '模型回退',
    intro:
      '路由组模式:每个组以独立提供商暴露(提供商 id 即组名),会话选中后请求按成员顺序尝试,首个内容块产出前失败会自动切到下一成员(用户无感知)。冷却/熔断与状态统计见下方各区块。',
    sectionBasics: '基础设置',
    sectionCooldown: '冷却与熔断',
    enabled: '启用',
    enabledDesc: '关闭后不再拦截模型失败',
    cooldownEnabled: '失败成员冷却跳过',
    cooldownEnabledHint:
      '成员重试预算耗尽切换后,短时间内后续请求不再从它开始,直接用下一个可用成员;窗口期满自动恢复优先级并重新验证',
    cooldownMs: '冷却窗口时长(毫秒)',
    cooldownMsHint:
      '失败模型保持跳过的时长,窗口过后重新验证并恢复其优先级;0 = 立即过期(等效禁用)',
    cooldownBreaker: '连续失败熔断递增',
    cooldownBreakerHint:
      '同一成员反复失败时冷却窗口按指数增长(首次失败仍是普通冷却窗口,单次偶发失败零变化);冷却到期后进入稳定观察期,优先级低于其他可用成员,没有其他可用成员时仍会半开试探;期间再失败则继续翻倍,安静度过即视为恢复',
    cooldownBreakerCapMs: '熔断窗口上限(毫秒)',
    cooldownBreakerCapMsHint:
      '熔断递增窗口的封顶(不会低于普通冷却窗口),与配额派生及 retry-after 时长上限相互独立',
    cooldownStabilizationMs: '稳定观察期时长(毫秒)',
    cooldownStabilizationMsHint:
      '冷却到期后该成员仍可作为半开试探,但优先级低于其他可用成员;观察期内再失败则窗口继续翻倍,安静度过即视为恢复并清零失败计数;0 = 冷却到期后不再观察(会话指定模型在冷却窗内直接重试仍可能递增)',
    runtimeTitle: '状态与统计',
    runtimeReload: '刷新',
    runtimeAttempts: '今日尝试',
    runtimeFailures: '今日失败',
    runtimeSwitches: '今日切换',
    runtimeCooldowns: '冷却中',
    runtimeGroups: '路由组',
    runtimeGroupsEmpty: '尚未配置路由组',
    runtimeCooling: '冷却中',
    runtimeMemberPrimary: '首选',
    runtimeCooldownRoutes: '冷却中的模型',
    runtimeSrcReported: '来源:上游上报重置',
    runtimeSrcQuota: '来源:配额窗口',
    runtimeSrcRetryAfter: '来源:Retry-After',
    runtimeSrcBreaker: '来源:熔断递增',
    runtimeSrcDefault: '来源:默认冷却',
    runtimeSticky: '会话粘性路由',
    runtimeStickyEmpty: '暂无会话路由记录',
    runtimeStickySeqHint: '本会话累计组内切换后成功请求数',
    runtimeRecent: '最近切换',
    runtimeRecentEmpty: '暂无切换记录',
    sectionGroups: '模型路由组',
    groups: '模型路由组(每组作为可选提供商,请求内自动切换成员)',
    groupsHint:
      '每个组以独立提供商暴露(提供商 id 即组名),该提供商下只有一个同名模型;在会话里选中它后,请求按成员顺序尝试,首个内容块产出前失败会自动切到下一成员(用户无感知),已产出内容后不再切换。组成员复用冷却/熔断记录',
    groupsEmpty: '尚未配置路由组;可添加组并从下方模型目录挑选成员',
    groupsAdd: '添加路由组',
    groupsRemove: '删除路由组',
    groupName: '组名',
    groupNamePlaceholder: '自定义组名(如 主力)',
    groupDisplayName: '显示名(可选)',
    groupDesc: '描述(可选)',
    groupMembers: '成员(按顺序尝试)',
    groupMembersEmpty: '尚未添加成员;从目录挑选追加到末尾',
    groupAddMember: '添加成员',
    groupMemberEffort: '推理力度覆盖',
    groupMemberEffortPlaceholder: '力度(留空沿用)',
    groupMemberMaxTokens: '输出上限',
    groupMemberMaxTokensPlaceholder: '上限(留空透传)',
    groupsInvalid:
      '路由组无效:组名须非空、≤64 字符、无首尾空白、不含 "/" 与控制字符且唯一;每组至少一个成员,成员 provider/model 不能为空且不能使用任何路由组名(禁止自嵌套)',
    save: '保存',
    discard: '放弃修改',
    saving: '保存中…',
    saved: '已保存',
    failed: '保存失败,请重试',
    conflict: '配置已在别处被修改,请放弃草稿后重试',
    loading: '正在载入配置…',
    unavailable: '配置存储不可用',
    readonly: '只读连接,无法修改',
    dirty: '有未保存的修改',
  },
  en: {
    title: 'Model fallback',
    intro:
      'Route-group mode: each group is exposed as its own provider (provider id = group name); once a session selects it, the request tries members in order and transparently switches to the next member on failure before the first content chunk. Cooldown, breaker and status panels live in the sections below.',
    sectionBasics: 'Basics',
    sectionCooldown: 'Cooldown & circuit breaker',
    enabled: 'Enabled',
    enabledDesc: 'When off, model failures are no longer intercepted',
    cooldownEnabled: 'Cooldown skip for failed members',
    cooldownEnabledHint:
      'After a member exhausts its retry budget and the chain switches away, subsequent requests skip it for a short window and start from the next healthy member; it is re-verified when the window expires',
    cooldownMs: 'Cooldown window (ms)',
    cooldownMsHint:
      'How long a failed model stays skipped before being re-verified and restored to its priority position; 0 = expire immediately (disabled)',
    cooldownBreaker: 'Circuit-breaker escalation',
    cooldownBreakerHint:
      'When the same member keeps failing, its cooldown window grows exponentially. The first failure still uses the plain window, so one-off failures change nothing. After the window expires, the member enters a lower-priority stabilization period; it remains a half-open probe when no other member is available.',
    cooldownBreakerCapMs: 'Breaker window cap (ms)',
    cooldownBreakerCapMsHint:
      'Upper bound applied to the escalated window (never below the plain cooldown window); independent from the cap that governs quota-derived durations',
    cooldownStabilizationMs: 'Stabilization period (ms)',
    cooldownStabilizationMsHint:
      'After the cooldown expires, the member remains a half-open probe but is lower priority than other available members; another failure during observation doubles the window again, while a quiet period means recovery and resets the counter; 0 = no post-cooldown observation (a direct retry of the session model during its cooldown may still escalate)',
    runtimeTitle: 'Status & usage',
    runtimeReload: 'Refresh',
    runtimeAttempts: 'Attempts',
    runtimeFailures: 'Failures',
    runtimeSwitches: 'Switches',
    runtimeCooldowns: 'Cooling',
    runtimeGroups: 'Route groups',
    runtimeGroupsEmpty: 'No route groups configured',
    runtimeCooling: 'cooling',
    runtimeMemberPrimary: 'primary',
    runtimeCooldownRoutes: 'Cooling models',
    runtimeSrcReported: 'source: upstream reset',
    runtimeSrcQuota: 'source: quota window',
    runtimeSrcRetryAfter: 'source: Retry-After',
    runtimeSrcBreaker: 'source: breaker escalation',
    runtimeSrcDefault: 'source: default cooldown',
    runtimeSticky: 'Session sticky routes',
    runtimeStickyEmpty: 'No session routes recorded yet',
    runtimeStickySeqHint: 'Total in-group successful switches for this session',
    runtimeRecent: 'Recent switches',
    runtimeRecentEmpty: 'No switches recorded yet',
    sectionGroups: 'Model route groups',
    groups:
      'Model route groups (each group is its own selectable provider that switches members inside a request)',
    groupsHint:
      'Each group is exposed as its own provider (provider id = group name) with a single model of the same name; when a session selects it, the request tries members in order and switches transparently to the next member on failure before the first content chunk (no switch after content is emitted). Members share cooldown/breaker records',
    groupsEmpty:
      'No route groups yet — add a group and pick members from the catalog below',
    groupsAdd: 'Add route group',
    groupsRemove: 'Remove route group',
    groupName: 'Group name',
    groupNamePlaceholder: 'custom name, e.g. main',
    groupDisplayName: 'Display name (optional)',
    groupDesc: 'Description (optional)',
    groupMembers: 'Members (tried in order)',
    groupMembersEmpty: 'No members yet — pick from the catalog to append',
    groupAddMember: 'Add member',
    groupMemberEffort: 'Reasoning effort override',
    groupMemberEffortPlaceholder: 'effort (empty = keep)',
    groupMemberMaxTokens: 'Output cap',
    groupMemberMaxTokensPlaceholder: 'cap (empty = pass through)',
    groupsInvalid:
      'Invalid route group: names must be non-empty, at most 64 chars, have no leading/trailing whitespace and no "/" or control characters, and be unique; each group needs at least one member; member provider/model must be non-empty and member provider must not be any route group name (no nesting)',
    save: 'Save',
    discard: 'Discard',
    saving: 'Saving…',
    saved: 'Saved',
    failed: 'Save failed, please retry',
    conflict: 'Settings changed elsewhere; discard the draft and retry',
    loading: 'Loading settings…',
    unavailable: 'Settings storage unavailable',
    readonly: 'Read-only connection; settings cannot be changed',
    dirty: 'Unsaved changes',
  },
};

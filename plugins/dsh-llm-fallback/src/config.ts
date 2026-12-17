/**
 * dsh-llm-fallback 配置 schema。
 *
 * 命名/默认值对齐 oh-my-pi 的 `retry.*` 子树:
 * - `enabled`: 总开关
 * - `fallbackChains`:纯回退候选队列(**不含主模型**——会话页面指定的
 *     provider/model 就是事实主模型,失败后按队列顺序切换);数组项可为
 *     - `string`(旧 0.2.x 形态,`'provider/model'`,自动归一化为对象)或
 *     - `object`(`{provider, model, displayName?, description?}`,可在 dsh 设置
 *       面板里展示为可读条目;若 dsh 前端支持 `modelList` role 则渲染为模型
 *       复选框 + 拖拽排序的 picker)
 * - `retriesBeforeSwitch`（0.6.0 起**已移除**）:每候选重试预算固定跟随官方
 *   `dsh-llm-retry`（provider retryPolicy 的 `maxRetries`，宿主默认 5），
 *   同候选重试一律由官方 retry 执行器完成，预算耗尽后本插件切换下一候选；
 *   旧配置残留值被宽松解析自然忽略，无需迁移。provider retryPolicy 本身
 *   可编辑（llm-deepseek 顶层 volatile 字段 / llm-pi-ai 的
 *   providers.<id>.retryPolicy，保存即经 loader/volatile-update 热更新）；
 *   `always` 模式策略（无限重试、无 maxRetries）整体透传官方决策（永不提前切）。
 * - `maxRetries`:单次请求最多**切换候选**次数(不含同候选重试);
 *   `0` = 链长(会话模型失败后可依次切完整个队列才报错)
 * - `baseDelayMs` / `maxDelayMs`:指数退避的初值与上界;`0` = 禁用退避(失败后立即重试/切换)
 * - `cooldownEnabled` / `cooldownMs`:失败候选冷却跳过(默认开,300000ms = 5 分钟)——
 *   白名单失败耗尽每候选重试预算并切换后,失败方(provider+model)进入冷却窗:
 *   窗口内后续 step 不再从它开始(`agent/request` 直接改写为链上第一个可用候选,
 *   即"从下一个回退模型或此前验证可用的候选开始"),窗口期满自动恢复优先级并
 *   重新验证是否恢复;剩余候选全部在冷却中时退回原语义(冷却绝不吞掉全部候选);
 *   非白名单失败与预算内的同候选重试不记冷却
 * - `quotaCooldownEnabled` / `quotaCooldownMs` / `cooldownCapMs`:配额感知的
 *   自适应冷却(默认开,配额档 18000000ms = 5 小时,硬上限 604800000ms =
 *   7 天)——订阅制提供商(GLM Coding Plan / MiniMax Token Plan 等)的用量
 *   窗口耗尽失败(GLM 1308/1310、MiniMax 2056,详见 src/quota.ts 样本依据)
 *   冷却至报错携带的重置时间(带重置时间直接采用),无重置时间时用配额档
 *   `quotaCooldownMs`;普通失败(瞬时限流/服务器错误)维持 `cooldownMs`
 *   固定档,行为与旧版完全一致;配额类时长被 `cooldownCapMs` 封顶
 * - `cooldownBreakerEnabled` / `cooldownBreakerCapMs` / `cooldownStabilizationMs`:
 *   连续失败熔断递增(默认开,封顶 1800000ms = 30 分钟,观察期 600000ms =
 *   10 分钟)——同一候选**已连续失败 N 次**后,冷却窗取 `cooldownMs × 2^N`
 *   (首次失败仍是固定档,单次偶发失败零变化),封顶于 `cooldownBreakerCapMs`
 *   (与 `cooldownCapMs` 分离:熔断是本地故障放大,不需要配额级上限;封顶
 *   不会低于固定档——递增只让冷却变长);冷却窗到期进入稳定观察期,期间
 *   该候选继续接流量作半开试探,再失败则窗口继续翻倍,安静度过即视为恢复
 *   并清零计数(观察期 0 = 到期即恢复的旧语义)
 * - 冷却档决策优先级(详见 src/quota.ts):配额族 → retry-after 对齐 →
 *   熔断递增 → 固定档
 * - `retryableCodes`:视为可重试的失败码(白名单;默认对齐 dsh 宿主官方重试码
 *   `dsh-llm` 的 DEFAULT_RETRYABLE_CODES,并保留配额/上下文类超集)
 * - `perTurn`:同一 step(`turn:step`)内是否允许多次切换;`false` = 至多切换一次(one-shot)
 * - `timeWindowEnabled` / `timeWindowRules`:时间窗切换/错峰优先(0.6.0 起,
 *   默认关闭零迁移)——「时间窗=预填冷却表」:窗口内按规则动作把候选经既有
 *   `markCooldown` 通道预填进冷却表(到期 = 窗口结束),窗口结束由既有惰性
 *   过期自动恢复优先级,不引入定时器。窗口为宿主机本地时区的 `HH:mm` 半开
 *   区间(跨夜回绕,相等 = 全天);`block`(高峰避让)冷却命中 provider 的
 *   候选,`prefer`(错峰反向)冷却未命中候选(错峰时段自动优先 DeepSeek)。
 *   语义与解析见 src/schedule.ts;全部候选被预填冷却时降级回原顺序放行
 *   (对齐冷却哲学「绝不吞掉全部候选」)
 * - `roleChains`(0.8.0 起):角色级回退链——`{ 角色id: 链项数组 }` 字典,
 *   按角色(如 `subagent`)配置专属候选池。该角色的请求优先使用其角色链;
 *   未配置的角色(含 `default`)回落全局 `fallbackChains`。同一候选可同时
 *   出现在多个角色链,**冷却状态按 provider/model 共享**(同一候选在一个
 *   角色链被冷却,其它角色链同样跳过——避免一个角色打爆另一个角色的后备)。
 *   `default` 键被明确忽略(全局链恒为默认角色)。角色识别见 src/index.ts
 *   `roleOf`(origin='subagent' / delegationDepth>0 → 'subagent';顶层会话带
 *   agentPreset → 以 preset id 为角色名;header 缺失 → 'default')。
 * - `groups`(0.9.0 起):模型路由组——`{ name, displayName?, description?,
 *   members: [{provider, model, reasoningEffort?}] }` 数组。**每个组就是
 *   一个独立 provider**,provider id 即组名 `name`,该 provider 下只暴露
 *   一个同名模型 `name`(不再使用 `fallback` 虚拟提供商与 `group/<name>`
 *   前缀)。会话里选中该组模型即走组适配器,按成员顺序在**单次请求内**
 *   透明切换(首个内容块产出前遇白名单失败自动切下一成员,产出后不再
 *   切换;全失败上抛最后的失败)。组内成员复用既有的冷却/熔断记录
 *   (cooldowns/breakers 按 provider/model 键,与 legacy 链共享);成员
 *   provider 禁止写任何已配置组的组名(禁自嵌套)。组名自定义:非空、
 *   不超过 64 字符、无首尾空白、不含 `/` 与控制字符,组间唯一(同时作为
 *   provider id 与模型 id,需与宿主已注册 provider 不冲突)。
 *   legacy 链(fallbackChains/roleChains)语义完全不受影响:组是独立于
 *   回退拦截器的另一条路径。
 *
 * 主模型语义(0.5.0 起):插件配置里没有"主模型"——dsh 会话页面指定的模型
 * 就是事实主模型。回退推进时自动跳过与会话模型相同的队列项(用户把会话模型
 * 也勾进队列的防呆),旧"首项=主模型"的存量配置因此零迁移、行为不劣化。
 *
 * 设计简化(本期不做):
 * - 不实现 `fallbackRevertPolicy`(同一 step 链耗尽后切回会话指定模型);回退状态
 *   以 `turn:step` 为 key,新 step 天然从会话指定模型重新开始
 * - 不实现 provider/* 通配条目;链中每项就是字面 `provider/model`
 *
 * 渲染设置表单:loader 用 schemastery 把本 schema 投影成 GUI(插件导出
 * `Config` 契约);`fallbackChains` 挂 `role('modelList', ...)` 给 dsh
 * 前端 `SettingsValueField` 提供 picker 渲染提示(若前端不识别此 role,降级为
 * 默认对象数组输入框,功能不受影响)。
 *
 * 国际化(0.3.3):所有字段的 `meta.description` 均为 schemastery i18n 映射
 * `{ '': 英文默认, zh: 中文, en: 英文 }`——与 schemastery 内置 `Schema.i18n()`
 * /`mergeDesc` 的形态一致(`''` 键 = 不认识 i18n 映射的旧渲染端回退文案)。
 * 宿主 `@deepseek-ai/dsh-settings` 的 `describe()` 以 `form.toJSON()` 原样下发
 * 该映射,前端按当前激活语言(dsh 语言配置:Host 偏好 settings 命名空间
 * `locale` 字段 `preference` → 浏览器语言 → en,与 dsh-client-locale 内置语言
 * 目录 LOCALE_IDS `['zh','en']` 对齐)解析显示;语言键不与服务端绑定,换语言
 * 无需重载插件。
 */

import Schema from '@deepseek-ai/schemastery';

import {
  type ResolvedTimeWindow,
  DEFAULT_TIME_WINDOW_RULES,
  resolveTimeWindow,
} from './schedule.ts';

// ── volatile(设置面板可编辑字段)支持 ────────────────────────────────
//
// dsh 的设置面板只投影 **`.volatile()` 标记**的字段:
// `@deepseek-ai/dsh-settings` 的 `describe()` 用 `volatileForm(schema)` 过滤,
// 没有 volatile 字段的条目会被整个丢弃(设置面板不出现该插件,写入还会拒绝
// "Plugin entry X has no volatile fields")。因此本插件的可编辑字段都用
// `.volatile()` 包裹——代价是运行时拿到的是 `Volatile` 引用而非普通值,
// 读取前必须解包(见 unwrapVolatile)。
//
// 判定协议:`Symbol.for('cosmokit.volatile.write')` 是跨模块副本稳定的全局符号
// (cosmokit 的 isVolatile 即 `write in value`),故本地复刻不引入额外依赖。

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

/** 是否为 cosmokit volatile 配置引用(可 get() 取当前值)。 */
export function isVolatileLike(
  value: unknown,
): value is { get: () => unknown } {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value;
}

/** 深度解包 volatile 引用,得到普通值(数组/对象逐层递归)。 */
export function unwrapVolatile(value: unknown): unknown {
  if (isVolatileLike(value)) return unwrapVolatile(value.get());
  if (Array.isArray(value)) return value.map((item) => unwrapVolatile(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, unwrapVolatile(child)]),
    );
  }
  return value;
}

/**
 * 若字段支持 volatile 则标记之,否则原样返回。
 * 守卫写法与社区插件(dsh-context)一致,兼容未被 schemastery 增强的实现。
 */
export function volatileField<T extends { volatile?: unknown }>(field: T): T {
  const volatile = field.volatile;
  return typeof volatile === 'function'
    ? (volatile as () => T).call(field)
    : field;
}

/**
 * `cooldownMs` 的默认值:失败候选的冷却窗口,5 分钟。
 * 窗口内后续 step 不再从该模型开始(直接用下一个可用候选),窗口期满
 * 自动恢复其优先级并重新验证是否恢复——额度按时间周期重置的套餐
 * (如每 5 小时重置)通常在分钟级内不会恢复,5 分钟兼顾效率与优先级。
 */
export const DEFAULT_COOLDOWN_MS = 300_000;

/**
 * `quotaCooldownMs` 的默认值:配额型失败(用量窗口耗尽,详见 src/quota.ts)
 * 无重置时间时的冷却档,5 小时——对齐 GLM Coding Plan / MiniMax Token Plan
 * 的 5 小时用量窗口周期:窗口耗尽后分钟级冷却内必然反复撞墙,按窗口周期
 * 冷却一次到位。
 */
export const DEFAULT_QUOTA_COOLDOWN_MS = 18_000_000;

/**
 * `cooldownCapMs` 的默认值:配额派生与 retry-after 自适应冷却时长的硬上限,7 天——防解析异常或上游异常长等待把
 * 候选冻死(报错重置时间 / retry-after 被解析到极远未来时截断到这里,冷却到期后重新
 * 验证语义自然衔接:未恢复则再次冷却)。熔断递增另由 cooldownBreakerCapMs 封顶。
 */
export const DEFAULT_COOLDOWN_CAP_MS = 604_800_000;

/**
 * `cooldownBreakerCapMs` 的默认值:连续失败熔断递增窗口的独立封顶,30 分钟。
 * 与 `cooldownCapMs`(自适应冷却总上限,7 天)分离:熔断是**本地**故障放大
 * (同一候选连续失败 → 窗口指数递增),不需要配额级的周/月上限;两套封顶
 * 各司其职,互不牵连。
 */
export const DEFAULT_COOLDOWN_BREAKER_CAP_MS = 1_800_000;

/**
 * `cooldownStabilizationMs` 的默认值:稳定观察期时长,10 分钟。
 * 冷却窗到期后进入观察期(该候选继续接流量、半开试探):期间再失败 → 连败
 * 计数 +1、窗口继续翻倍;观察期满且期间无失败 → 视为恢复,连败计数清零。
 * `0` = 关闭观察期(= 到期即恢复的旧语义,此时熔断递增不再触发)。
 */
export const DEFAULT_COOLDOWN_STABILIZATION_MS = 600_000;

/**
 * schemastery `meta.description` 的 i18n 映射形态。
 * `''` 键 = 默认文案(英文;旧渲染端不识别映射时原样显示),其余键为
 * BCP 47 语言 id(`zh` / `en` 与 dsh 客户端内置语言目录对齐)。
 */
export type SchemaDescription = { '': string } & Partial<
  Record<string, string>
>;

/**
 * 构造设置表单字段描述的 i18n 映射。
 *
 * - `en` 同时写入 `''` 与 `en` 键:`''` 是 schemastery `mergeDesc` 语义下的
 *   默认回退文案,保证不识别映射的渲染端(旧宿主 / 纯文本投影)看到的仍是
 *   改造前的英文描述,行为零回归;
 * - `zh` 是中文文案,由前端 locale 服务按激活语言解析;
 * - dsh 客户端当前内置语言只有 `zh` / `en`(dsh-client-locale 的
 *   LOCALE_IDS),新增语言时宿主回退链会落到 `en`,无需本插件参与。
 *
 * @param en - 英文描述(默认文案)。
 * @param zh - 中文描述。
 * @returns 可 JSON 序列化的描述映射(经 settings.describe 的 toJSON 下发)。
 */
export function desc(en: string, zh: string): SchemaDescription {
  return { '': en, en, zh };
}

/**
 * 把 i18n 映射写入字段描述(schemastery 官方 Meta 类型允许
 * `description?: string | Dict<string>`,见其类型声明 Schemastery.Meta;
 * 但链式方法 `description(text: string)` 的参数声明滞后——方法体只是把值
 * 原样写入 meta.description,运行时与宿主前端的 mergeDesc/resolveText 均
 * 按映射处理)。全仓唯一断言点,收窄该声明滞后。
 *
 * @param field - 待描述的 schema 节点(链式构造中的当前值)。
 * @param text - desc() 产出的 i18n 映射。
 * @returns 同一 schema 节点(保持链式语义,meta.description 已写入映射)。
 */
function setDescription<F extends { description(text: string): F }>(
  field: F,
  text: SchemaDescription,
): F {
  return field.description(text as unknown as string);
}

/** 退避延迟的下限语义:0 = 禁用退避;负数/非有限数在 resolveConfig 中回落默认值。 */

/**
 * 默认视为可重试的稳定失败码。
 *
 * 码表对齐 dsh 宿主的失败分类(宿主 0.2.0-rc.2 实装代码):
 * - `SERVER`——5xx 服务器错误(deepseek 适配器与 pi-ai 适配器的 `classifyPiAiError` 均产出);
 * - `TRANSPORT`——连接类传输失败(openai / @anthropic-ai/sdk 的 `APIConnectionError`,
 *   即 "Connection error.",以及 socket / fetch / 网络中断),宿主官方
 *   `dsh-llm/lib/types/retry-policy.js` 的默认重试码含 `SERVER` 与 `TRANSPORT`;
 * - 相比宿主官方默认(EMPTY_RESPONSE / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT)
 *   额外保留 QUOTA / ACCOUNT_QUOTA / CONTEXT_WINDOW_EXCEEDED——切模型是配额类
 *   失败的本职出路,属本插件的有意超集;
 * - `UNSUPPORTED_REASONING_EFFORT`——deepseek Messages 与 pi-ai 适配器在请求
 *   构建期(网络 I/O 之前)校验 reasoning effort,模型不支持时抛出(消息形如
 *   `provider "X" model "Y" does not support reasoning effort "Z"`)。该失败
 *   对同一模型是确定性的——同 provider 重试必然复现(宿主官方重试码表因此
 *   不含它),切到可能支持该 effort 的下一候选是唯一有意义的恢复路径。
 * - `UNKNOWN_MODEL`——pi-ai 适配器对配置中不存在的模型在请求构建期抛出
 *   (`pi-ai provider "X" has no configured model "Y"`):用户在 dsh 侧删除
 *   模型或改其 id 后,回退队列残留的失效候选必然命中此码。与
 *   UNSUPPORTED_REASONING_EFFORT 同理是确定性失败——同候选重试必然复现,
 *   切到下一候选是唯一有意义的恢复路径;不加它则链推进透传上游,整链在
 *   失效候选上中断。注意边界:网关侧(非本地配置)的模型不存在按 HTTP
 *   状态/消息分类为 INVALID_REQUEST(400)或 PI_AI_ERROR(404),不在此
 *   白名单——INVALID_REQUEST 太宽泛(真 400 参数错误会被无意义切换),
 *   该场景由客户端失效标记 + 显式保存剔除兜底。
 * - `HTTP_408`——网关请求超时(deepseek 路由收到 HTTP 408 且响应体无已知
 *   type 时的兜底码,failure 同时带 `status: 408`)。与 429 同属临时性
 *   失败:HTTP 408 的语义即"请求超时,可原样重发",同候选重试与切换都
 *   有意义。pi-ai 路由的 408 不产出此码(该路由纯文本分类、不透传
 *   status,408 退化为 INVALID_REQUEST/PI_AI_ERROR)——那条路由靠
 *   isFailureRetryable 的 `status === 408` 结构化判定也够不到(无 status
 *   可判),属宿主上游缺口,见 README 故障排查。
 *
 * 历史:0.3.1 及之前默认含 omp 系码 `NETWORK` / `SERVER_ERROR`,宿主两套适配器
 * 均不产出这两个码,导致 "Connection error."(`TRANSPORT`)与 5xx(`SERVER`)
 * 不触发切换;0.3.2 起修正,并对存量用户配置做旧码→新码的并集别名
 * (见 RETRYABLE_CODE_ALIASES)。0.4.1 补入 `UNSUPPORTED_REASONING_EFFORT`。
 * 0.6.0 补入 `UNKNOWN_MODEL`(失效候选兜底)。0.7.0 补入 `HTTP_408`
 * (网关请求超时)。
 */
export const DEFAULT_RETRYABLE_CODES: readonly string[] = [
  'RATE_LIMIT',
  'QUOTA',
  'ACCOUNT_QUOTA',
  'CONTEXT_WINDOW_EXCEEDED',
  'EMPTY_RESPONSE',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'UNSUPPORTED_REASONING_EFFORT',
  'UNKNOWN_MODEL',
  'HTTP_408',
] as const;

/**
 * 存量配置兼容:旧默认白名单码(omp 系命名)→ 宿主实际失败码。
 * resolveConfig 解析用户自定义 retryableCodes 时按并集补入别名码
 * (旧码保留无害——宿主适配器从不产出它们)。
 */
export const RETRYABLE_CODE_ALIASES: Readonly<Record<string, string>> = {
  NETWORK: 'TRANSPORT',
  SERVER_ERROR: 'SERVER',
};

/** 单条回退链项的规整形态:内部统一用此形态。 */
export interface ChainEntry {
  provider: string;
  model: string;
  /** 展示名(用户在 dsh 设置面板里看到的标签);缺省回填 `${provider}/${model}`。 */
  displayName: string;
  /** 备注(可选);前端可作为副标题或 tooltip。 */
  description: string;
  /**
   * 候选级推理力度覆盖(adapter 自有的力度 id,如 "medium";dsh-llm 类型层
   * 是不透明 branded string,插件不做枚举校验):链切到该候选时随
   * agent.model.select 一起写入。缺省 = 沿用切换前 selection 的力度
   * (旧行为)。候选不支持该 id 时宿主报 UNSUPPORTED_REASONING_EFFORT,
   * 该次失败照常走回退流程切下一候选。
   */
  reasoningEffort?: string;
  /**
   * 候选级单请求输出上限覆盖(正整数 token 数):路由到该候选的请求在
   * agent/request waterfall 里浅拷贝覆盖 maxTokens(waterfall 允许调整
   * controls,不允许改 provider/model/effort)。会话指定模型不勾进队列
   * 时其请求永不命中(命中判定纯按请求路由;若把会话模型也勾进队列,
   * 该模型自身请求同样按路由命中该项覆盖)。
   * 缺省 = 透传会话原值(零回归)。
   */
  maxTokens?: number;
  /**
   * 归属角色(0.8.0 起):链项默认归属全局角色 `default`,放进该角色的
   * 候选池;配置了 `roleChains` 时,该角色链的成员被标记对应角色,同一
   * 候选可同时出现在多个角色链(冷却共享,见 src/index.ts 冷却表)。
   * 角色链不覆盖默认角色——default 恒为全局兜底。
   */
  label?: string;
}

/** 角色级链映射的规整形态(0.8.0 起):key=角色 id,value=该角色专属链项列表。 */
export type RoleChains = ReadonlyMap<string, ReadonlyArray<ChainEntry>>;

/** 路由组成员的规整形态(0.9.0 起):组内按顺序尝试的最小模型描述。 */
export interface GroupMember {
  /** 成员 provider 路由键;禁止为任何已配置组的组名(禁自嵌套)。 */
  provider: string;
  /** 成员在 provider 内的模型 id。 */
  model: string;
  /**
   * 成员级推理力度覆盖(adapter 自有力度 id):组适配器向该成员派发请求时
   * 覆盖会话原力度;缺省 = 透传会话原值。成员不支持该 id 时该成员请求失败
   * (UNSUPPORTED_REASONING_EFFORT),组适配器照常切下一成员。
   */
  reasoningEffort?: string;
}

/** 组名最大长度(同时作为 provider id 与模型 id)。 */
export const GROUP_NAME_MAX_LENGTH = 64;

/**
 * 校验自定义组名:非空、≤64 字符、无首尾空白、不含 `/` 与控制字符。
 * 组名同时作为宿主 provider id 与该 provider 下唯一模型 id。
 */
export function isValidGroupName(name: string): boolean {
  if (name.length === 0 || name.length > GROUP_NAME_MAX_LENGTH) return false;
  if (name.trim() !== name) return false;
  if (name.includes('/')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  return true;
}

/**
 * 单个路由组的规整形态(0.9.0 起):name 唯一、members 非空且有序。
 * 该组以 provider id = name、模型 id = name 暴露。
 */
export interface ModelGroup {
  /** 组 id(同时是 provider id 与模型 id);自定义名称且全组唯一。 */
  name: string;
  /** 展示名;缺省回填 name。 */
  displayName: string;
  /** 可选备注。 */
  description: string;
  /** 有序成员列表(非空);按顺序尝试。 */
  members: ReadonlyArray<GroupMember>;
}

/**
 * 校验并归一单个路由组:返回规整形态或 `{error}`(与 normalizeChainEntry
 * 风格一致)。规则:
 * - `name` 非空字符串且通过 isValidGroupName(错误信息带 groups[i] 定位);
 * - `displayName` 缺省回填 name;`description` 缺省空串;
 * - `members` 必须为非空数组;每项 provider/model 非空字符串;
 *   reasoningEffort 可选非空字符串。
 * - 成员 provider 不得等于任何组名(禁自嵌套)在 resolveConfig 收齐全部
 *   组名后统一校验。
 */
export function normalizeGroup(
  raw: unknown,
  index: number,
): ModelGroup | { error: string } {
  const where = `groups[${index}]`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `${where} must be an object` };
  }
  const obj = raw as {
    name?: unknown;
    displayName?: unknown;
    description?: unknown;
    members?: unknown;
  };
  if (typeof obj.name !== 'string' || obj.name.length === 0) {
    return { error: `${where}.name must be a non-empty string` };
  }
  if (!isValidGroupName(obj.name)) {
    return {
      error: `${where}.name = ${JSON.stringify(obj.name)} must be a non-empty name of at most ${GROUP_NAME_MAX_LENGTH} chars without leading/trailing whitespace, "/" or control characters`,
    };
  }
  const membersRaw = obj.members;
  if (!Array.isArray(membersRaw) || membersRaw.length === 0) {
    return {
      error: `${where}.members must be a non-empty array of member objects`,
    };
  }
  const members: GroupMember[] = [];
  for (let j = 0; j < membersRaw.length; j++) {
    const memberWhere = `${where}.members[${j}]`;
    const memberRaw = membersRaw[j];
    if (
      memberRaw === null ||
      typeof memberRaw !== 'object' ||
      Array.isArray(memberRaw)
    ) {
      return { error: `${memberWhere} must be an object` };
    }
    const m = memberRaw as {
      provider?: unknown;
      model?: unknown;
      reasoningEffort?: unknown;
    };
    const provider = typeof m.provider === 'string' ? m.provider : '';
    const model = typeof m.model === 'string' ? m.model : '';
    if (provider.length === 0 || model.length === 0) {
      return {
        error: `${memberWhere} must have non-empty "provider" and "model"`,
      };
    }
    let reasoningEffort: string | undefined;
    const effortRaw = m.reasoningEffort;
    if (effortRaw !== undefined && effortRaw !== null && effortRaw !== '') {
      if (typeof effortRaw !== 'string') {
        return {
          error: `${memberWhere}.reasoningEffort must be a non-empty string (adapter-owned effort id)`,
        };
      }
      reasoningEffort = effortRaw;
    }
    members.push({
      provider,
      model,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    });
  }
  return {
    name: obj.name,
    displayName:
      typeof obj.displayName === 'string' && obj.displayName.length > 0
        ? obj.displayName
        : obj.name,
    description: typeof obj.description === 'string' ? obj.description : '',
    members,
  };
}

/** 归一角色名:非空字符串;空串/非法回落 `default`。 */
export function normalizeRole(val: unknown, key: string): string {
  if (typeof val === 'string' && val.length > 0) return val;
  console.warn(
    `[dsh-llm-fallback] role "${key}" is not a non-empty string; falling back to default`,
  );
  return 'default';
}

/** 校验并规范化一条链项:`provider/model` 形式,且两段均非空。 */
export function parseChainEntry(
  raw: string,
  index: number,
  label = 'default',
): { provider: string; model: string } | { error: string } {
  // 错误文案带归属上下文:全局链用 fallbackChains[i],角色链用
  // roleChains["<role>"][i]——排障时能直接定位配置来源(0.8.0 起)。
  const where =
    label === 'default'
      ? `fallbackChains[${index}]`
      : `roleChains["${label}"][${index}]`;
  if (typeof raw !== 'string' || raw.length === 0) {
    return { error: `${where} must be a non-empty string` };
  }
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1) {
    return {
      error: `${where} = ${JSON.stringify(raw)} is not in "provider/model" form`,
    };
  }
  const provider = raw.slice(0, slash);
  const model = raw.slice(1 + slash);
  if (provider.length === 0 || model.length === 0) {
    return {
      error: `${where} = ${JSON.stringify(raw)} has empty provider or model`,
    };
  }
  return { provider, model };
}

/**
 * 把任一形态(string 或 object)归一为 ChainEntry。
 * `label`(0.8.0 起)标记该条链项的归属角色;缺省/空串回落 `default`。
 * 失败时返回 `{error}`,与 parseChainEntry 风格一致。
 */
export function normalizeChainEntry(
  raw: unknown,
  index: number,
  label = 'default',
): ChainEntry | { error: string } {
  // 错误文案带归属上下文(与 parseChainEntry 同一规则,见其 where 注释)。
  const where =
    label === 'default'
      ? `fallbackChains[${index}]`
      : `roleChains["${label}"][${index}]`;
  if (typeof raw === 'string') {
    const parsed = parseChainEntry(raw, index, label);
    if ('error' in parsed) return parsed;
    return {
      provider: parsed.provider,
      model: parsed.model,
      displayName: `${parsed.provider}/${parsed.model}`,
      description: '',
      label,
      // string 形态(旧配置)不带覆盖字段——缺省即沿用会话原值,零回归。
    };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as {
      provider?: unknown;
      model?: unknown;
      displayName?: unknown;
      description?: unknown;
      reasoningEffort?: unknown;
      maxTokens?: unknown;
    };
    const provider = typeof obj.provider === 'string' ? obj.provider : '';
    const model = typeof obj.model === 'string' ? obj.model : '';
    if (provider.length === 0 || model.length === 0) {
      return {
        error: `${where} object must have non-empty "provider" and "model"`,
      };
    }
    // 候选级参数覆盖(缺省 = 缺键,即沿用会话原值):
    // - reasoningEffort:非空字符串才收;空串/null/缺键视为未配置(UI 清空
    //   输入即发空串,宽容语义保证"清空 = 沿用会话原值"可保存)。
    // - maxTokens:正整数才收;其余(含 0/负数/非整数/非数字字符串)一律
    //   配置错误,不静默丢弃——用户写错值比悄悄不生效更诚实;空串同上
    //   视为未配置。
    let reasoningEffort: string | undefined;
    const effortRaw = obj.reasoningEffort;
    if (effortRaw !== undefined && effortRaw !== null && effortRaw !== '') {
      if (typeof effortRaw !== 'string') {
        return {
          error: `${where}.reasoningEffort must be a non-empty string (adapter-owned effort id)`,
        };
      }
      reasoningEffort = effortRaw;
    }
    let maxTokens: number | undefined;
    const maxTokensRaw = obj.maxTokens;
    if (
      maxTokensRaw !== undefined &&
      maxTokensRaw !== null &&
      maxTokensRaw !== ''
    ) {
      const n = Number(maxTokensRaw);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
        return {
          error: `${where}.maxTokens must be a positive integer (token count)`,
        };
      }
      maxTokens = n;
    }
    return {
      provider,
      model,
      displayName:
        typeof obj.displayName === 'string' && obj.displayName.length > 0
          ? obj.displayName
          : `${provider}/${model}`,
      description: typeof obj.description === 'string' ? obj.description : '',
      label,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
    };
  }
  return {
    error: `${where} must be a string or object`,
  };
}

/** 解析用户配置:返回最终规整后的可执行结构;非法输入 → 抛出 schema 错误。 */
export interface ResolvedConfig {
  enabled: boolean;
  /** 纯回退候选队列(不含主模型——会话页面指定的模型即事实主模型);空链=插件不做事。 */
  chain: ReadonlyArray<{ provider: string; model: string }>;
  /** 链中每项的规整形态(含 displayName / description);state 不直接用,留作未来扩展。 */
  entries: ReadonlyArray<ChainEntry>;
  /** 角色级链(0.8.0 起):key=角色 id(如 "subagent"),value=该角色专属链项;永不包含 `default` 角色。 */
  roleChains: RoleChains;
  /**
   * 模型路由组(0.9.0 起):每组以独立 provider(provider id = 组名,唯一
   * 模型 id 也为组名)暴露,单次请求内按成员顺序透明切换。空数组 = 未
   * 配置组,不注册 provider。
   */
  groups: ReadonlyArray<ModelGroup>;
  /** 单次请求最多切换候选次数;0 = 链长(默认行为) */
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /**
   * 失败候选冷却跳过总开关(默认开):白名单失败耗尽每候选重试预算并
   * 切换后,失败方在 cooldownMs 内不再作为后续 step 的起点或推进目标,
   * 直接从下一个可用候选开始;窗口期满自动恢复优先级(重新验证)。
   * 关闭后行为与旧版完全一致(每 step 都从会话指定模型重新开始)。
   */
  cooldownEnabled: boolean;
  /** 冷却窗口时长(毫秒);`0` = 立即过期(等效禁用)。 */
  cooldownMs: number;
  /**
   * 配额感知自适应冷却总开关(默认开):关闭后所有失败维持 `cooldownMs`
   * 固定档(与旧版行为完全一致)。语义与识别规则见 src/quota.ts。
   */
  quotaCooldownEnabled: boolean;
  /**
   * 配额型失败(用量窗口耗尽)无重置时间时的冷却档(毫秒);`0` = 关闭
   * 延长(配额型同普通失败档)。
   */
  quotaCooldownMs: number;
  /**
   * 自适应冷却时长的硬上限(毫秒):报错重置时间解析结果与配额档都被
   * clamp 到它;非法(≤0/非有限)回落默认 7 天。
   */
  cooldownCapMs: number;
  /**
   * 连续失败熔断递增总开关(默认开):同一候选连续失败时,冷却窗口按
   * `cooldownMs × 2^failures` 指数递增(首次失败仍为 1 倍,零回归);
   * 关闭后冷却窗口恒为固定档(与旧版行为完全一致)。语义见 src/state.ts
   * 的熔断三态与 src/quota.ts 的 breaker 决策档。
   */
  cooldownBreakerEnabled: boolean;
  /**
   * 熔断递增窗口的独立封顶(毫秒):递增结果被 clamp 到它;非法(≤0/
   * 非有限)回落默认 30 分钟。与 `cooldownCapMs`(自适应冷却总上限)分离。
   */
  cooldownBreakerCapMs: number;
  /**
   * 稳定观察期时长(毫秒):冷却窗到期后进入观察期,期间再失败 → 连败
   * 计数 +1、窗口继续翻倍;观察期满且期间无失败 → 视为恢复、计数清零。
   * `0` = 关闭观察期(到期即恢复的旧语义)。
   */
  cooldownStabilizationMs: number;
  retryableCodes: ReadonlySet<string>;
  perTurn: boolean;
  /**
   * 时间窗切换/错峰优先(0.6.0 起,「时间窗=预填冷却表」):窗口内按规则
   * 动作把候选预填进冷却表(到期 = 窗口结束),窗口结束由既有惰性过期自动
   * 恢复优先级。语义与解析见 src/schedule.ts;默认关闭(enabled=false)——
   * 存量用户零行为变化。
   */
  timeWindow: ResolvedTimeWindow;
}

export function resolveConfig(input: unknown): ResolvedConfig {
  // schemastery 已校验过类型/默认值;此处做语义校验并派生 retryableCodes Set。
  // 兼容 loader 在用户尚未填过任何配置时传入 undefined / null 的场景——视为空对象,
  // 与 Config schema 的 .default() 默认值以及 src/index.ts:101 的契约保持一致。
  // 后续对 raw.X 的访问都通过 !== false / Array.isArray / ?? / String(...) 等守卫
  // 兜底,不会因为放宽入口而引入新 deref 风险。
  // 字段均为 volatile(设置面板可编辑),运行时收到的是 Volatile 引用;
  // 先深度解包成普通值再走原有语义校验/归一化。
  const raw = (unwrapVolatile(input) ?? {}) as {
    enabled?: unknown;
    fallbackChains?: unknown;
    roleChains?: unknown;
    groups?: unknown;
    maxRetries?: unknown;
    baseDelayMs?: unknown;
    maxDelayMs?: unknown;
    cooldownEnabled?: unknown;
    cooldownMs?: unknown;
    quotaCooldownEnabled?: unknown;
    quotaCooldownMs?: unknown;
    cooldownCapMs?: unknown;
    cooldownBreakerEnabled?: unknown;
    cooldownBreakerCapMs?: unknown;
    cooldownStabilizationMs?: unknown;
    retryableCodes?: unknown;
    perTurn?: unknown;
    timeWindowEnabled?: unknown;
    timeWindowRules?: unknown;
  };
  const enabled = raw.enabled !== false; // 默认 true
  // fallbackChains 接受形态:旧 string[]('provider/model')与新 Object[] 混用;
  // 内部统一归一为 ChainEntry,业务只读 chain(provider+model)。
  const chainsInput = Array.isArray(raw.fallbackChains)
    ? (raw.fallbackChains as unknown[])
    : [];
  const entries: ChainEntry[] = [];
  for (let i = 0; i < chainsInput.length; i++) {
    const item = chainsInput[i];
    const norm = normalizeChainEntry(item, i);
    if ('error' in norm) {
      throw new Error(`Invalid dsh-llm-fallback config: ${norm.error}`);
    }
    entries.push(norm);
  }
  // 角色级链(0.8.0 起):roleChains 是 { 角色id: 链项数组 } 字典。
  // 每个角色的链项独立归一;`default` 键被明确忽略(全局链永远是默认
  // 角色,见配置文档——default 恒为全局兜底,不参与角色层)。
  // 同一条链项可同时出现在多个角色链(冷却共享,按 provider/model 键)。
  const roleRaw = raw.roleChains;
  const roleChains = new Map<string, ReadonlyArray<ChainEntry>>();
  const roleErr = (msg: string): Error =>
    new Error(`Invalid dsh-llm-fallback config: ${msg}`);
  if (roleRaw !== undefined && roleRaw !== null) {
    if (typeof roleRaw !== 'object' || Array.isArray(roleRaw)) {
      throw roleErr(
        'roleChains must be a dictionary of role id to candidate chain',
      );
    }
    for (const [roleKey, chainVal] of Object.entries(
      roleRaw as Record<string, unknown>,
    )) {
      const role = normalizeRole(roleKey, roleKey);
      if (role === 'default') continue; // default 恒为全局兜底,显式忽略
      const arr = Array.isArray(chainVal) ? chainVal : null;
      if (!arr) {
        throw roleErr(
          `roleChains["${roleKey}"] must be an array of chain entries`,
        );
      }
      const items: ChainEntry[] = [];
      for (let i = 0; i < arr.length; i++) {
        const norm = normalizeChainEntry(arr[i], i, role);
        if ('error' in norm) {
          throw roleErr(norm.error);
        }
        items.push(norm);
      }
      roleChains.set(role, items);
    }
  }
  const chain: Array<{ provider: string; model: string }> = entries.map(
    (e) => ({ provider: e.provider, model: e.model }),
  );
  // 路由组(0.9.0 起):逐组归一 + 组名唯一性校验(重复名会让两个组共用
  // 同一 provider id / 模型 id,目录与路由都会歧义,故直接配置错误)。
  const groupsRaw = Array.isArray(raw.groups) ? (raw.groups as unknown[]) : [];
  const groups: ModelGroup[] = [];
  const groupNames = new Set<string>();
  for (let i = 0; i < groupsRaw.length; i++) {
    const norm = normalizeGroup(groupsRaw[i], i);
    if ('error' in norm) {
      throw new Error(`Invalid dsh-llm-fallback config: ${norm.error}`);
    }
    if (groupNames.has(norm.name)) {
      throw new Error(
        `Invalid dsh-llm-fallback config: groups[${i}].name = ${JSON.stringify(norm.name)} is duplicated (group names must be unique)`,
      );
    }
    groupNames.add(norm.name);
    groups.push(norm);
  }
  // 禁自嵌套:成员 provider 不能是任何已配置组的组名(组适配器自身就是
  // 这些 provider,嵌套会让组请求经本适配器无限递归)。
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i] as ModelGroup;
    for (let j = 0; j < group.members.length; j++) {
      const member = group.members[j] as GroupMember;
      if (groupNames.has(member.provider)) {
        throw new Error(
          `Invalid dsh-llm-fallback config: groups[${i}].members[${j}].provider = ${JSON.stringify(member.provider)} is a route group name (groups cannot nest themselves)`,
        );
      }
    }
  }
  const chainLen = chain.length;
  const maxRetriesRaw = Number(raw.maxRetries ?? 0);
  const maxRetries = maxRetriesRaw > 0 ? Math.floor(maxRetriesRaw) : chainLen;
  // 0 = 禁用退避(失败后立即切换),与文件头文档一致;非法/负值回落默认。
  const baseDelayMsRaw = Number(raw.baseDelayMs ?? 500);
  const baseDelayMs =
    Number.isFinite(baseDelayMsRaw) && baseDelayMsRaw >= 0
      ? Math.floor(baseDelayMsRaw)
      : 500;
  const maxDelayMsRaw = Number(raw.maxDelayMs ?? 30000);
  const maxDelayMs =
    Number.isFinite(maxDelayMsRaw) && maxDelayMsRaw >= 0
      ? Math.floor(maxDelayMsRaw)
      : 30000;
  // 冷却跳过:默认启用;时长非法(负数/非有限)回落默认,0 = 立即过期
  // (等效禁用,合法值——用户显式选择"每次都重新验证")。
  const cooldownEnabled = raw.cooldownEnabled !== false; // 默认 true
  const cooldownMsRaw = Number(raw.cooldownMs ?? DEFAULT_COOLDOWN_MS);
  const cooldownMs =
    Number.isFinite(cooldownMsRaw) && cooldownMsRaw >= 0
      ? Math.floor(cooldownMsRaw)
      : DEFAULT_COOLDOWN_MS;
  // 配额感知自适应冷却:总开关默认开;配额档 0 = 关闭延长(合法值);时长
  // 非法(负数/非有限)回落默认;硬上限非法(≤0/非有限)回落默认 7 天
  // (cap 不接受 0 语义——防解析异常冻死候选的护栏必须有界)。
  const quotaCooldownEnabled = raw.quotaCooldownEnabled !== false; // 默认 true
  const quotaCooldownMsRaw = Number(
    raw.quotaCooldownMs ?? DEFAULT_QUOTA_COOLDOWN_MS,
  );
  const quotaCooldownMs =
    Number.isFinite(quotaCooldownMsRaw) && quotaCooldownMsRaw >= 0
      ? Math.floor(quotaCooldownMsRaw)
      : DEFAULT_QUOTA_COOLDOWN_MS;
  const cooldownCapMsRaw = Number(raw.cooldownCapMs ?? DEFAULT_COOLDOWN_CAP_MS);
  const cooldownCapMs =
    Number.isFinite(cooldownCapMsRaw) && cooldownCapMsRaw > 0
      ? Math.floor(cooldownCapMsRaw)
      : DEFAULT_COOLDOWN_CAP_MS;
  // 连续失败熔断递增:总开关默认开;封顶非法(≤0/非有限)回落默认 30 分钟
  // (递增档的护栏必须有界,与 cooldownCapMs 分离);观察期 0 合法(显式关闭
  // 迟滞 = 到期即恢复的旧语义),负数/非有限回落默认 10 分钟。
  const cooldownBreakerEnabled = raw.cooldownBreakerEnabled !== false; // 默认 true
  const cooldownBreakerCapMsRaw = Number(
    raw.cooldownBreakerCapMs ?? DEFAULT_COOLDOWN_BREAKER_CAP_MS,
  );
  const cooldownBreakerCapMs =
    Number.isFinite(cooldownBreakerCapMsRaw) && cooldownBreakerCapMsRaw > 0
      ? Math.floor(cooldownBreakerCapMsRaw)
      : DEFAULT_COOLDOWN_BREAKER_CAP_MS;
  const cooldownStabilizationMsRaw = Number(
    raw.cooldownStabilizationMs ?? DEFAULT_COOLDOWN_STABILIZATION_MS,
  );
  const cooldownStabilizationMs =
    Number.isFinite(cooldownStabilizationMsRaw) &&
    cooldownStabilizationMsRaw >= 0
      ? Math.floor(cooldownStabilizationMsRaw)
      : DEFAULT_COOLDOWN_STABILIZATION_MS;
  const codesRaw = Array.isArray(raw.retryableCodes)
    ? (raw.retryableCodes as unknown[]).map((c) => String(c))
    : [...DEFAULT_RETRYABLE_CODES];
  const retryableCodes = new Set(codesRaw);
  // 存量配置兼容:旧默认码(NETWORK / SERVER_ERROR)按并集补入宿主实际码
  // (TRANSPORT / SERVER),让升级前保存过自定义白名单的用户无需手动改配置。
  for (const code of codesRaw) {
    const alias = RETRYABLE_CODE_ALIASES[code];
    if (alias !== undefined) retryableCodes.add(alias);
  }
  const perTurn = raw.perTurn !== false; // 默认 true
  // 时间窗切换/错峰优先:enabled 默认关(timeWindowEnabled === true 才开);
  // 规则非法时 resolveTimeWindow 抛错 → resolveConfig 整体失败 → listener
  // 保留 last-good 配置(与链项错误同风格)。
  const timeWindow = resolveTimeWindow(
    raw.timeWindowEnabled,
    raw.timeWindowRules,
  );

  return {
    enabled,
    chain,
    entries,
    roleChains,
    groups,
    maxRetries: Math.max(maxRetries, 1), // 至少 1(否则什么都做不了)
    baseDelayMs,
    maxDelayMs,
    cooldownEnabled,
    cooldownMs,
    quotaCooldownEnabled,
    quotaCooldownMs,
    cooldownCapMs,
    cooldownBreakerEnabled,
    cooldownBreakerCapMs,
    cooldownStabilizationMs,
    retryableCodes,
    perTurn,
    timeWindow,
  };
}

/** 单条链项的 schemastery schema(供 Config 与未来 re-use)。 */
const ChainEntrySchema = Schema.object({
  provider: setDescription(
    Schema.string().required(),
    desc(
      'Provider route key (e.g. "deepseek", "openai", "anthropic")',
      'Provider 路由键(如 "deepseek"、"openai"、"anthropic")',
    ),
  ),
  model: setDescription(
    Schema.string().required(),
    desc(
      'Model id within the provider (e.g. "deepseek-chat", "gpt-4o")',
      'provider 内的模型 id(如 "deepseek-chat"、"gpt-4o")',
    ),
  ),
  displayName: setDescription(
    Schema.string(),
    desc(
      'Display label shown in the settings UI; defaults to "provider/model" if omitted',
      '设置界面里显示的名称;缺省回填 "provider/model"',
    ),
  ),
  description: setDescription(
    Schema.string(),
    desc(
      'Optional note shown as a subtitle or tooltip in the settings UI',
      '可选备注,设置界面里作为副标题或提示展示',
    ),
  ),
  reasoningEffort: setDescription(
    Schema.string(),
    desc(
      'Optional per-candidate reasoning-effort override (adapter-owned effort id, e.g. "medium") written via agent.model.select when the chain switches to this candidate; empty/omitted keeps the session effort. An unsupported id fails the request (UNSUPPORTED_REASONING_EFFORT) and the chain moves on',
      '可选的候选级推理力度覆盖(adapter 自有力度 id,如 "medium"),链切到该候选时随 agent.model.select 写入;缺省沿用会话当前力度。候选不支持该 id 时请求报错(UNSUPPORTED_REASONING_EFFORT)并继续切下一候选',
    ),
  ),
  maxTokens: setDescription(
    Schema.number(),
    desc(
      'Optional per-candidate output-cap override (positive integer tokens) applied to requests routed to this candidate; empty/omitted passes the session value through unchanged',
      '可选的候选级单请求输出上限覆盖(正整数 token 数),路由到该候选的请求生效;缺省透传会话原值',
    ),
  ),
});

/** 单条时间窗的 schemastery schema(`HH:mm` 半开区间;跨夜/全天语义见 schedule.ts)。 */
const TimeWindowWindowSchema = Schema.object({
  start: setDescription(
    Schema.string().default('08:30'),
    desc(
      'Window start "HH:mm" in host local time',
      '窗口起点 "HH:mm"(宿主机本地时区)',
    ),
  ),
  end: setDescription(
    Schema.string().default('00:30'),
    desc(
      'Window end "HH:mm" — half-open [start,end); start > end wraps midnight; start == end means all day',
      '窗口终点 "HH:mm"——半开区间 [start,end);起点>终点 = 跨夜;相等 = 全天',
    ),
  ),
});

/** 单条时间窗规则的 schemastery schema(全局窗口 + provider 匹配规则,D4 形态)。 */
const TimeWindowRuleSchema = Schema.object({
  match: setDescription(
    Schema.string().default('deepseek-*'),
    desc(
      'Provider match pattern: exact id ("deepseek-account"), prefix wildcard ("deepseek-*") or "*" (all)',
      'provider 匹配模式:精确 id("deepseek-account")、前缀通配("deepseek-*")或 "*"(全部)',
    ),
  ),
  action: setDescription(
    Schema.string().default('block'),
    desc(
      '"block" = cool matched candidates during the window (peak avoidance); "prefer" = cool NON-matched candidates (off-peak: prefer DeepSeek automatically)',
      '"block" = 窗口内冷却命中的候选(高峰避让);"prefer" = 窗口内冷却不命中的候选(错峰时段自动优先 DeepSeek)',
    ),
  ),
  windows: setDescription(
    Schema.array(TimeWindowWindowSchema).default([]),
    desc(
      'Time windows; any active window prefills the cooldown table (expiry = window end, lazy expiry restores priority)',
      '时段窗口列表;任一生效窗口即预填冷却表(到期 = 窗口结束,惰性过期自动恢复优先级)',
    ),
  ),
});

/** 组成员的 schemastery schema(0.9.0 起;由本插件 client 卡片的 GroupsSection 写入)。 */
const GroupMemberSchema = Schema.object({
  provider: setDescription(
    Schema.string().required(),
    desc(
      'Member provider route key (any provider registered in dsh except route group names)',
      '成员 provider 路由键(dsh 中已注册的任意 provider,禁止使用路由组名)',
    ),
  ),
  model: setDescription(
    Schema.string().required(),
    desc(
      'Member model id within the provider',
      '成员在该 provider 内的模型 id',
    ),
  ),
  reasoningEffort: setDescription(
    Schema.string(),
    desc(
      'Optional member reasoning-effort override used when the group dispatches to this member; empty/omitted passes the session effort through. An unsupported id fails this member and the group moves on to the next one',
      '可选的成员级推理力度覆盖:组向该成员派发请求时生效;缺省透传会话原力度。成员不支持该 id 时该成员请求失败,组照常切下一成员',
    ),
  ),
});

/** 单个路由组的 schemastery schema(0.9.0 起)。 */
const GroupSchema = Schema.object({
  name: setDescription(
    Schema.string().required(),
    desc(
      'Group name — used as its own provider id and model id in the session model picker; custom text (e.g. Chinese), up to 64 chars, no leading/trailing whitespace, no "/" or control characters, unique across groups and not colliding with another registered provider',
      '组名——同时作为该组的 provider id 与模型 id 出现在会话模型选择器;可自定义(支持中文等),最长 64 字符,无首尾空白、不含 "/" 与控制字符,组间唯一且不能与其它已注册 provider 同名',
    ),
  ),
  displayName: setDescription(
    Schema.string(),
    desc(
      'Display label shown in the session model picker; defaults to the group name',
      '会话模型选择器里显示的名称;缺省回填组名',
    ),
  ),
  description: setDescription(
    Schema.string(),
    desc(
      'Optional note shown in the model picker',
      '可选备注,模型选择器里展示',
    ),
  ),
  members: setDescription(
    Schema.array(GroupMemberSchema).default([]),
    desc(
      'Ordered members tried in sequence within one request; the first content output freezes the member (later failures surface to the session), and if every member fails the last failure is thrown',
      '组内按顺序尝试的成员列表:首个内容块产出前失败自动切下一成员,产出后失败原样上抛;全部成员失败时抛出最后的失败',
    ),
  ),
});

/**
 * schemastery schema;导出名沿用 dsh 0.2.0 的 `Config` 契约(loader 把其投影为设置表单)。
 *
 * 每个字段都经 `volatileField()` 包裹 → 宿主 `dsh-settings.describe()` 才认它
 * 是"可在设置面板里编辑的即时配置"(无 volatile 字段的条目会被整个丢弃)。
 * 运行时因此收到 `Volatile` 引用,`resolveConfig` 负责解包。
 * 字段描述经 `setDescription(..., desc(en, zh))` 携带 i18n 映射(见文件头
 * "国际化"注释),前端按 dsh 语言配置解析。
 */
export const Config = Schema.object({
  enabled: volatileField(
    setDescription(
      Schema.boolean().default(true),
      desc(
        'Enable / disable the fallback interceptor',
        '是否启用模型回退(关闭后不再拦截模型失败)',
      ),
    ),
  ),
  // 设置面板里由本插件自带的 client 卡片渲染为"模型勾选 + 排序"队列
  // (候选池来自 ctx.remote.session.modelCatalog)。
  // 旧 0.2.x 的 `string[]` 形态(每项为 "provider/model")在 resolveConfig 端被兼容解析,
  // 持久化形态(写到 cordis.yml / settings)是 Object[]。
  fallbackChains: volatileField(
    setDescription(
      Schema.array(ChainEntrySchema)
        .default([])
        .role('modelList', { source: 'dsh-llm-runtime' }),
      desc(
        'Ordered fallback candidates — the model selected in the session UI is the primary and is not configured here; tried in order when the session model fails',
        '回退候选队列(不含主模型——会话页面指定的模型即事实主模型),失败后按顺序切换',
      ),
    ),
  ),
  roleChains: volatileField(
    setDescription(
      Schema.dict(Schema.array(ChainEntrySchema)).default({}),
      desc(
        'Role-scoped fallback chains (0.8.0): map role id (e.g. "subagent") to its own ordered candidate list. Requests from that role use its chain first; roles without a chain fall back to the global fallbackChains. A candidate may appear in several role chains — cooldown state is shared by provider/model regardless of role. The "default" key is ignored (the global chain is always the default role)',
        '角色级回退链(0.8.0):按角色 id(如 "subagent")映射到该角色专属的有序候选列表。该角色的请求优先使用其角色链;未配置的角色回落全局 fallbackChains。同一候选可出现在多个角色链——冷却状态按 provider/model 共享,与角色无关。"default" 键被忽略(全局链恒为默认角色)',
      ),
    ),
  ),
  groups: volatileField(
    setDescription(
      Schema.array(GroupSchema).default([]),
      desc(
        'Model route groups (0.9.0): each group is exposed as its own provider (provider id = group name) with a single model of the same name. Selecting it in a session dispatches through the group: members are tried in order within one request — before the first content chunk a retryable failure transparently switches to the next member (with cooldown skip/breaker shared with the legacy chains), after output begins failures surface unchanged, and when every member fails the last failure is thrown. Legacy fallbackChains/roleChains are untouched',
        '模型路由组(0.9.0):每组以独立 provider 暴露(provider id = 组名),该 provider 下只有一个同名模型。会话选中后即经组派发:成员在单次请求内按顺序尝试——首个内容块产出前的白名单失败自动透明切到下一成员(与 legacy 链共享冷却/熔断记录),产出内容后的失败原样上抛,全部成员失败时抛最后的失败。legacy fallbackChains/roleChains 完全不受影响',
      ),
    ),
  ),
  maxRetries: volatileField(
    setDescription(
      Schema.number().default(0).role('modelChainMeta', { kind: 'retries' }),
      desc(
        'Max candidate switches per request (0 = queue length; i.e. try every candidate before erroring). Bounds chain switches only — same-candidate retries are governed by the provider retryPolicy (official dsh-llm-retry budget)',
        '单次请求最多切换候选次数(0 = 队列长度,即切完所有候选才报错);只限切换次数,同候选重试预算固定跟随 provider retryPolicy(官方 dsh-llm-retry 预算)',
      ),
    ),
  ),
  baseDelayMs: volatileField(
    setDescription(
      Schema.number().default(500),
      desc(
        'Initial exponential-backoff delay between attempts (ms)',
        '两次尝试之间指数退避的初值(毫秒)',
      ),
    ),
  ),
  maxDelayMs: volatileField(
    setDescription(
      Schema.number().default(30000),
      desc(
        'Upper bound on exponential-backoff delay between attempts (ms)',
        '两次尝试之间指数退避的上限(毫秒)',
      ),
    ),
  ),
  cooldownEnabled: volatileField(
    setDescription(
      Schema.boolean().default(true),
      desc(
        'Cooldown skip for recently failed models: after a candidate exhausts its retry budget and the chain switches away, subsequent requests skip it for a short window and start from the next healthy candidate instead; when the window expires the model automatically returns to its priority position and is re-verified (balances priority vs efficiency)',
        '失败候选冷却跳过:候选重试预算耗尽切换后,短时间内后续请求不再从它开始,直接改用链上下一个可用候选;窗口期满该模型自动恢复优先级并重新验证是否恢复(平衡优先级与效率,避免每次都从头试错拉长对话)',
      ),
    ),
  ),
  cooldownMs: volatileField(
    setDescription(
      Schema.number().default(DEFAULT_COOLDOWN_MS),
      desc(
        'Cooldown window in ms for a failed model before it is re-verified and restored to its priority position (0 = expire immediately, i.e. disabled)',
        '失败模型的冷却窗口时长(毫秒),窗口过后自动重新验证并恢复其优先级(0 = 立即过期,等效禁用)',
      ),
    ),
  ),
  quotaCooldownEnabled: volatileField(
    setDescription(
      Schema.boolean().default(true),
      desc(
        'Quota-aware adaptive cooldown: subscription-plan providers (GLM Coding Plan / MiniMax Token Plan) enforce 5-hour / weekly / monthly usage windows; when a failure is recognized as quota exhaustion (provider error codes like GLM 1308/1310, MiniMax 2056, or wording like "usage limit exceeded / 用量上限"), the cooldown is extended to the reset time reported in the error message when present, otherwise to the quota tier below. Ordinary failures (transient rate limits, server errors) keep the fixed cooldownMs tier — zero behavior change',
        '配额感知自适应冷却:订阅制提供商(GLM Coding Plan / MiniMax Token Plan 等)有 5 小时/每周/每月用量窗口;失败被识别为配额耗尽时(GLM 1308/1310、MiniMax 2056 等业务码,或 usage limit / 用量上限等措辞),冷却延长到报错里携带的重置时间(有就直接用),没有重置时间则用下方配额档;普通失败(瞬时限流/服务器错误)维持 cooldownMs 固定档,行为与旧版一致',
      ),
    ),
  ),
  quotaCooldownMs: volatileField(
    setDescription(
      Schema.number().default(DEFAULT_QUOTA_COOLDOWN_MS),
      desc(
        'Cooldown tier in ms for quota-type failures when the error carries no reset time (default 5h, aligned with the GLM/MiniMax usage-window period; 0 = disable quota extension, so quota failures fall through to retry-after / circuit-breaker / fixed cooldown); a reported reset time always wins within the quota tier and is capped by cooldownCapMs',
        '配额型失败在报错无重置时间时的冷却档(毫秒,默认 5 小时,对齐 GLM/MiniMax 用量窗口周期;0 = 关闭配额延长,之后仍可走 retry-after / 熔断 / 固定冷却);报错带重置时间时优先采用配额档重置时间,并受 cooldownCapMs 封顶',
      ),
    ),
  ),
  cooldownCapMs: volatileField(
    setDescription(
      Schema.number().default(DEFAULT_COOLDOWN_CAP_MS),
      desc(
        'Hard upper bound in ms for quota-derived and retry-after cooldown durations (default 7 days; reset times or upstream waits parsed far into the future are clamped to this; circuit-breaker escalation uses its independent cap; invalid values fall back to the default)',
        '配额派生与 retry-after 冷却时长的硬上限(毫秒,默认 7 天):报错重置时间或上游等待时间解析到极远未来时截断到这里;熔断递增使用独立封顶;非法值回落默认',
      ),
    ),
  ),
  cooldownBreakerEnabled: volatileField(
    setDescription(
      Schema.boolean().default(true),
      desc(
        'Circuit-breaker escalation: when the same candidate keeps failing, its cooldown window grows exponentially (cooldownMs × 2^failures — the first failure still uses the plain cooldownMs, so nothing changes for one-off failures). The window expires into a stabilization observation period: a further failure there doubles the window again, while a quiet observation period means the candidate is deemed recovered and the counter resets',
        '连续失败熔断递增:同一候选反复失败时冷却窗口按指数增长(cooldownMs × 2^失败次数——首次失败仍是普通 cooldownMs,单次偶发失败零变化);窗口到期后进入稳定观察期,期间再失败则窗口继续翻倍,观察期安静度过即视为恢复并清零计数',
      ),
    ),
  ),
  cooldownBreakerCapMs: volatileField(
    setDescription(
      Schema.number().default(DEFAULT_COOLDOWN_BREAKER_CAP_MS),
      desc(
        'Independent upper bound in ms for the circuit-breaker escalated cooldown window (default 30 min; separate from cooldownCapMs, which governs quota-derived and retry-after durations; the bound never drops below the plain cooldownMs tier — escalation only ever lengthens a window; invalid values fall back to the default)',
        '熔断递增窗口的独立封顶(毫秒,默认 30 分钟;与配额派生及 retry-after 时长所用的 cooldownCapMs 分离;封顶不会低于普通 cooldownMs 档——递增只让冷却变长;非法值回落默认)',
      ),
    ),
  ),
  cooldownStabilizationMs: volatileField(
    setDescription(
      Schema.number().default(DEFAULT_COOLDOWN_STABILIZATION_MS),
      desc(
        'Stabilization observation period in ms after a cooldown window expires (default 10 min): the candidate remains a half-open probe but is lower priority than other available candidates; another failure during the period doubles the window again, while a quiet period means recovery and resets the failure counter. 0 = no post-cooldown observation period; direct retries of the session model during its cooldown may still escalate',
        '冷却窗口到期后的稳定观察期时长(毫秒,默认 10 分钟):候选仍可作为半开试探,但优先级低于其他可用候选;期间再失败则窗口继续翻倍,观察期安静度过即视为恢复并清零失败计数。0 = 冷却到期后不再观察;但冷却窗内会话指定模型直接重试仍可能递增',
      ),
    ),
  ),
  retryableCodes: volatileField(
    setDescription(
      Schema.array(Schema.string()).default([...DEFAULT_RETRYABLE_CODES]),
      desc(
        'Failure codes treated as retryable (whitelist); non-matching codes fall through unchanged',
        '视为可重试的失败码白名单;未命中的失败码原样上抛',
      ),
    ),
  ),
  perTurn: volatileField(
    setDescription(
      Schema.boolean().default(true),
      desc(
        'Within one llm/stream call, allow falling back to the next candidate; if false, fall back is one-shot per request',
        '同一次 llm/stream 调用内允许多次切换;false = 每次请求至多切换一次',
      ),
    ),
  ),
  timeWindowEnabled: volatileField(
    setDescription(
      Schema.boolean().default(false),
      desc(
        'Time-window switching / off-peak priority: during configured windows, matched candidates are prefilled into the failure-cooldown table (expiry = window end) so requests transparently switch away; when the window ends the existing lazy expiry restores priority automatically. Off by default — zero behavior change until enabled',
        '时间窗切换/错峰优先:配置的窗口内,按规则把候选预填进失败冷却表(到期 = 窗口结束),请求透明切走;窗口结束由既有惰性过期自动恢复优先级。默认关闭——开启前零行为变化',
      ),
    ),
  ),
  timeWindowRules: volatileField(
    setDescription(
      Schema.array(TimeWindowRuleSchema).default(
        // schemastery default 需要可变形态:从只读预置常量深拷贝出可变数组
        DEFAULT_TIME_WINDOW_RULES.map((rule) => ({
          match: rule.match,
          action: rule.action,
          windows: rule.windows.map((w) => ({ start: w.start, end: w.end })),
        })),
      ),
      desc(
        'Time-window rules (global window + provider match pattern): "block" cools matched providers during the window (peak avoidance, e.g. deepseek-* 08:30-00:30); "prefer" cools NON-matched providers (off-peak reverse priority, e.g. deepseek-* 00:30-08:30 half-price window). Windows are "HH:mm" half-open in host local time; start > end wraps midnight; start == end = all day',
        '时间窗规则(全局窗口 + provider 匹配模式):"block" 在窗口内冷却命中的 provider(高峰避让,如 deepseek-* 08:30-00:30);"prefer" 冷却不命中的 provider(错峰反向优先,如 deepseek-* 00:30-08:30 官方半价时段)。窗口为宿主机本地时区 "HH:mm" 半开区间;起点>终点 = 跨夜;相等 = 全天',
      ),
    ),
  ),
});

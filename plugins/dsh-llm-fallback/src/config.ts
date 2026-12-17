/**
 * dsh-llm-fallback 配置 schema(0.7.0 起:路由组是唯一机制)。
 *
 * - `enabled`:总开关(关闭后不注册任何路由组 provider,插件不介入任何请求)
 * - `groups`(0.7.0 起):模型路由组——`{ name, displayName?, description?,
 *   members: [{provider, model, reasoningEffort?, maxTokens?}] }` 数组。
 *   **每个组就是一个独立 provider**,provider id 即组名 `name`,该 provider
 *   下只暴露一个同名模型 `name`。会话里选中该组模型即走组适配器,按成员
 *   顺序在**单次请求内**透明切换(首个内容块产出前遇白名单失败自动切下一
 *   成员,产出后不再切换;全失败上抛最后的失败)。成员级覆盖:
 *   - `reasoningEffort`:组向该成员派发请求时覆盖会话原力度;
 *   - `maxTokens`(0.7.0 起):该成员请求的单次输出上限覆盖(正整数);
 *   组内成员复用既有的冷却/熔断/配额记录(cooldowns/breakers 按
 *   provider/model 键);成员 provider 禁止写任何已配置组的组名(禁自嵌套)。
 *   组名自定义:非空、不超过 64 字符、无首尾空白、不含 `/` 与控制字符,
 *   组间唯一(同时作为 provider id 与模型 id,需与宿主已注册 provider 不冲突)。
 * - `cooldownEnabled` / `cooldownMs`:失败成员冷却跳过(默认开,300000ms =
 *   5 分钟)——白名单失败切走后,失败方(provider+model)进入冷却窗:窗口内
 *   组内顺序跳过它,窗口期满自动恢复优先级并重新验证是否恢复;剩余成员
 *   全部在冷却中时退回原顺序(冷却绝不吞掉全部候选);非白名单失败不记冷却。
 *   同一会话的粘性路由(0.7.0 起)另见 src/groups.ts:上次成功成员在不冷却
 *   时优先重试。
 * - `quotaCooldownEnabled` / `quotaCooldownMs` / `cooldownCapMs`:配额感知的
 *   自适应冷却(默认开,配额档 18000000ms = 5 小时,硬上限 604800000ms =
 *   7 天)——订阅制提供商(GLM Coding Plan / MiniMax Token Plan 等)的用量
 *   窗口耗尽失败(GLM 1308/1310、MiniMax 2056,详见 src/quota.ts 样本依据)
 *   冷却至报错携带的重置时间(带重置时间直接采用),无重置时间时用配额档
 *   `quotaCooldownMs`;普通失败(瞬时限流/服务器错误)维持 `cooldownMs`
 *   固定档;配额类时长被 `cooldownCapMs` 封顶
 * - `cooldownBreakerEnabled` / `cooldownBreakerCapMs` / `cooldownStabilizationMs`:
 *   连续失败熔断递增(默认开,封顶 1800000ms = 30 分钟,观察期 600000ms =
 *   10 分钟)——同一成员**已连续失败 N 次**后,冷却窗取 `cooldownMs × 2^N`
 *   (首次失败仍是固定档,单次偶发失败零变化),封顶于 `cooldownBreakerCapMs`;
 *   冷却窗到期进入稳定观察期,期间该成员继续接流量作半开试探,再失败则窗口
 *   继续翻倍,安静度过即视为恢复并清零计数(观察期 0 = 到期即恢复的旧语义)
 * - 冷却档决策优先级(详见 src/quota.ts):配额族 → retry-after 对齐 →
 *   熔断递增 → 固定档
 * - `retryableCodes`:视为可重试的失败码(白名单;默认对齐 dsh 宿主官方重试码
 *   `dsh-llm` 的 DEFAULT_RETRYABLE_CODES,并保留配额/上下文类超集)
 *
 * 兼容性(0.7.0 破坏性):0.6.x 及之前的旧回退链字段(fallbackChains /
 * roleChains / perTurn / maxRetries / baseDelayMs / maxDelayMs /
 * timeWindowEnabled / timeWindowRules)已随旧回退链一并移除,存量配置里的
 * 残留值被宽松解析自然忽略,无需迁移;路由组配置(groups)不受影响。
 *
 * 渲染设置表单:loader 用 schemastery 把本 schema 投影成 GUI(插件导出
 * `Config` 契约);组配置由本插件自带的 client 卡片(GroupsSection)渲染,
 * 成员池来自宿主模型目录(CatalogPicker)。
 *
 * 国际化(0.3.3):所有字段的 `meta.description` 均为 schemastery i18n 映射
 * `{ '': 英文默认, zh: 中文, en: 英文 }`——与 schemastery 内置 `Schema.i18n()`
 * /`mergeDesc` 的形态一致(`''` 键 = 不认识 i18n 映射的旧渲染端回退文案)。
 * 宿主 `@deepseek-ai/dsh-settings` 的 `describe()` 以 `form.toJSON()` 原样下发
 * 该映射,前端按当前激活语言解析显示;语言键不与服务端绑定,换语言
 * 无需重载插件。
 */

import Schema from '@deepseek-ai/schemastery';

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
 * `cooldownMs` 的默认值:失败成员的冷却窗口,5 分钟。
 * 窗口内组内顺序跳过该成员,窗口期满自动恢复其优先级并重新验证是否恢复——
 * 额度按时间周期重置的套餐(如每 5 小时重置)通常在分钟级内不会恢复,
 * 5 分钟兼顾效率与优先级。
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
 * `cooldownCapMs` 的默认值:配额派生与 retry-after 自适应冷却时长的硬上限,
 * 7 天——防解析异常或上游异常长等待把成员冻死(报错重置时间 / retry-after
 * 被解析到极远未来时截断到这里,冷却到期后重新验证语义自然衔接:未恢复则
 * 再次冷却)。熔断递增另由 cooldownBreakerCapMs 封顶。
 */
export const DEFAULT_COOLDOWN_CAP_MS = 604_800_000;

/**
 * `cooldownBreakerCapMs` 的默认值:连续失败熔断递增窗口的独立封顶,30 分钟。
 * 与 `cooldownCapMs`(自适应冷却总上限,7 天)分离:熔断是**本地**故障放大
 * (同一成员连续失败 → 窗口指数递增),不需要配额级的周/月上限;两套封顶
 * 各司其职,互不牵连。
 */
export const DEFAULT_COOLDOWN_BREAKER_CAP_MS = 1_800_000;

/**
 * `cooldownStabilizationMs` 的默认值:稳定观察期时长,10 分钟。
 * 冷却窗到期后进入观察期(该成员继续接流量、半开试探):期间再失败 → 连败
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
 *   不含它),切到可能支持该 effort 的下一成员是唯一有意义的恢复路径。
 * - `UNKNOWN_MODEL`——pi-ai 适配器对配置中不存在的模型在请求构建期抛出
 *   (`pi-ai provider "X" has no configured model "Y"`):用户在 dsh 侧删除
 *   模型或改其 id 后,组内残留的失效成员必然命中此码。与
 *   UNSUPPORTED_REASONING_EFFORT 同理是确定性失败——同成员重试必然复现,
 *   切到下一成员是唯一有意义的恢复路径;不加它则该失败透传上游,整组在
 *   失效成员上中断。注意边界:网关侧(非本地配置)的模型不存在按 HTTP
 *   状态/消息分类为 INVALID_REQUEST(400)或 PI_AI_ERROR(404),不在此
 *   白名单——INVALID_REQUEST 太宽泛(真 400 参数错误会被无意义切换),
 *   该场景由客户端失效标记 + 显式保存剔除兜底。
 * - `NO_ADAPTER`——宿主对未注册 provider 的请求构建期抛出(`no adapter
 *   registered for provider "X"`,dsh-llm src/index.ts):组内成员指向已
 *   删除/改名的 provider,或指向运行期被删除的组名(配置期的自嵌套校验
 *   只挡装载,拦不住运行期变更)。与 UNKNOWN_MODEL 完全同构的确定性成员
 *   失效——同 provider 重试必然复现,切到下一成员是唯一有意义的恢复
 *   路径;不加它则该失败透传上游,整组在失效成员上中断。失效成员照常进
 *   冷却并留痕(切换日志 / recent / 冷却面板),客户端失效标记 + 显式
 *   保存剔除兜底不变。
 * - `HTTP_408`——网关请求超时(deepseek 路由收到 HTTP 408 且响应体无已知
 *   type 时的兜底码,failure 同时带 `status: 408`)。与 429 同属临时性
 *   失败:HTTP 408 的语义即"请求超时,可原样重发",同成员重试与切换都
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
 * (网关请求超时)。0.7.0 补入 `NO_ADAPTER`(失效 provider 兜底,
 * 与 UNKNOWN_MODEL 同理)。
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
  'NO_ADAPTER',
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

/** 路由组成员的规整形态:组内按顺序尝试的最小模型描述。 */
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
  /**
   * 成员级单请求输出上限覆盖(正整数 token 数):组适配器向该成员派发嵌套
   * 请求时覆盖 maxTokens(GenerateOptions 的 controls 字段,嵌套调用允许
   * 调整)。缺省 = 透传会话原值(零回归)。
   */
  maxTokens?: number;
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
 * 单个路由组的规整形态:name 唯一、members 非空且有序。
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
 * 校验并归一单个路由组:返回规整形态或 `{error}`。规则:
 * - `name` 非空字符串且通过 isValidGroupName(错误信息带 groups[i] 定位);
 * - `displayName` 缺省回填 name;`description` 缺省空串;
 * - `members` 必须为非空数组;每项 provider/model 非空字符串;
 *   reasoningEffort 可选非空字符串;maxTokens 可选正整数
 *   (空串/null/缺键 = 未配置;其余非法值一律配置错误,不静默丢弃)。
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
      maxTokens?: unknown;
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
    let maxTokens: number | undefined;
    const maxTokensRaw = m.maxTokens;
    if (
      maxTokensRaw !== undefined &&
      maxTokensRaw !== null &&
      maxTokensRaw !== ''
    ) {
      const n = Number(maxTokensRaw);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
        return {
          error: `${memberWhere}.maxTokens must be a positive integer (token count)`,
        };
      }
      maxTokens = n;
    }
    members.push({
      provider,
      model,
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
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

/** 解析用户配置:返回最终规整后的可执行结构;非法输入 → 抛出 schema 错误。 */
export interface ResolvedConfig {
  enabled: boolean;
  /**
   * 模型路由组:每组以独立 provider(provider id = 组名,唯一
   * 模型 id 也为组名)暴露,单次请求内按成员顺序透明切换。空数组 = 未
   * 配置组,不注册 provider。
   */
  groups: ReadonlyArray<ModelGroup>;
  /**
   * 失败成员冷却跳过总开关(默认开):白名单失败切走后,失败方在 cooldownMs
   * 内不再作为组内首选,直接从下一个可用成员开始;窗口期满自动恢复优先级
   * (重新验证)。关闭后组内恒按配置顺序尝试(粘性路由仍生效)。
   */
  cooldownEnabled: boolean;
  /** 冷却窗口时长(毫秒);`0` = 立即过期(等效禁用)。 */
  cooldownMs: number;
  /**
   * 配额感知自适应冷却总开关(默认开):关闭后所有失败维持 `cooldownMs`
   * 固定档。语义与识别规则见 src/quota.ts。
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
   * 连续失败熔断递增总开关(默认开):同一成员连续失败时,冷却窗口按
   * `cooldownMs × 2^failures` 指数递增(首次失败仍为 1 倍,零回归);
   * 关闭后冷却窗口恒为固定档。语义见 src/state.ts 的熔断三态与
   * src/quota.ts 的 breaker 决策档。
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
}

export function resolveConfig(input: unknown): ResolvedConfig {
  // schemastery 已校验过类型/默认值;此处做语义校验并派生 retryableCodes Set。
  // 兼容 loader 在用户尚未填过任何配置时传入 undefined / null 的场景——视为空对象,
  // 与 Config schema 的 .default() 默认值保持一致。
  // 字段均为 volatile(设置面板可编辑),运行时收到的是 Volatile 引用;
  // 先深度解包成普通值再走原有语义校验/归一化。
  const raw = (unwrapVolatile(input) ?? {}) as {
    enabled?: unknown;
    groups?: unknown;
    cooldownEnabled?: unknown;
    cooldownMs?: unknown;
    quotaCooldownEnabled?: unknown;
    quotaCooldownMs?: unknown;
    cooldownCapMs?: unknown;
    cooldownBreakerEnabled?: unknown;
    cooldownBreakerCapMs?: unknown;
    cooldownStabilizationMs?: unknown;
    retryableCodes?: unknown;
  };
  const enabled = raw.enabled !== false; // 默认 true
  // 路由组:逐组归一 + 组名唯一性校验(重复名会让两个组共用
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
  // (cap 不接受 0 语义——防解析异常冻死成员的护栏必须有界)。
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

  return {
    enabled,
    groups,
    cooldownEnabled,
    cooldownMs,
    quotaCooldownEnabled,
    quotaCooldownMs,
    cooldownCapMs,
    cooldownBreakerEnabled,
    cooldownBreakerCapMs,
    cooldownStabilizationMs,
    retryableCodes,
  };
}

/** 组成员的 schemastery schema(由本插件 client 卡片的 GroupsSection 写入)。 */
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
  maxTokens: setDescription(
    Schema.number(),
    desc(
      'Optional member output-cap override (positive integer tokens) applied to requests dispatched to this member; empty/omitted passes the session value through unchanged',
      '可选的成员级单请求输出上限覆盖(正整数 token 数),组向该成员派发请求时生效;缺省透传会话原值',
    ),
  ),
});

/** 单个路由组的 schemastery schema。 */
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
        'Enable / disable the plugin: when off, no route group provider is registered and requests are untouched',
        '是否启用插件(关闭后不注册任何路由组 provider,请求不受影响)',
      ),
    ),
  ),
  groups: volatileField(
    setDescription(
      Schema.array(GroupSchema).default([]),
      desc(
        'Model route groups: each group is exposed as its own provider (provider id = group name) with a single model of the same name. Selecting it in a session dispatches through the group: members are tried in order within one request — before the first content chunk a retryable failure transparently switches to the next member, after output begins failures surface unchanged, and when every member fails the last failure is thrown. Members reuse the shared cooldown / breaker / quota bookkeeping below, and each session sticks to its last successful member when it is healthy',
        '模型路由组:每组以独立 provider 暴露(provider id = 组名),该 provider 下只有一个同名模型。会话选中后即经组派发:成员在单次请求内按顺序尝试——首个内容块产出前的白名单失败自动透明切到下一成员,产出内容后的失败原样上抛,全部成员失败时抛最后的失败。成员复用下方共享的冷却/熔断/配额记录;同一会话在成员健康时粘住上次成功的成员',
      ),
    ),
  ),
  cooldownEnabled: volatileField(
    setDescription(
      Schema.boolean().default(true),
      desc(
        'Cooldown skip for recently failed members: after a member fails with a retryable code and the group switches away, subsequent requests skip it while it is cooling and start from the next healthy member instead; when the window expires the member automatically returns to its priority position and is re-verified (balances priority vs efficiency)',
        '失败成员冷却跳过:成员白名单失败切走后,短时间内后续请求不再优先它,直接从下一个可用成员开始;窗口期满该成员自动恢复优先级并重新验证是否恢复(平衡优先级与效率,避免每次都从头试错拉长对话)',
      ),
    ),
  ),
  cooldownMs: volatileField(
    setDescription(
      Schema.number().default(DEFAULT_COOLDOWN_MS),
      desc(
        'Cooldown window in ms for a failed member before it is re-verified and restored to its priority position (0 = expire immediately, i.e. disabled)',
        '失败成员的冷却窗口时长(毫秒),窗口过后自动重新验证并恢复其优先级(0 = 立即过期,等效禁用)',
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
        'Circuit-breaker escalation: when the same member keeps failing, its cooldown window grows exponentially (cooldownMs × 2^failures — the first failure still uses the plain cooldownMs, so nothing changes for one-off failures). The window expires into a stabilization observation period: a further failure there doubles the window again, while a quiet observation period means the member is deemed recovered and the counter resets',
        '连续失败熔断递增:同一成员反复失败时冷却窗口按指数增长(cooldownMs × 2^失败次数——首次失败仍是普通 cooldownMs,单次偶发失败零变化);窗口到期后进入稳定观察期,期间再失败则窗口继续翻倍,观察期安静度过即视为恢复并清零计数',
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
        'Stabilization observation period in ms after a cooldown window expires (default 10 min): the member remains a half-open probe but is lower priority than other available members; another failure during the period doubles the window again, while a quiet period means recovery and resets the failure counter. 0 = no post-cooldown observation period',
        '冷却窗口到期后的稳定观察期时长(毫秒,默认 10 分钟):成员仍可作为半开试探,但优先级低于其他可用成员;期间再失败则窗口继续翻倍,观察期安静度过即视为恢复并清零失败计数。0 = 冷却到期后不再观察',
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
});

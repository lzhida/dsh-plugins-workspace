/**
 * README 一致性防回归测试。
 *
 * README 随包发布(package.json `files` 白名单),承载安装命令、默认配置值
 * 与失败码白名单等用户可直接执行 / 依赖的事实。本测试把这些事实与代码互相
 * 锚定:改实现忘改文档(或文档误删关键信息)时在此处变红,防止文档与行为漂移。
 *
 * 0.7.0 口径:路由组是唯一回退机制,README 按路由组重写;旧回退链字段
 * 只允许出现在「已移除/被忽略」的说明性语境,不得再以配置表行出现。
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_COOLDOWN_BREAKER_CAP_MS,
  DEFAULT_COOLDOWN_CAP_MS,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_COOLDOWN_STABILIZATION_MS,
  DEFAULT_QUOTA_COOLDOWN_MS,
  DEFAULT_RETRYABLE_CODES,
} from './config.ts';

const readme = readFileSync(
  fileURLToPath(new URL('../README.md', import.meta.url)),
  'utf8',
);

describe('dsh-llm-fallback README', () => {
  it('不存在旧包名 @lzhida/dsh-llm-fallback 残留', () => {
    expect(readme.includes('@lzhida/dsh-llm-fallback')).toBe(false);
  });

  it('保留开源 README 必备章节(特性 / 安装 / 配置 / 许可证)', () => {
    for (const section of ['## 特性', '## 安装', '## 配置', '## 许可证']) {
      expect(readme).toContain(section);
    }
  });

  it('npm 安装命令与包名一致', () => {
    expect(readme).toContain('dsh plugin add @zhidal/dsh-llm-fallback');
  });

  it('包含 e2e 契约装载日志行 `[dsh-llm-fallback] plugin loaded`', () => {
    expect(readme).toContain('[dsh-llm-fallback] plugin loaded');
  });

  it('声明 0.7.0 破坏性变更:旧回退链移除、路由组是唯一机制、残留键宽松忽略', () => {
    expect(readme).toContain('0.7.0 破坏性变更');
    expect(readme).toContain('路由组是唯一回退机制');
    expect(readme).toContain('无需迁移');
  });

  it('模型路由组章节锚定核心语义(唯一机制 / 组即提供商 / 首个内容块前切换)', () => {
    expect(readme).toContain('## 模型路由组（唯一回退机制）');
    expect(readme).toContain('provider id 与唯一模型 id 均为组名');
    expect(readme).toContain('尚未产出任何内容块');
    expect(readme).toContain('全部成员失败时抛最后一个失败');
    expect(readme).toContain('不可嵌套');
    expect(readme).toContain('不得含 `/`');
    expect(readme).toContain('groups:');
  });

  it('配置表不再包含被移除的旧链字段行', () => {
    // 旧字段只允许出现在「已移除/宽松忽略」说明里,不得再以文档表格行
    // 的形式出现——出现即文档漂移。
    for (const legacy of [
      'fallbackChains',
      'roleChains',
      'perTurn',
      'maxRetries',
      'baseDelayMs',
      'maxDelayMs',
      'timeWindowEnabled',
      'timeWindowRules',
    ]) {
      expect(readme).not.toContain(`| \`${legacy}\``);
    }
    expect(readme).not.toContain("'afterRetry'");
    expect(readme).not.toContain('| `retriesBeforeSwitch`');
  });

  it('默认配置值与代码常量一致(冷却四档 + 配额档)', () => {
    const defaults = [
      DEFAULT_COOLDOWN_MS,
      DEFAULT_QUOTA_COOLDOWN_MS,
      DEFAULT_COOLDOWN_CAP_MS,
      DEFAULT_COOLDOWN_BREAKER_CAP_MS,
      DEFAULT_COOLDOWN_STABILIZATION_MS,
    ];
    for (const value of defaults) {
      expect(readme).toContain(`\`${value}\``);
    }
    // 中文说明里的千分位写法(5 分钟 / 5 小时 / 7 天 / 30 分钟 / 10 分钟)
    for (const label of [
      '（5 分钟）',
      '（5 小时）',
      '（7 天）',
      '（30 分钟）',
      '（10 分钟）',
    ]) {
      expect(readme).toContain(label);
    }
  });

  it('失败码白名单覆盖 DEFAULT_RETRYABLE_CODES 全部默认码', () => {
    for (const code of DEFAULT_RETRYABLE_CODES) {
      expect(readme).toContain(code);
    }
  });

  it('失败码白名单锚定网关 408 三态与 status 结构化判定', () => {
    expect(readme).toContain('网关 408');
    expect(readme).toContain('`HTTP_408`');
    expect(readme).toContain('`status=408`');
    expect(readme).toContain('`status === 408`');
    // pi-ai 路由退化形态必须如实注明为无解,不得暗示插件可路由
    expect(readme).toContain('不透传 `status`');
    expect(readme).toContain('插件侧无解');
  });

  it('会话路由粘性小节锚定语义(优先上次成功成员 / 有界 LRU / 重启清零)', () => {
    expect(readme).toContain('## 会话路由粘性');
    expect(readme).toContain('优先上次成功的成员');
    expect(readme).toContain('最多 200 条会话路由');
    expect(readme).toContain('重启清零');
  });

  it('成员级参数覆盖小节锚定语义(reasoningEffort / maxTokens 仅对命中成员生效)', () => {
    expect(readme).toContain(
      '## 成员级参数覆盖（reasoningEffort / maxTokens）',
    );
    expect(readme).toContain('只影响**命中该成员的那次尝试**');
    expect(readme).toContain('不泄漏到其它成员');
    expect(readme).toContain('UNSUPPORTED_REASONING_EFFORT');
  });

  it('冷却 / 熔断 / 配额 / 限流对齐小节锚定语义(成员级记账 / 来源 / 全冷降级)', () => {
    expect(readme).toContain('## 冷却 / 熔断 / 配额 / 限流对齐（成员级记账）');
    expect(readme).toContain('跨组共享');
    expect(readme).toContain('冷却绝不吞掉全部成员');
    expect(readme).toContain('providerRetryAfterMs');
    expect(readme).toContain(
      '`default` / `quota-window` / `reported-reset` / `retry-after` / `breaker`',
    );
  });

  it('可观测性小节锚定状态路由与统计落盘(路径 / 字段 / 保留期 / recent 不落盘)', () => {
    expect(readme).toContain('## 组内切换可观测性（状态面板 / 统计）');
    expect(readme).toContain('GET /dsh-llm-fallback/status');
    expect(readme).toContain('`switches`');
    expect(readme).toContain('`recent`');
    expect(readme).toContain('最多 20 条');
    expect(readme).toContain('`groupRoutes`');
    expect(readme).toContain('dsh-llm-fallback-usage.json');
    expect(readme).toContain('保留 14 天');
    expect(readme).toContain('不落盘');
  });

  it('流式中途失败边界小节锚定核心语义(产出前切换 / 产出后上抛 / 不采纳自动续跑)', () => {
    expect(readme).toContain('## 流式中途失败的行为边界');
    expect(readme).toContain('是否已产出内容块');
    expect(readme).toContain('产出后失败 → 原样上抛');
    expect(readme).toContain('不纳入');
  });

  it('配置存储与持久化小节锚定落点(profile 补丁层条目 config / per-profile / 重启保留)', () => {
    expect(readme).toContain('### 配置存储与持久化');
    expect(readme).toContain('~/.dsh/profiles/<profile>/cordis.patch.yml');
    expect(readme).toContain('- id: dsh-llm-fallback');
    expect(readme).toContain('per-profile');
    expect(readme).toContain('重启保留');
    expect(readme).toContain('本插件**不引入自有配置文件**');
  });

  it('补丁层双角色与手改适用场景已说明(条目注册 / volatile 持久化 / 官方插件同落此层)', () => {
    expect(readme).toContain('补丁层的两个角色');
    expect(readme).toContain('条目注册');
    expect(readme).toContain('volatile 配置持久化');
    expect(readme).toContain('@deepseek-ai/dsh-client-locale');
    expect(readme).toContain('仅限**预置配置**');
    expect(readme).toContain('bundle 层 → profile 层 → home 层');
    expect(readme).toContain('设置面板只写 profile 层');
  });

  it('手改补丁层的生效方式写明 HMR 与重启之分(不得笼统断言"需重启")', () => {
    expect(readme).toContain('开启 HMR 的 profile');
    expect(readme).toContain('需重启宿主实例');
  });

  it('~/.dsh 两类文件区分已说明(宿主托管配置 / 插件自有数据)', () => {
    expect(readme).toContain('`~/.dsh` 下的两类文件');
    expect(readme).toContain('宿主托管配置');
    expect(readme).toContain('插件自有数据');
    expect(readme).toContain('dsh-kanban.json');
    expect(readme).toContain('storages/');
    expect(readme).toContain('~/.dsh/cordis.patch.yml');
  });

  it('国际化小节已说明(locale 命名空间 / schema 描述映射 / 降级)', () => {
    expect(readme).toContain('### 国际化（i18n）');
    expect(readme).toContain('`llm-fallback` 命名空间');
    expect(readme).toContain('schemastery i18n 映射');
    expect(readme).toContain('回退英文文案');
  });

  it('已知限制如实落档(进程内存 / 不进轨迹 / 时间基熔断恢复 / 无鉴权状态面)', () => {
    expect(readme).toContain('## 已知限制');
    expect(readme).toContain('组内切换不进会话轨迹');
    expect(readme).toContain('都在插件进程内存');
    expect(readme).toContain('熔断恢复是时间基');
    expect(readme).toContain('本机回环无鉴权');
  });

  it('故障排查含白名单逃生风险(不推荐)与 pi-ai 路由 408 无解说明', () => {
    expect(readme).toContain('## 故障排查');
    expect(readme).toContain('**不推荐**');
    expect(readme).toContain('把 `INVALID_REQUEST` 手动加进 `retryableCodes`');
  });

  it('开发小节锚定 dist 入口原因与构建命令', () => {
    expect(readme).toContain('## 开发');
    expect(readme).toContain('ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING');
    expect(readme).toContain('pnpm --filter @zhidal/dsh-llm-fallback build');
    expect(readme).toContain('client/src/');
  });

  it('目录锚点与正文标题一致(每个目录链接都有对应标题)', () => {
    // 目录里每条 `- [xx](#yy)` 都必须能对应正文里的一个 `## xx` 标题
    // (GitHub 锚点规则:小写、空白转 -、去掉 （）()/、 等符号)。
    const anchorOf = (text: string): string =>
      text
        .toLowerCase()
        .replace(/ /g, '-')
        .replace(/[（）()/、]/g, '');
    const toc = [...readme.matchAll(/^- \[([^\]]+)\]\(#([^)]+)\)$/gm)];
    expect(toc.length).toBeGreaterThan(10);
    const headings = [...readme.matchAll(/^## (.+)$/gm)].map((m) =>
      anchorOf(m[1]),
    );
    for (const [, , anchor] of toc) {
      expect(headings).toContain(anchor);
    }
  });

  it('已按开源 README 结构收敛:不再包含版本历史 / 适配版本内部表', () => {
    expect(readme).not.toContain('## 版本历史');
    expect(readme).not.toContain('## 适配版本');
  });
});

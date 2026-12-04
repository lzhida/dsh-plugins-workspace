/**
 * 多页骨架模板（补充卡 B）。
 *
 * 官方 `vitepress init` 只给「一个首页 + 一个指南页」，真实文档站还需要
 * 参考 / API / 更新日志 / FAQ 这些固定分区。本模块把它们做成 **TS 常量**
 * （纯 TS 仓库无构建步骤，模板即代码），每个分区带一段可用正文而不是空页。
 *
 * ## 三个设计约束
 *
 * - **可裁剪**：调用方传 `only` 就只生成指定分区，不传用 {@link DEFAULT_SECTIONS}；
 * - **可跳过**：目标目录已存在（用户已有内容）时不重复生成，由 init 层判存在；
 * - **顺序可推断**：每页 frontmatter 带 `order`（本插件约定的排序字段），
 *   sidebar 推断按它排序，没有 `order` 时退化为文件名数字前缀。
 *
 * 官方参考（1.x 稳定线）：
 * - `/zh/reference/default-theme-home-page`：`hero` / `features` 字段；
 * - `/zh/reference/frontmatter-config`：`layout` 三值（doc/page/home）；
 * - `/zh/guide/routing`：文件路径即路由。
 *
 * @module dsh-vitepress/templates/pages
 */
import { yamlPlainScalar, yamlScalar } from './yaml.ts';

/** 骨架分区标识（也是 `only` 入参的合法值）。 */
export type ScaffoldSection =
  'getting-started' | 'guide' | 'reference' | 'api' | 'changelog' | 'faq';

/** 默认生成的分区（顺序即侧栏在根分组的排序）。 */
export const DEFAULT_SECTIONS: readonly ScaffoldSection[] = [
  'getting-started',
  'guide',
  'reference',
  'api',
  'faq',
  'changelog',
];

/** 单个骨架页定义。 */
export interface ScaffoldPage {
  /** 分区标识。 */
  section: ScaffoldSection;
  /** 相对 docsRoot 的文件路径（正斜杠）。 */
  path: string;
  /** 相对 docsRoot 的目录（根目录为 ''）。 */
  dir: string;
  /** 本页在所属分组内的排序位（写进 frontmatter 的 `order`）。 */
  order: number;
  /** 渲染正文（含 frontmatter）。 */
  render(title: string): string;
}

/** 生成 doc 布局的 frontmatter 头（`layout` 是页面字段，不是站点配置）。 */
function docHeader(order: number): string {
  return `---\nlayout: doc\norder: ${order}\n---\n`;
}

/**
 * 分区对应的站内路由（与 {@link SCAFFOLD_PAGES} 的落盘路径一致）。
 *
 * 路由即文件路径：`getting-started.md` → `/getting-started`，
 * `guide/index.md` → `/guide/`。
 *
 * @param section 分区标识。
 * @returns 站内链接（正斜杠）。
 */
export function sectionLink(section: ScaffoldSection): string {
  switch (section) {
    case 'getting-started':
      return '/getting-started';
    case 'guide':
      return '/guide/';
    case 'reference':
      return '/reference/';
    case 'api':
      return '/api/';
    case 'faq':
      return '/faq';
    case 'changelog':
      return '/changelog';
  }
}

/**
 * 首页按钮落点：按**已选分区**生成，保证每个链接都有对应页面。
 *
 * 主按钮优先「快速开始」，其次指南，都没有就取第一个分区；次按钮优先
 * 参考 / API / FAQ / 更新日志（与主按钮不同，避免重复）。一个分区都没选时
 * 返回空对象——首页就不出按钮，省得写出指向未生成页面的死链。
 *
 * @param sections 已选分区。
 * @returns 主/次按钮链接；都没有时对应字段缺省。
 */
export function resolveHomeLinks(sections: readonly ScaffoldSection[]): {
  startLink?: string;
  quickLink?: string;
} {
  const picked = sections.filter((section) =>
    (SCAFFOLD_SECTIONS as readonly string[]).includes(section),
  );
  const first = picked[0];
  if (first === undefined) return {};
  const startLink = picked.includes('getting-started')
    ? sectionLink('getting-started')
    : picked.includes('guide')
      ? sectionLink('guide')
      : sectionLink(first);
  const quick = (['reference', 'api', 'faq', 'changelog'] as const).find(
    (section) => picked.includes(section) && sectionLink(section) !== startLink,
  );
  return {
    startLink,
    quickLink: quick === undefined ? undefined : sectionLink(quick),
  };
}

/**
 * 生成首页 markdown。
 *
 * 用 VitePress 的 `home` layout（官方落地页结构）：`hero` 给标题/标语/按钮，
 * `features` 给三张特性卡。文案保持中性，避免替用户决定项目定位。
 *
 * 按钮落点由调用方给：主按钮 `startLink`，次按钮 `quickLink`——缺省
 * **不生成任何按钮**（写死 `/getting-started` 会在裁剪分节时留下死链，
 * 构建直接失败）。主按钮与次按钮都没有时，hero 段里连 `actions:` 都不写。
 *
 * @param title 站点标题。
 * @param description 可选的项目描述，缺省用中性标语（作 hero.tagline）。
 * @param startLink hero 主按钮落点；缺省/空白则不出按钮。
 * @param quickLink hero 次按钮落点，缺省不出（避免死链）。
 * @returns 首页内容。
 */
export function renderIndexMd(
  title: string,
  description?: string,
  startLink?: string,
  quickLink?: string,
): string {
  const tagline =
    description !== undefined && description.trim().length > 0
      ? description.trim()
      : '由 dsh-vitepress 生成，按需修改';
  const actions: string[] = [];
  if (startLink !== undefined && startLink.trim().length > 0) {
    actions.push(
      '    - theme: brand',
      '      text: 开始',
      `      link: ${yamlPlainScalar(startLink)}`,
    );
    if (
      quickLink !== undefined &&
      quickLink.trim().length > 0 &&
      quickLink !== startLink
    ) {
      actions.push(
        '    - theme: alt',
        '      text: 快速查阅',
        `      link: ${yamlPlainScalar(quickLink)}`,
      );
    }
  }
  const actionsBlock =
    actions.length === 0 ? '' : `\n  actions:\n${actions.join('\n')}`;
  return `---
layout: home

hero:
  name: ${yamlScalar(title)}
  text: 项目文档
  tagline: ${yamlScalar(tagline)}${actionsBlock}

features:
  - icon: 📖
    title: 结构清晰
    details: 内容按 getting-started / guide / reference / api 分区组织，侧栏条目由目录自动推断。
  - icon: ⚡
    title: 秒级热更新
    details: Vite 驱动，改完 Markdown 立刻在浏览器生效。
  - icon: 🔍
    title: 站内搜索
    details: 已开本地搜索（search.provider = 'local'），构建时生成索引，无需外部服务。
---

## 快速开始

从 \`getting-started.md\` 装好环境，再到 \`guide/\` 写第一篇正文。
`;
}

/**
 * 生成第一篇指南页 markdown。
 *
 * 显式写 `layout: doc`：它是默认布局，但写出来等于把「这一篇是普通文档页」
 * 这件事落在文件里，后续改成 landing 页时对照更清楚。
 *
 * @param title 站点标题（用于正文首句）。
 * @returns 指南页内容。
 */
export function renderGuideMd(title: string): string {
  return `${docHeader(10)}
# 开始使用

${title} 的文档从这里开始。

## 写第一篇正文

在 \`docs/guide/\` 下新增 Markdown 文件，VitePress 会按路径自动路由——
\`guide/install.md\` 对应 \`/guide/install\`，不需要登记路由表。

## 讲清楚一件事

一篇文档只解决一个问题：开头一句说清「读完能做什么」，中间给可复制的命令或
代码，结尾指向下一篇。需要分区时优先新建目录，而不是在一页里堆十几个小节。

## 下一步

- 安装步骤写到 \`getting-started.md\`，配置项写到 \`reference/\`；
- 侧栏条目在 \`.vitepress/config.mts\` 的 \`themeConfig.sidebar\` 里，按目录分组；
- 想改成落地页时把 frontmatter 换成 \`layout: home\`（可用 \`hero\` / \`features\`），
  完全自定义的页面用 \`layout: page\`。
`;
}

/**
 * 生成「快速开始」页。
 *
 * @param title 站点标题。
 * @returns 页面内容。
 */
export function renderGettingStartedMd(title: string): string {
  return `${docHeader(10)}
# 快速开始

三步把 ${title} 跑起来：装依赖、起本地服务、写第一篇正文。

## 1. 安装依赖

文档站依赖 \`vitepress\`（写入 devDependencies，未自动安装）：

\`\`\`bash
pnpm install
\`\`\`

## 2. 本地预览

\`\`\`bash
pnpm docs:dev
\`\`\`

浏览器打开终端提示的地址（默认 \`http://localhost:5173\`），改 Markdown 即时热更新。

## 3. 写第一篇正文

在 \`docs/\` 下新建 \`.md\` 文件即可，路径就是路由。例如
\`docs/guide/install.md\` → \`/guide/install\`。

## 构建产物

\`\`\`bash
pnpm docs:build
\`\`\`

静态文件输出到 \`docs/.vitepress/dist\`，可直接托管到任意静态服务器。
`;
}

/**
 * 生成「参考」页。
 *
 * @param title 站点标题。
 * @returns 页面内容。
 */
export function renderReferenceMd(title: string): string {
  return `${docHeader(20)}
# 参考

配置项与字段的逐条说明放在这一区，和「怎么用」的指南分开写。

## 建议的组织方式

| 主题 | 放在哪 | 写法 |
| --- | --- | --- |
| 安装与上手 | \`getting-started.md\` | 步骤式，每条命令可复制 |
| 用法与最佳实践 | \`guide/\` | 一页一件事，带示例 |
| 配置项与 API 签名 | \`reference/\` | 表格 + 字段类型 + 默认值 |
| 对外接口 | \`api/\` | 请求/响应示例 |

## 本站配置

站点的 title、description、lang 取自项目 \`package.json\`；导航与侧栏由
\`docs/\` 下的 Markdown 目录结构自动推断——新增目录后在
\`.vitepress/config.mts\` 的 \`themeConfig.sidebar\` 里补一组即可。

${title} 的站点级配置见 \`.vitepress/config.mts\`。
`;
}

/**
 * 生成「API」页。
 *
 * @param title 站点标题。
 * @returns 页面内容。
 */
export function renderApiMd(title: string): string {
  return `${docHeader(30)}
# API

对外接口写在这一区：一个接口一小节，按「签名 → 参数 → 返回 → 示例」写。

## 示例结构

### \`example(options)\`

\`\`\`ts
function example(options: { name: string; retries?: number }): Promise<void>
\`\`\`

**参数**

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| \`name\` | \`string\` | 是 | 目标名称 |
| \`retries\` | \`number\` | 否 | 重试次数，默认 0 |

**返回**：Promise，成功时 resolve，失败时 reject 带 \`code\` / \`message\`。

\`\`\`ts
await example({ name: 'demo' });
\`\`\`

${title} 若没有对外接口，可把本页删掉或改成内部模块说明。
`;
}

/**
 * 生成「更新日志」页。
 *
 * @param title 站点标题。
 * @returns 页面内容。
 */
export function renderChangelogMd(title: string): string {
  return `${docHeader(40)}
# 更新日志

按版本倒序记录，每条写「改了什么、为什么、要不要迁移」。

## 未发布

- 初始化文档站骨架（${title}）。

## 记录约定

- 标题用版本号与日期，例如 \`## 0.2.0（2026-12-04）\`；
- 分组固定为「新增 / 变更 / 修复 / 破坏性变更」，破坏性变更必须给迁移步骤；
- 只写用户能感知的变化，重构细节留在提交信息里。
`;
}

/**
 * 生成「常见问题」页。
 *
 * @param title 站点标题。
 * @returns 页面内容。
 */
export function renderFaqMd(title: string): string {
  return `${docHeader(50)}
# 常见问题

每条先给现象，再给原因，最后给可执行的处理办法。

## 本地预览端口被占用怎么办？

\`pnpm docs:dev --port 5174\` 换端口即可。端口冲突不影响构建。

## 改完 Markdown 页面没更新？

先确认文件在 \`docs/\` 下（VitePress 以它为站点根），再确认没有写进
\`docs/.vitepress/\` 或 \`docs/public/\`——这两处不参与路由。

## 侧栏没出现新页面？

侧栏由 \`themeConfig.sidebar\` 决定，不随文件自动出现。在
\`.vitepress/config.mts\` 里对应分组补一条 \`{ text, link }\`。

## 构建报死链怎么办？

链接目标必须是存在的页面：\`/guide/\` 需要有 \`guide/index.md\`。确实要指向
站外或暂不存在的页面时，在配置里用 \`ignoreDeadLinks\` 显式豁免。

${title} 的项目特有问答补充在下面。
`;
}

/** 全部骨架页定义（顺序即默认生成顺序）。 */
export const SCAFFOLD_PAGES: readonly ScaffoldPage[] = [
  {
    section: 'getting-started',
    path: 'getting-started.md',
    dir: '',
    order: 10,
    render: renderGettingStartedMd,
  },
  {
    section: 'guide',
    path: 'guide/index.md',
    dir: 'guide',
    order: 10,
    render: renderGuideMd,
  },
  {
    section: 'reference',
    path: 'reference/index.md',
    dir: 'reference',
    order: 20,
    render: renderReferenceMd,
  },
  {
    section: 'api',
    path: 'api/index.md',
    dir: 'api',
    order: 30,
    render: renderApiMd,
  },
  {
    section: 'faq',
    path: 'faq.md',
    dir: '',
    order: 50,
    render: renderFaqMd,
  },
  {
    section: 'changelog',
    path: 'changelog.md',
    dir: '',
    order: 60,
    render: renderChangelogMd,
  },
];

/** 全部合法分区标识（校验用）。 */
export const SCAFFOLD_SECTIONS: readonly ScaffoldSection[] =
  DEFAULT_SECTIONS.slice();

/**
 * 解析 `only` 入参。
 *
 * 纯函数、不抛错：返回值里 `invalid` 非空时由调用方决定报错文案
 * （错误类型属于工具层，模板层不该依赖它）。
 *
 * @param value 原始入参（可能 undefined）。
 * @returns 归一后的分区集合；`invalid` 为无法识别的条目。
 */
export function parseSections(value: unknown): {
  sections: ScaffoldSection[];
  invalid: string[];
} {
  if (value === undefined) {
    return { sections: DEFAULT_SECTIONS.slice(), invalid: [] };
  }
  if (!Array.isArray(value)) {
    return { sections: DEFAULT_SECTIONS.slice(), invalid: [String(value)] };
  }
  const picked: ScaffoldSection[] = [];
  const invalid: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      invalid.push(String(raw));
      continue;
    }
    const key = raw.trim().toLowerCase();
    if ((SCAFFOLD_SECTIONS as readonly string[]).includes(key)) {
      if (!picked.includes(key as ScaffoldSection)) {
        picked.push(key as ScaffoldSection);
      }
    } else if (key.length > 0) {
      invalid.push(raw);
    }
  }
  return { sections: picked, invalid };
}

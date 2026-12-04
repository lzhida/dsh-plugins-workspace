/**
 * 文本字面量转义助手（补充卡 B 抽出，供模板与配置渲染共用）。
 *
 * 两个出口分别对应两种宿主语法：
 * - {@link quoteJs}：生成 `config.mts` 里的单引号 JS 字符串；
 * - {@link yamlScalar}：生成 Markdown frontmatter 里的 YAML 标量。
 *
 * 换行与控制字符必须转义：站点 title/description 来自 `package.json`，
 * 一个带换行的包描述会让整份配置变成语法错误（V2 评审 optional 项，此处收口）。
 *
 * @module dsh-vitepress/templates/yaml
 */

/** 生成单引号 JS 字符串字面量（与仓内 prettier `singleQuote` 一致）。 */
export function quoteJs(value: string): string {
  return `'${value
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')}'`;
}

/** 生成 YAML 标量（单引号包裹 + 内部单引号翻倍，避免冒号/换行破坏结构）。 */
export function yamlScalar(value: string): string {
  return `'${value.replace(/'/g, "''").replace(/\r?\n/g, ' ')}'`;
}

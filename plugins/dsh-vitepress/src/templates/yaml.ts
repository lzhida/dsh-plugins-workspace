/**
 * 文本字面量转义助手（补充卡 B 抽出，供模板与配置渲染共用）。
 *
 * 两个出口分别对应两种宿主语法：
 * - {@link quoteJs}：生成 `config.mts` 里的单引号 JS 字符串；
 * - {@link yamlScalar}：生成 Markdown frontmatter 里的 YAML 标量；
 * - {@link yamlPlainScalar}：同样是 YAML 标量，但链接类值保持可读形态。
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

/**
 * 折叠换行：CRLF / 孤立 CR / LF 一律压成空格。
 *
 * YAML 单行标量里出现裸换行会让解析器折行改值；孤立 `\r` 同理（某些解析器
 * 当作行结束）。这里统一压平，另外去掉首尾空白。
 */
function flatten(value: string): string {
  return value.replace(/\r\n|[\r\n]/g, ' ').trim();
}

/** 生成 YAML 标量（单引号包裹 + 内部单引号翻倍，避免冒号/换行破坏结构）。 */
export function yamlScalar(value: string): string {
  const flat = flatten(value);
  return `'${flat.replace(/'/g, "''")}'`;
}

/**
 * 生成 YAML 标量，但**路径类值不加引号**（保持 `link: /guide/` 可读）。
 *
 * 只有形如 `/a/b-c_1.html` 的纯路径走明文；其余（带空格、冒号、引号、换行
 * 等）一律退回 {@link yamlScalar} 的单引号形态，绝不产生非法 YAML。
 */
export function yamlPlainScalar(value: string): string {
  const flat = flatten(value);
  if (flat.length === 0) return "''";
  if (/^\/[\w\-./~%?#&=+@]*$/.test(flat)) return flat;
  return `'${flat.replace(/'/g, "''")}'`;
}

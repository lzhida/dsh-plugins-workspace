/**
 * 知识索引的数据形状（扩 3：文档知识化桥接）。
 *
 * ## 边界
 *
 * 索引条目**只放导航信息**：路径、标题、一句话摘要、标题层级、关键词、更新时间。
 * 正文整篇不进索引——索引要注入进模型上下文，塞全文会直接吃掉预算
 * （`knowledge.tokenBudget` 缺省 1200）。
 *
 * @module dsh-vitepress/knowledge/types
 */

/** 索引里的一条文档条目。 */
export interface KnowledgeEntry {
  /** 相对 docsRoot 的 POSIX 路径（如 `guide/index.md`）。 */
  path: string;
  /** 标题：frontmatter.title 优先，其次首个一级标题，最后用文件名。 */
  title: string;
  /** 一句话摘要：frontmatter.description，其次正文首段。 */
  description: string;
  /** 二级及以下标题（导航用）。 */
  headings: string[];
  /** 关键词：标题/摘要/标题层级里抽出的词。 */
  keywords: string[];
  /** 文件最后修改时间（ISO-8601）。 */
  updatedAt: string;
}

/** 一个工作区单元的知识索引快照。 */
export interface KnowledgeIndex {
  /** 条目（按 path 升序，顺序稳定）。 */
  entries: KnowledgeEntry[];
  /** 扫描时刻（ISO-8601）。 */
  scannedAt: string;
}

/** 目录项。 */
export interface KnowledgeDirEntry {
  name: string;
  isDirectory: boolean;
}

/**
 * 知识扫描用的文件读接口（可注入，便于单测）。
 *
 * 与卡 1 的检测纯函数同范式：生产实现走 node fs，测试实现走内存。
 */
export interface KnowledgeFs {
  /** 列目录（不抛错，目录不存在返回空数组）。 */
  readDir(dir: string): Promise<KnowledgeDirEntry[]>;
  /** 读文本文件。 */
  readFile(path: string): Promise<string>;
  /** 取文件 mtime；不存在返回 null。 */
  stat(path: string): Promise<{ mtimeMs: number } | null>;
}

/**
 * 自动/手动文档更新的提示词组装（扩 1）。
 *
 * 这段提示词是本卡「更新管线」交给子代理（或交给下一次会话）的全部输入，
 * 因此它必须自带**取数顺序**与**改动边界**，而不是只列一句「更新文档」：
 *
 * 1. 先 `vitepress_detect` 确认文档站是否仍然可识别；
 * 2. 再 `vitepress_project_list` 取该工作区的登记项目与 `customContext`
 *    ——`notes` 是硬约束（写作口径），`files` 是必须先读的材料；
 * 3. 只改**受影响段落**，不全量重写；
 * 4. 不需要起 vitepress 服务：文档站是静态产物。
 */

import type { CustomContext, VitePressProject } from '../store.ts';

/** 组装提示词所需的输入。 */
export interface UpdatePromptInput {
  /** 工作区根目录（绝对路径）。 */
  workspacePath: string;
  /** 该工作区登记的文档站项目。 */
  projects: VitePressProject[];
  /** 本轮受影响的文件清单（相对仓库根）。 */
  files: string[];
  /** 工作区级自定义上下文。 */
  customContext: CustomContext;
  /** 触发来源。 */
  reason: 'auto' | 'manual';
}

/** 把文件清单排成一段可读的列表（空清单给一句占位说明）。 */
function renderFileList(files: readonly string[]): string {
  if (files.length === 0) {
    return '（本轮没有明确的文件清单，请先自己判断哪些内容受影响。）';
  }
  return files.map((file) => `- ${file}`).join('\n');
}

/** 把 customContext 渲染成提示词片段（notes 是约束，files 是要读的材料）。 */
function renderCustomContext(customContext: CustomContext): string {
  const notes = customContext.notes?.trim();
  const files = customContext.files ?? [];
  const parts: string[] = [];
  if (notes && notes.length > 0) {
    parts.push(`写作约束（必须遵守）：\n${notes}`);
  }
  if (files.length > 0) {
    parts.push(
      `必须先读的材料（读不到就停下来报错，不要凭空猜）：\n${files
        .map((file) => `- ${file}`)
        .join('\n')}`,
    );
  }
  if (parts.length === 0) {
    return '该工作区没有配置 customContext。';
  }
  return parts.join('\n\n');
}

/** 组装更新提示词。 */
export function buildUpdatePrompt(input: UpdatePromptInput): string {
  const projects = input.projects
    .map(
      (project) =>
        `- 文档站根目录：${project.root}\n  - 文档目录：${project.docsRoot}\n  - 模式：${project.mode}`,
    )
    .join('\n');
  const trigger =
    input.reason === 'auto'
      ? '这是一次**会话结束后的自动**文档更新。'
      : '这是一次**用户手动触发**的文档更新。';
  return [
    trigger,
    '工作区根目录：',
    input.workspacePath,
    '',
    '本次要更新的文档站：',
    projects,
    '',
    '受影响的文件清单：',
    renderFileList(input.files),
    '',
    '请按下面的顺序做事：',
    '1. 先调 `vitepress_detect` 确认上面的文档站是否仍然可识别；识别不到就停下来报告，不要新建站点。',
    '2. 再调 `vitepress_project_list` 取该工作区的登记项目与 `customContext`，确认项目还在、上下文没变。',
    '3. 按下面的写作约束与材料更新**受影响段落**：只改与上面文件清单相关的段落，不要全量重写、不要重排无关章节。',
    '4. 改完直接说明改了哪几个文件的哪几段；没有需要改的地方就如实说明「无受影响段落」。',
    '',
    '写作约束与材料：',
    renderCustomContext(input.customContext),
    '',
    '不需要启动 vitepress 服务（文档站是静态产物）；也不要改任何配置文件。',
  ].join('\n');
}

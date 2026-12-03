/**
 * 更新提示词组装测试（扩 1）。
 *
 * 提示词是这条管线唯一的输入载体，所以断言的不是「有没有文字」，而是四条
 * 硬要求是否都在：取数顺序（detect → project_list）、只改受影响段落、
 * 写作约束（notes）必须遵守、customContext.files 必须先读。
 */
import { describe, expect, it } from 'vitest';

import { buildUpdatePrompt } from './prompt.ts';

const projects = [
  { root: '/repo/docs-site', docsRoot: 'docs', mode: 'dev' as const },
];

describe('dsh-vitepress', () => {
  describe('buildUpdatePrompt', () => {
    it('带上工作区、文档站与受影响文件清单', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: ['docs/guide/a.md', 'src/index.ts'],
        customContext: {},
        reason: 'manual',
      });

      expect(prompt).toContain('/repo');
      expect(prompt).toContain('/repo/docs-site');
      expect(prompt).toContain('docs/guide/a.md');
      expect(prompt).toContain('src/index.ts');
    });

    it('写明取数顺序：先 detect 再 project_list', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: {},
        reason: 'auto',
      });

      const detect = prompt.indexOf('vitepress_detect');
      const list = prompt.indexOf('vitepress_project_list');
      expect(detect).toBeGreaterThan(-1);
      expect(list).toBeGreaterThan(detect);
    });

    it('明确只改受影响段落、不全量重写', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: ['docs/a.md'],
        customContext: {},
        reason: 'auto',
      });

      expect(prompt).toContain('受影响段落');
      expect(prompt).toContain('不要全量重写');
    });

    it('customContext.notes 作为必须遵守的写作约束出现', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: { notes: '面向新手，避免术语堆砌' },
        reason: 'manual',
      });

      expect(prompt).toContain('写作约束（必须遵守）');
      expect(prompt).toContain('面向新手，避免术语堆砌');
    });

    it('customContext.files 作为必须先读的材料出现', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: { files: ['README.md', 'docs/spec.md'] },
        reason: 'manual',
      });

      expect(prompt).toContain('必须先读的材料');
      expect(prompt).toContain('README.md');
      expect(prompt).toContain('docs/spec.md');
    });

    it('没有 customContext 时给出明确占位说明，而不是留空', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: {},
        reason: 'manual',
      });

      expect(prompt).toContain('该工作区没有配置 customContext');
    });

    it('区分自动与手动触发来源', () => {
      const auto = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: {},
        reason: 'auto',
      });
      const manual = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: {},
        reason: 'manual',
      });

      expect(auto).toContain('会话结束后的自动');
      expect(manual).toContain('用户手动触发');
      expect(auto).not.toBe(manual);
    });

    it('明确不需要起 vitepress 服务、不要改配置文件', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: {},
        reason: 'manual',
      });

      expect(prompt).toContain('不需要启动 vitepress 服务');
      expect(prompt).toContain('不要改任何配置文件');
    });

    it('文件清单为空时给出可执行的替代指导（自己判断受影响内容）', () => {
      const prompt = buildUpdatePrompt({
        workspacePath: '/repo',
        projects,
        files: [],
        customContext: {},
        reason: 'auto',
      });

      expect(prompt).toContain('没有明确的文件清单');
    });
  });
});

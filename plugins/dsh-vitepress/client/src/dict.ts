/**
 * 面板文案字典（中英双语）。
 *
 * 纪律：组件里**不出现任何中英文字面量**，一律走 `t(key)`——
 * 否则宿主切语言时面板会半中半英。宿主 locale 服务缺失时回退到 `DICT.en`
 * 静态字典（见 plugin.tsx），所以两套字典必须**键集完全一致**（单测锚定）。
 *
 * @module dsh-vitepress/client/dict
 */

/** 英文字典。 */
export const DICT_EN = {
  'panel.tabLabel': 'VitePress',
  'panel.title': 'VitePress docs',
  'panel.subtitle': 'Configure doc sites of the selected workspace',
  'panel.refresh': 'Refresh',
  'panel.close': 'Close',

  'common.loading': 'Loading…',
  'common.none': 'None',

  'workspace.title': 'Workspace',
  'workspace.select': 'Active workspace',
  'workspace.path': 'Path',
  'workspace.unavailable': 'Workspace list is unavailable',
  'workspace.none': 'No workspace selected',

  'projects.title': 'Doc sites',
  'projects.empty': 'No doc site registered in this workspace yet.',
  'projects.docsRoot': 'Docs directory',
  'projects.mode': 'Mode',
  'projects.port': 'Port',
  'projects.portAuto': 'auto',
  'projects.running': 'running',
  'projects.stopped': 'not running',
  'projects.start': 'Start',
  'projects.stop': 'Stop',
  'projects.open': 'Open in browser',
  'projects.runningPort': 'Listening port',
  'projects.invalidPort': 'Port must be an integer between 1 and 65535.',
  'projects.busy': 'Working…',

  'mode.dev': 'Dev server',
  'mode.preview': 'Preview',

  'settings.title': 'Settings',
  'settings.enabled': 'Auto-verify watcher',
  'settings.enabledHint': 'Verify the doc site after every change.',
  'settings.defaultTheme': 'Default theme',
  'settings.invalidTheme': 'Theme name cannot be empty.',
  'settings.invalidBudget': 'Token budget must be a positive integer.',
  'settings.i18n': 'i18n',
  'settings.i18nHint': 'Enable i18n for newly created doc sites.',

  'knowledge.title': 'Knowledge bridge',
  'knowledge.enabled': 'Knowledge bridge',
  'knowledge.exportEnabled': 'llms.txt export',
  'knowledge.exportHint': 'Only effective while the knowledge bridge is on.',
  'knowledge.tokenBudget': 'Injection budget (tokens)',
  'knowledge.tokenBudgetHint': 'Token budget injected into the agent context.',
  'knowledge.status': 'Status',
  'knowledge.statusOff': 'Disabled',
  'knowledge.statusNoIndex': 'Enabled · no index yet',
  'knowledge.statusIndexed': 'Enabled · indexed entries:',
  'autoUpdate.title': 'Auto-update docs',
  'autoUpdate.enabled': 'Update docs when a session ends',
  'autoUpdate.hint':
    'Off by default. The first run asks once; the answer is remembered per workspace.',
  'autoUpdate.pending': 'A doc update is queued:',
  'autoUpdate.pendingHint':
    'The session had already ended, so run `/vitepress-update-docs` to pick it up.',

  'error.timeout': 'The host did not answer in time.',
  'error.unavailable': 'The host plugin is not reachable.',
  'error.rejected': 'The host rejected the request',
} as const;

/** 中文字典（键集必须与 DICT_EN 完全一致）。 */
export const DICT_ZH = {
  'panel.tabLabel': 'VitePress',
  'panel.title': 'VitePress 文档站',
  'panel.subtitle': '配置所选工作区下的文档站',
  'panel.refresh': '刷新',
  'panel.close': '关闭',

  'common.loading': '加载中…',
  'common.none': '无',

  'workspace.title': '工作区',
  'workspace.select': '当前工作区',
  'workspace.path': '路径',
  'workspace.unavailable': '工作区列表不可用',
  'workspace.none': '未选择工作区',

  'projects.title': '文档站',
  'projects.empty': '该工作区尚未登记文档站。',
  'projects.docsRoot': '文档目录',
  'projects.mode': '模式',
  'projects.port': '端口',
  'projects.portAuto': '自动',
  'projects.running': '运行中',
  'projects.stopped': '未运行',
  'projects.start': '启动',
  'projects.stop': '停止',
  'projects.open': '在浏览器打开',
  'projects.runningPort': '实际端口',
  'projects.invalidPort': '端口必须是 1 到 65535 之间的整数。',
  'projects.busy': '处理中…',

  'mode.dev': '开发服务',
  'mode.preview': '预览',

  'settings.title': '设置',
  'settings.enabled': '自动验证监听',
  'settings.enabledHint': '每次变更后自动验证文档站。',
  'settings.defaultTheme': '默认主题',
  'settings.invalidTheme': '主题名不能为空。',
  'settings.invalidBudget': '注入预算必须是正整数。',
  'settings.i18n': '国际化',
  'settings.i18nHint': '为新建的文档站启用国际化。',

  'knowledge.title': '知识桥接',
  'knowledge.enabled': '知识桥接',
  'knowledge.exportEnabled': 'llms.txt 导出',
  'knowledge.exportHint': '仅在知识桥接开启时生效。',
  'knowledge.tokenBudget': '注入预算（token）',
  'knowledge.tokenBudgetHint': '注入到 agent 上下文的 token 预算。',
  'knowledge.status': '状态',
  'knowledge.statusOff': '已关闭',
  'knowledge.statusNoIndex': '已开启 · 未建立索引',
  'knowledge.statusIndexed': '已开启 · 已索引条目：',
  'autoUpdate.title': '会话结束自动更新文档',
  'autoUpdate.enabled': '会话结束时更新文档',
  'autoUpdate.hint': '默认关闭。首次触发会先问一次，答复按工作区记住。',
  'autoUpdate.pending': '有一条待更新的文档任务：',
  'autoUpdate.pendingHint':
    '那次会话已经结束，执行 `/vitepress-update-docs` 即可接手。',

  'error.timeout': '宿主长时间未响应。',
  'error.unavailable': '宿主插件不可达。',
  'error.rejected': '宿主拒绝了该请求',
} as const;

/** 宿主 locale 服务注册的字典（en/zh 两套）。 */
export const DICT: { en: Record<string, string>; zh: Record<string, string> } =
  {
    en: { ...DICT_EN },
    zh: { ...DICT_ZH },
  };

/**
 * 客户端半区常量。
 *
 * 路由前缀与 host 半区 `src/host/panel-routes.ts` 的 `PANEL_ROUTE_PREFIX`
 * 严格一致——两侧各写一份是刻意的：client 半区要能在**不引入 host 代码**的
 * 前提下独立打包（打包产物会被宿主以 classic script 加载，拖进 host 源码会
 * 把 node 侧依赖一起卷进来）。两侧的一致性由各自单测/构建断言锚定。
 *
 * @module dsh-vitepress/client/constants
 */

/** npm 包名（与 package.json 一致；宿主按此认领 <style data-plugin>）。 */
export const PKG_NAME = '@zhidal/dsh-vitepress';

/** 插件标识（与 host 半区 `export const name` 一致）。 */
export const PLUGIN_NAME = 'dsh-vitepress';

/** 字典命名空间（locale 服务按命名空间取词）。 */
export const DICT_NS = 'dsh-vitepress';

/** 侧栏面板 id（`main` 插槽的 key + `sidebar.panellist` 插槽的 id）。 */
export const PANEL_ID = 'dsh-vitepress';

/** 面板路由前缀（host 半区同名常量）。 */
export const ROUTE_PREFIX = '/dsh-vitepress';

/** 工作区列表端点。 */
export const WORKSPACES_ENDPOINT = `${ROUTE_PREFIX}/workspaces`;

/** 状态读端点（工作区设置 + 登记项目 + 运行态）。 */
export const STATE_ENDPOINT = `${ROUTE_PREFIX}/state`;

/** 设置写端点（白名单：enabled/defaultTheme/i18n.enabled/knowledge.*）。 */
export const SETTINGS_ENDPOINT = `${ROUTE_PREFIX}/settings`;

/** 进程起停端点（白名单：action/root/mode/port）。 */
export const SERVE_ENDPOINT = `${ROUTE_PREFIX}/serve`;

/** localStorage 键：记住上次选择的工作区 id。 */
export const WORKSPACE_STORAGE_KEY = 'dsh-vitepress:workspaceId';

/** 状态轮询间隔（毫秒）——面板是常驻侧栏，需要跟上宿主的进程起停。 */
export const POLL_INTERVAL_MS = 30_000;

/** 面板取数超时（毫秒）。 */
export const REQUEST_TIMEOUT_MS = 15_000;

/** 进程起停超时（毫秒）——起一次 dev server 要装依赖，比普通读慢。 */
export const SERVE_TIMEOUT_MS = 120_000;

/** 端口下界（含）。 */
export const PORT_MIN = 1;

/** 端口上界（含）。 */
export const PORT_MAX = 65535;

/** 默认主题名（与 host 半区 `DEFAULT_THEME` 一致）。 */
export const DEFAULT_THEME = 'default';

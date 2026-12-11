/**
 * 客户端插件入口。
 *
 * 宿主 loader 只认三样东西：`name`（插件标识）、`inject`（依赖的服务名）、
 * `apply(ctx)`（安装钩子）。这里把面板注册到两个插槽：
 *
 * - `main`：面板**内容位**，key = 面板 id，宿主在侧栏点击图标后渲染；
 * - `sidebar.panellist`：侧栏**图标位**，id = 面板 id，点击即切换面板。
 *
 * 两个插槽必须成对注册/注销：只注册内容位会出现「点得开但侧栏没图标」，
 * 只注册图标位会出现「侧栏有图标但点开是空的」。
 *
 * @module dsh-vitepress/client/plugin
 */

import { VitePressIcon } from './components/VitePressIcon.tsx';
import { VitePressPanel } from './components/VitePressPanel.tsx';
import { DICT_NS, PANEL_ID, PLUGIN_NAME } from './constants.ts';
import { DICT } from './dict.ts';
import type { ClientContext, LayoutFace, TFn } from './types.ts';

// 样式必须随插件一起挂上：面板是宿主 DOM 的一部分，样式由本插件自备。
import './theme.ts';

/** 宿主 locale 服务缺失时的静态回退字典。 */
const STATIC_EN = DICT.en as Readonly<Record<string, string | undefined>>;

/** 插件标识（与 package.json 包名语义一致，宿主按它做日志前缀与归属识别）。 */
export const name = PLUGIN_NAME;

/** 依赖的宿主服务：locale（翻译）+ slots（插槽注册）。 */
export const inject = ['locale', 'slots'];

/**
 * 安装客户端插件。
 *
 * @param ctx 宿主注入的客户端上下文。
 */
export function apply(ctx: ClientContext): void {
  const locale = ctx.locale;
  let t: TFn;
  if (
    locale !== undefined &&
    typeof locale.bind === 'function' &&
    typeof locale.register === 'function'
  ) {
    t = locale.bind(DICT_NS);
    // 字典注册必须走 effect：返回的注销器在插件卸载时被宿主调用。
    ctx.effect(
      () => locale.register(DICT_NS, DICT),
      'dsh-vitepress: dictionaries',
    );
  } else {
    // locale 服务不在（宿主裁剪掉了）时不崩：退回静态英文字典，面板照常可用。
    t = (key) => STATIC_EN[key] ?? key;
  }

  const slots = ctx.slots;
  if (slots === undefined || typeof slots.inject !== 'function') {
    console.warn(
      `[${PLUGIN_NAME}] slots 服务不可用，跳过面板与图标注册（仅字典生效）`,
    );
    console.log(`[${PLUGIN_NAME}] client loaded`);
    return;
  }

  // layout 软取：插槽回调的上下文没有 layout，直接读 ctx.layout 会抛
  // "cannot get property 'layout' without inject"（见 open-design 同款注释）。
  const layout = ctx.get?.('layout') as LayoutFace | undefined;

  ctx.effect(
    () =>
      slots.inject('main', () =>
        slots.inject('sidebar.panellist', () => {
          const disposePanel = slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: DICT_NS,
              inject: () => ({ t }),
            },
            () => (
              <VitePressPanel
                t={t}
                onClose={() => {
                  layout?.selectPanel(null);
                }}
              />
            ),
          );
          const disposeIcon = slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 20,
              label: () => t('panel.tabLabel'),
              locale: DICT_NS,
              inject: () => ({ t }),
            },
            VitePressIcon,
          );
          return () => {
            disposePanel();
            disposeIcon();
          };
        }),
      ),
    'dsh-vitepress: side panel',
  );
}

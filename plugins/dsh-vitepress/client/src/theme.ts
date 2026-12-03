/**
 * 面板样式注入。
 *
 * 宿主只加载一个 JS 产物，CSS 没有单独的加载通道——所以样式在构建期被
 * 内联进 bundle（见 scripts/build-client.ts 的 `__PANEL_CSS__` define），
 * 运行时再由这里塞进 `<head>`。
 *
 * 注入必须幂等：宿主可能在不刷新页面的情况下重复加载插件，
 * 重复插入同一份 `<style>` 会让宿主页面样式越堆越厚。
 *
 * @module dsh-vitepress/client/theme
 */

import { PKG_NAME, PLUGIN_NAME } from './constants.ts';

/**
 * 把面板样式注入文档。
 *
 * 幂等依据：`<style data-plugin-css="<plugin>">` 选择器先查后插——
 * 同一个插件重复调用只会保留第一份。
 */
export function injectThemeStyles(): void {
  if (typeof document === 'undefined') return;
  if (typeof __PANEL_CSS__ !== 'string' || __PANEL_CSS__ === '') return;
  const selector = `style[data-plugin-css="${PLUGIN_NAME}"]`;
  if (document.querySelector(selector) !== null) return;
  const style = document.createElement('style');
  style.setAttribute('data-plugin', PKG_NAME);
  style.setAttribute('data-plugin-css', PLUGIN_NAME);
  style.textContent = __PANEL_CSS__;
  document.head.appendChild(style);
}

// 模块加载即注入：宿主加载插件时不保证会调某个具名导出，直接自执行最稳。
injectThemeStyles();

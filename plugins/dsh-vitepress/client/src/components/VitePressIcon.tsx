/**
 * 侧栏图标位。
 *
 * 只画 SVG 字形：宿主在 `sidebar.panellist` 行里自带可点击的按钮，
 * 图标插槽只负责「这一行长什么样」。再包一层 <button> 会与宿主行里的
 * 按钮嵌套（无效 HTML，点击行为也会打架）。
 *
 * 颜色一律 currentColor——图标颜色跟随宿主行的字体色，暗色模式自动翻转，
 * 不需要在本插件里再写一套主题。
 *
 * @module dsh-vitepress/client/components/VitePressIcon
 */

import type { ReactElement } from 'react';

/**
 * 侧栏图标（展开的双页 = 文档站）。
 *
 * @returns 图标 SVG。
 */
export function VitePressIcon(): ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 5.6c0-.88.72-1.6 1.6-1.6H10c1.1 0 2 .9 2 2v13c0-1.1-.9-2-2-2H5.6A1.6 1.6 0 0 1 4 15.4V5.6Z" />
      <path d="M20 5.6c0-.88-.72-1.6-1.6-1.6H14c-1.1 0-2 .9-2 2v13c0-1.1.9-2 2-2h4.4a1.6 1.6 0 0 0 1.6-1.6V5.6Z" />
    </svg>
  );
}

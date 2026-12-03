/**
 * client 半区的打包入口。
 *
 * 宿主 loader 按包清单的 `exports['./client']` 取到这个文件，
 * 再从它的导出上读 name / inject / apply 三个符号。
 *
 * @module dsh-vitepress/client/main
 */

export { name, inject, apply } from './plugin.tsx';

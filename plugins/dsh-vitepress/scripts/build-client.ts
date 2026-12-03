/**
 * 客户端半区构建：产出宿主以 classic script 加载的惰性 CJS 注册壳，
 * 并把手写 CSS 内联进产物。
 *
 * 关键：esbuild `--format=cjs` 的入口模块体在产物顶层执行（顶层
 * `require("react")`），而宿主以 classic script 加载 combo——顶层没有
 * require。因此用 banner/footer 把整个产物包进 factory 闭包：顶层只有
 * `globalThis.__ModuleLoader__.load({ id, factory })`，模块体副作用（含
 * react 解析与 <style> 注入）在宿主 materialize 时经 factory 形参
 * require 提供。
 *
 * id 必须与 package.json 包名一致（此处从清单读取，杜绝硬编码漂移），
 * 否则宿主 boot graph arrive() 抛 "loaded without registering"。
 *
 * react / react/jsx-runtime 保持 external——宿主平台 seed 表提供两者，
 * 绝不可打包第二份 React（hooks 跨副本调用会崩）。CSS 没有独立产物通道，
 * 手写样式经 esbuild 压缩后以 __PANEL_CSS__ 字符串注入，运行时由 theme.ts
 * 同步挂载 <style data-plugin-css>（宿主 claimStyles/removeOwnedStyles 负责
 * 认领与清理）。
 *
 * 构建断言（防回归，失败即退出非零）：
 * 1. CSS 产物非空、无全局 reset（无 box-sizing）、无硬编码颜色、含宿主 token；
 * 2. bundle 内 react 保持 external、无第二份 react-dom（生产 license 头）、
 *    含宿主 token 引用、无硬编码颜色、含样式挂载标记。
 *
 * 运行：node scripts/build-client.ts（Node 22+ 原生 type-stripping 直跑）。
 *
 * @module dsh-vitepress/scripts/build-client
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { name: string };

const themeCssPath = fileURLToPath(
  new URL('../client/src/theme.css', import.meta.url),
);

/** 硬编码颜色（hex / rgb / hsl 三类都算）——暗色模式瞎掉的根因。 */
const HARDCODED_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\(/;

/**
 * 压缩手写 CSS。
 *
 * 走 esbuild 的 transform 而不是 Tailwind：面板样式是手写的，Tailwind 只
 * 会带来「preflight 全局 reset 污染宿主 DOM」这一类新问题。
 */
async function compileCss(): Promise<string> {
  const source = readFileSync(themeCssPath, 'utf8');
  const result = await transform(source, { loader: 'css', minify: true });
  return result.code;
}

/** CSS 产物断言：非空、无全局 reset、无硬编码颜色、宿主 token 已内联。 */
function assertCompiledCss(css: string): void {
  if (css.trim().length < 500) {
    throw new Error(
      `build-client: CSS 产物过小（${css.length} bytes），面板样式没被内联`,
    );
  }
  // 面板嵌宿主 DOM，全局 reset（box-sizing 等）会污染宿主页面：
  if (css.includes('box-sizing')) {
    throw new Error('build-client: CSS 含 box-sizing——禁止全局 reset');
  }
  if (HARDCODED_COLOR.test(css)) {
    throw new Error(
      'build-client: CSS 含硬编码颜色——一律走 --dsw-alias-* token',
    );
  }
  if (!css.includes('--dsw-alias-')) {
    throw new Error('build-client: CSS 无宿主主题 token 引用');
  }
}

/** bundle 产物断言：react external 纪律 + 样式注入 + token 引用。 */
function assertBundle(source: string): void {
  // react 保持 external：external 时 bundle 里只有 require 调用，不含实现；
  // 出现实现特征即打成了第二份 React（hooks 跨副本调用会崩）。
  if (source.includes('__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED')) {
    throw new Error(
      'build-client: bundle 内联了 React 实现（react external 纪律被破坏）',
    );
  }
  if (source.includes('react-dom.production')) {
    throw new Error(
      'build-client: bundle 打包了第二份 react-dom（react external 纪律被破坏）',
    );
  }
  if (!/require\(["']react["']\)/.test(source)) {
    throw new Error('build-client: bundle 未以 external 方式引用 react');
  }
  if (!source.includes('--dsw-alias-')) {
    throw new Error(
      'build-client: bundle 无宿主主题 token 引用（CSS 未注入？）',
    );
  }
  if (!source.includes('data-plugin-css')) {
    throw new Error(
      'build-client: bundle 缺少样式挂载标记（theme.ts 未进 bundle？）',
    );
  }
  if (HARDCODED_COLOR.test(source)) {
    throw new Error(
      'build-client: bundle 含硬编码颜色——一律走 --dsw-alias-* token',
    );
  }
}

const css = await compileCss();
assertCompiledCss(css);

await build({
  entryPoints: [
    fileURLToPath(new URL('../client/src/main.tsx', import.meta.url)),
  ],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'chrome120',
  minify: true,
  sourcemap: true,
  // JSX 走 react/jsx-runtime（与 tsconfig 的 jsx: react-jsx 对齐）；
  // react 家族全部 external：宿主 seed 表提供，绝不打包副本。
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom'],
  define: { __PANEL_CSS__: JSON.stringify(css) },
  outfile: fileURLToPath(new URL('../client/index.js', import.meta.url)),
  banner: {
    js:
      'globalThis.__ModuleLoader__.load({ id: ' +
      JSON.stringify(pkg.name) +
      ', factory: function (require) { var module = { exports: {} }; var exports = module.exports;',
  },
  footer: {
    js: 'return module.exports; } });',
  },
});

const bundlePath = fileURLToPath(
  new URL('../client/index.js', import.meta.url),
);
assertBundle(readFileSync(bundlePath, 'utf8'));

console.log(`build-client: css ${css.length}B inlined; bundle ${bundlePath}`);

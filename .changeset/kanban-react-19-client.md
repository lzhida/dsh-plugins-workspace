---
'@zhidal/dsh-kanban': patch
---

客户端运行时对齐 DSH 0.2.3 alpha 的 React 19.3 宿主（`v0.2.3-alpha.2` 起 Web/Desktop 运行时不再支持 React 18）：`react` / `react-dom` 升 `^19.3.1`，`@types/react` / `@types/react-dom` 升 `~19.3`，`@testing-library/react` 升 `^16.3.3`（v16 起支持 React 19），并显式声明 RTL v16 的 peer 依赖 `@testing-library/dom` `^10.4.2`；构建脚本的浏览器半区 external 增补 `react-dom/client`——React 19 把 `createRoot` 一侧挪到该入口，它与 `react` / `react-dom` / `react/jsx-runtime` 一并交回宿主解析，避免产物内联第二份 React。

运行时行为不变：客户端产物依旧零内联 React（`require("react")` / `require("react-dom")` 保持 external），面板与看板的交互、渲染输出与接口口径均未变化；源码未使用任何 React 18 废弃 API（`ReactDOM.render` / `findDOMNode` / `unmountComponentAtNode` / 字符串 ref / 旧 context / 函数组件 `defaultProps`·`propTypes`），`useRef` 调用全部带初值，也无全局 `JSX` 命名空间引用。

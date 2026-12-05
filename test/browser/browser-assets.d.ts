/**
 * 验收页需要直接 import 产品样式（和 src/main.jsx 一样）。
 * 应用入口是 .jsx、不参与 tsc，所以仓库里没有 CSS 模块声明；
 * 验收页是 .tsx，要有声明才能过 typecheck:tests。
 */
declare module "*.css";

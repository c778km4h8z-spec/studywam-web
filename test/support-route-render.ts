import React from "react";
import { PassThrough } from "node:stream";
import { renderToPipeableStream, renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { createServer } from "vite";

type ViteDevServer = Awaited<ReturnType<typeof createServer>>;

export async function renderToHtml(element: React.ReactElement): Promise<string> {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  let renderError: unknown = null;
  const html = new Promise<string>((resolve, reject) => {
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    output.on("end", () => {
      if (renderError) reject(renderError);
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
  let stream: ReturnType<typeof renderToPipeableStream>;
  stream = renderToPipeableStream(element, {
    onAllReady: () => stream.pipe(output),
    onShellError: (error) => {
      renderError = error;
      output.end();
    },
    onError: (error) => {
      renderError ||= error;
    },
  });
  return html;
}

/**
 * 真实 Router render：用应用自己的 route 表，在真实地址上渲染页面，
 * 而不是只检查源码里出现过某个组件名。
 *
 * 登录态由真实的 AuthProvider 提供（未配置 Supabase 时它就是一个未登录会话），
 * 这样页面里的 useFeatureAuth 走的是产品里同一条路径。
 */
export async function renderRouteAtPath(
  vite: ViteDevServer,
  path: string,
  runtime: Record<string, unknown>,
  // Default on: the React 18 stream encoder on this Node runtime inserts NUL bytes at UTF-8 buffer boundaries,
  // so whichever CJK string lands on a boundary fails its assertion (2026-11-08: the /chat placeholder).
  synchronousSnapshot = true,
): Promise<string> {
  const { default: RouteContent } = await vite.ssrLoadModule("/src/app/RouteContent.tsx");
  const { AuthProvider } = await vite.ssrLoadModule("/src/auth/AuthContext.tsx");
  const element = React.createElement(
      AuthProvider,
      null,
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(RouteContent, { runtime }),
      ),
    );
  // Resolve lazy routes first; synchronous snapshots avoid the React 18 stream
  // encoder inserting NUL bytes at UTF-8 buffer boundaries on this Node runtime.
  const streamed = await renderToHtml(element);
  const rendered = synchronousSnapshot ? renderToString(element) : streamed;
  // SSR 会在相邻的文字和插值之间插入 <!-- -->，断言只关心读者看到的文字。
  return rendered.replace(/<!-- -->/g, "");
}

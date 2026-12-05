import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window, type Mounted } from "./support-dom.ts";
import { paymentCopy as copy } from "../src/copy/payment.ts";

const vite = await createServer({
  cacheDir: "node_modules/.vite-listen-channels",
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  logLevel: "silent",
  plugins: [
    {
      name: "listen-test-boundaries",
      enforce: "pre",
      transform(_code, id) {
        if (id.split("?")[0].endsWith("/src/auth/AuthContext.tsx"))
          return 'export const useAuth=()=>({accessToken:"test-token",refreshSession:async()=>({access_token:"test-token"}),clearSession:()=>{}});';
      },
    },
  ],
});
const { default: PaymentGate } = await vite.ssrLoadModule("/src/payment/PaymentGate.tsx");
test.after(() => vite.close());

type ListenRequest = { method: string; url: string; body: Record<string, unknown> | null };

async function fixture(channels: { wechat: boolean; alipay: boolean }) {
  const originalFetch = globalThis.fetch;
  const requests: ListenRequest[] = [];
  let orderSeq = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = String((init as RequestInit)?.method || "GET").toUpperCase();
    let body: Record<string, unknown> | null = null;
    try {
      body = (init as RequestInit)?.body ? JSON.parse(String((init as RequestInit).body)) : null;
    } catch {
      body = null;
    }
    requests.push({ method, url, body });
    if (url.endsWith("/api/listen-payment/channels")) {
      return Response.json({ ok: true, channels });
    }
    if (url.endsWith("/api/listen-payment/order/active")) {
      return Response.json({ ok: true, order: null, listenerOnline: true });
    }
    if (url.endsWith("/api/listen-payment/order") && method === "POST") {
      orderSeq += 1;
      const channel = String((body as Record<string, unknown>)?.channel || "alipay");
      return Response.json({
        ok: true,
        order: {
          orderId: `order-${orderSeq}`,
          status: "created",
          amountCents: 999,
          currency: "CNY",
          planKey: "plus",
          channel,
          expiresAt: null,
          matchNote: null,
        },
        listenerOnline: true,
      });
    }
    if (/\/api\/listen-payment\/order\/.+\/cancel$/.test(url) && method === "POST") {
      return Response.json({ ok: true });
    }
    if (url.endsWith("/api/manual-payment")) {
      return Response.json({ order: null });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  };
  let view: Mounted;
  try {
    view = await mount(() =>
      React.createElement(PaymentGate, {
        planKey: "plus",
        paymentKind: "new",
        planLabel: "Plus",
        listenPaymentAvailable: true,
      }),
    );
  } catch (error) {
    globalThis.fetch = originalFetch;
    throw error;
  }
  // 等 channels 请求落定
  await act(async () => {});
  return {
    view,
    requests,
    dispose: () => {
      view.unmount();
      globalThis.fetch = originalFetch;
    },
  };
}

async function clickByText(view: Mounted, text: string) {
  const el = view
    .findAll("button")
    .find((b) => b.textContent?.trim() === text);
  assert.ok(el, `missing button "${text}"`);
  await act(async () => (el as HTMLButtonElement).click());
  await act(async () => {});
}

test("双通道可用：显示切换器，默认支付宝", async () => {
  const f = await fixture({ wechat: true, alipay: true });
  try {
    const tabs = f.view.findAll(".payment-listen-channel");
    assert.equal(tabs.length, 2);
    assert.ok(f.view.container.textContent?.includes(copy.listenChannelAlipay));
    assert.ok(f.view.container.textContent?.includes(copy.listenChannelWechat));
    const active = f.view.container.querySelector(".payment-listen-channel.active");
    assert.equal(active?.textContent?.trim(), copy.listenChannelAlipay);
  } finally {
    f.dispose();
  }
});

test("建单带上通道参数；切换通道重建单并取消旧单", async () => {
  const f = await fixture({ wechat: true, alipay: true });
  try {
    await clickByText(f.view, copy.listenCreateOrder);
    let creates = f.requests.filter((r) => r.url.endsWith("/api/listen-payment/order") && r.method === "POST");
    assert.equal(creates.length, 1);
    assert.equal(creates[0].body?.channel, "alipay");

    await clickByText(f.view, copy.listenChannelWechat);
    const cancels = f.requests.filter((r) => /\/cancel$/.test(r.url));
    assert.equal(cancels.length, 1);
    assert.ok(cancels[0].url.includes("order-1"));

    await clickByText(f.view, copy.listenCreateOrder);
    creates = f.requests.filter((r) => r.url.endsWith("/api/listen-payment/order") && r.method === "POST");
    assert.equal(creates.length, 2);
    assert.equal(creates[1].body?.channel, "wechat");
  } finally {
    f.dispose();
  }
});

test("微信通道：不渲染扫一扫跳转链接，显示微信提示文案", async () => {
  const f = await fixture({ wechat: true, alipay: true });
  try {
    await clickByText(f.view, copy.listenChannelWechat);
    await clickByText(f.view, copy.listenCreateOrder);
    const anchors = Array.from(f.view.container.querySelectorAll("a")).map((a) =>
      (a as HTMLAnchorElement).getAttribute("href"),
    );
    assert.ok(!anchors.some((h) => h?.startsWith("alipays://")), "微信通道不应渲染支付宝跳转链接");
    assert.ok(f.view.container.textContent?.includes(copy.listenWechatScanHint));
    const qr = f.view.container.querySelector(".payment-qr-wrap img") as HTMLImageElement | null;
    assert.ok(qr);
    assert.equal(qr.getAttribute("src"), "/payment-qr-wechat.png");
  } finally {
    f.dispose();
  }
});

test("支付宝通道：渲染扫一扫跳转链接", async () => {
  const f = await fixture({ wechat: true, alipay: true });
  try {
    await clickByText(f.view, copy.listenCreateOrder);
    const anchors = Array.from(f.view.container.querySelectorAll("a")).map((a) =>
      (a as HTMLAnchorElement).getAttribute("href"),
    );
    assert.ok(anchors.some((h) => h?.startsWith("alipays://")), "支付宝通道应有扫一扫跳转链接");
  } finally {
    f.dispose();
  }
});

test("单通道可用：不显示切换器", async () => {
  const f = await fixture({ wechat: false, alipay: true });
  try {
    assert.equal(f.view.findAll(".payment-listen-channel").length, 0);
    assert.ok(f.view.container.textContent?.includes(copy.listenCreateOrder));
  } finally {
    f.dispose();
  }
});

test("双通道都不可用：回落到人工审核", async () => {
  const f = await fixture({ wechat: false, alipay: false });
  try {
    assert.equal(f.view.findAll(".payment-listen-channel").length, 0);
    assert.ok(!f.view.container.textContent?.includes(copy.listenCreateOrder));
    // 人工审核入口仍在
    assert.ok(
      f.view.container.textContent?.includes(copy.listenTabManual) ||
        f.view.container.textContent?.includes(copy.createOrder),
    );
  } finally {
    f.dispose();
  }
});

test("监听文案中英齐全", async () => {
  // en: CopyShape<typeof zh> 已在类型层面保证 en 与 zh 键一致；
  // 这里再运行时确认当前语言包里新键都存在。
  const keys = [
    "listenChannelAlipay",
    "listenChannelWechat",
    "listenChannelPick",
    "listenWechatQrPending",
    "listenWechatScanHint",
  ] as const;
  for (const key of keys) {
    assert.equal(typeof (copy as Record<string, unknown>)[key], "string", `文案缺失 ${key}`);
  }
});

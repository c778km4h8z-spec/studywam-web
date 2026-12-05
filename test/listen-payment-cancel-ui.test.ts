import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { paymentCopy } from "../src/copy/payment.ts";

const vite = await createServer({
  cacheDir: "node_modules/.vite-listen-cancel",
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  logLevel: "silent",
});
const { ListenPaySection } = await vite.ssrLoadModule("/src/payment/ListenPaySection.tsx");
test.after(() => vite.close());

const order = (status: string) => ({
  orderId: "order-1", status, amountCents: 999, currency: "CNY",
  planKey: "plus", channel: "alipay", expiresAt: null, matchNote: null,
});

async function fixture(status: string, failRefresh = false, failCancelNetwork = false) {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  let activated = 0;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    requests.push(`${init?.method || "GET"} ${url}`);
    if (url.endsWith("/order/active")) return Response.json({ order: null });
    if (url.endsWith("/order") && init?.method === "POST") return Response.json({ order: order("created") });
    if (url.endsWith("/order/order-1/cancel")) {
      if (failCancelNetwork) throw new Error("network failed");
      return Response.json({ error: "Cannot cancel", code: "invalid_order_state" }, { status: 409 });
    }
    if (url.endsWith("/order/order-1")) {
      if (failRefresh) throw new Error("network failed");
      return Response.json({ order: order(status), listenerOnline: true });
    }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  try {
    const view = await mount(() => React.createElement(ListenPaySection, {
      planKey: "plus", planLabel: "Plus", channel: "alipay", qrPath: "/qr.png",
      auth: { accessToken: "test-token" },
      onActivated: () => { activated += 1; },
      onSwitchToManual: () => {},
    }));
    await view.click(".payment-listen-pick button");
    return {
      view, requests, get activated() { return activated; },
      dispose: () => { view.unmount(); globalThis.fetch = originalFetch; },
    };
  } catch (error) {
    globalThis.fetch = originalFetch;
    throw error;
  }
}

test("取消冲突后刷新：已开通触发成功回调，终态回选择页", async () => {
  for (const status of ["activated", "expired", "cancelled", "rejected"]) {
    const f = await fixture(status);
    try {
      await f.view.click(".payment-pending-footer button");
      assert.ok(f.requests.some((r) => r.endsWith("GET /api/listen-payment/order/order-1")));
      if (status === "activated") {
        assert.equal(f.activated, 1);
        assert.ok(f.view.container.textContent?.includes(paymentCopy.listenSuccess));
      } else {
        assert.equal(f.activated, 0);
        assert.ok(f.view.container.textContent?.includes(paymentCopy.listenCreateOrder));
        assert.equal(f.view.findAll(".payment-listen-failed").length, 0);
      }
    } finally { f.dispose(); }
  }
});

test("刷新失败、状态仍 created、取消网络失败均保留订单与重试提示", async () => {
  for (const [status, failRefresh, failCancelNetwork] of [
    ["created", true, false], ["created", false, false], ["created", false, true],
  ] as const) {
    const f = await fixture(status, failRefresh, failCancelNetwork);
    try {
      await f.view.click(".payment-pending-footer button");
      assert.ok(f.view.container.textContent?.includes(paymentCopy.listenCancelFailed));
      assert.equal(f.view.findAll(".payment-listen-pay").length, 1);
      assert.equal(f.view.findAll(".payment-listen-pick").length, 0);
      assert.equal(f.requests.some((r) => r.endsWith("GET /api/listen-payment/order/order-1")), !failCancelNetwork);
    } finally { f.dispose(); }
  }
});

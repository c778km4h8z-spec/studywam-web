import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  freshTimestamp,
  handleVmqHeart,
  handleVmqPush,
  md5Hex,
  parsePriceCents,
  verifySignature,
  vmqHeartSignature,
  vmqPushSignature,
} from "../cloudflare/api/handlers/listen-payment.ts";

// 与 VmqApk 客户端源码（NeNotificationService2.java）约定的协议做交叉验证。
const KEY = "test-key-123";
const T = "1760781234567";

function refMd5(s: string): string {
  return createHash("md5").update(s, "utf8").digest("hex");
}

test("心跳签名 = md5(t + key)", () => {
  assert.equal(vmqHeartSignature(T, KEY), refMd5(`${T}${KEY}`));
});

test("上报签名 = md5(str(type) + str(price) + t + key)，用原始字符串", () => {
  // Java Double.toString(9.9) = "9.9"：不能重 parse 成数字再转回字符串。
  assert.equal(vmqPushSignature("1", "9.9", T, KEY), refMd5(`1${"9.9"}${T}${KEY}`));
  assert.notEqual(vmqPushSignature("1", "9.9", T, KEY), refMd5(`1${"9.90"}${T}${KEY}`));
  assert.equal(vmqPushSignature("2", "19.90", T, KEY), refMd5(`2${"19.90"}${T}${KEY}`));
});

test("md5 与验签：大小写不敏感、长度不对直接拒绝", () => {
  const good = md5Hex("hello");
  assert.ok(verifySignature(good.toUpperCase(), good));
  assert.ok(!verifySignature("0".repeat(31), good));
  assert.ok(!verifySignature(good.slice(1), good));
  assert.ok(!verifySignature("", good));
});

test("price 解析：只接受正数、至多两位小数", () => {
  assert.equal(parsePriceCents("9.90"), 990);
  assert.equal(parsePriceCents("9.9"), 990);
  assert.equal(parsePriceCents("10"), 1000);
  assert.equal(parsePriceCents("0.01"), 1);
  assert.equal(parsePriceCents("0"), null);
  assert.equal(parsePriceCents("-1.5"), null);
  assert.equal(parsePriceCents("9.999"), null);
  assert.equal(parsePriceCents("abc"), null);
  assert.equal(parsePriceCents(""), null);
  assert.equal(parsePriceCents(" 9.9"), null);
});

test("时间戳新鲜度：±5 分钟", () => {
  const now = String(Date.now());
  assert.ok(freshTimestamp(now));
  assert.ok(freshTimestamp(String(Date.now() - 4 * 60 * 1000)));
  assert.ok(freshTimestamp(String(Date.now() + 4 * 60 * 1000)));
  assert.ok(!freshTimestamp(String(Date.now() - 6 * 60 * 1000)));
  assert.ok(!freshTimestamp(String(Date.now() + 6 * 60 * 1000)));
  assert.ok(!freshTimestamp("not-a-number"));
  assert.ok(!freshTimestamp(""));
});

test("handler 拒绝超过五分钟的上报；无或空 previous 时主 key 心跳仍有效", async () => {
  const old = String(Date.now() - 6 * 60 * 1000);
  const stale = await handleVmqPush(new Request(`https://worker.test/appPush?t=${old}&type=1&price=9.90&sign=${vmqPushSignature("1", "9.90", old, KEY)}`),
    { LISTEN_PAYMENT_KEY: KEY } as never);
  assert.equal(stale.status, 400);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 201 })) as typeof fetch;
  try {
    for (const previous of [undefined, ""]) {
      const t = String(Date.now());
      const env = { LISTEN_PAYMENT_KEY: KEY, LISTEN_PAYMENT_KEY_PREVIOUS: previous,
        SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "dummy" } as never;
      const response = await handleVmqHeart(new Request(`https://worker.test/appHeart?t=${t}&sign=${vmqHeartSignature(t, KEY)}`), env);
      assert.equal(response.status, 200);
    }
  } finally { globalThis.fetch = realFetch; }
});

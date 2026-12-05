import test from "node:test";
import assert from "node:assert/strict";
import { localizeResponse } from "../cloudflare/api/localize.ts";
import { LOCALE_HEADER, localeFromHeader, registeredCopies, translateServerText } from "../shared/i18n.ts";
import { usageServerCopy } from "../shared/copy/serverUsage.ts";
import { accountServerCopy } from "../shared/copy/serverAccount.ts";
import "../shared/copy/serverJobs.ts";
import "../shared/copy/serverPayment.ts";
import "../shared/copy/serverCloud.ts";
import "../shared/copy/memory.ts";
import "../shared/copy/chatgpt.ts";
import "../shared/copy/notebooks.ts";
import { localeRequestHeaders } from "../src/i18n/locale.ts";

const request = (locale?: string) => new Request("https://studywam.test/api/x", { headers: locale ? { [LOCALE_HEADER]: locale } : {} });
const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 429, headers: { "Content-Type": "application/json" } });

test("只认明确的 en，其它一律中文", () => {
  assert.equal(localeFromHeader("en"), "en");
  assert.equal(localeFromHeader(" EN "), "en");
  for (const value of [null, undefined, "", "zh", "en-US", "fr"]) assert.equal(localeFromHeader(value), "zh");
});

test("英文请求：JSON 里登记过的提示换成英文，用户内容与代码不动；中文请求原样返回", async () => {
  const body = { error: usageServerCopy.freeExhausted, reason: "quota_exhausted", items: [{ message: "我写的反馈" }], note: usageServerCopy.modelBusy };
  const english = JSON.parse(await (await localizeResponse(request("en"), jsonResponse(body))).text());
  assert.equal(english.error, "Free AI usage for this period is used up. Upgrade your plan or wait for the next period");
  assert.equal(english.reason, "quota_exhausted");
  assert.equal(english.items[0].message, "我写的反馈");
  assert.equal(english.note, "The model is busy. Wait a few seconds and send it again");
  const chinese = JSON.parse(await (await localizeResponse(request(), jsonResponse(body))).text());
  assert.deepEqual(chinese, body);
});

test("带变量的提示在生成时记下英文版", async () => {
  const response = jsonResponse({ error: accountServerCopy.feedbackLimit(0, 12) });
  const english = JSON.parse(await (await localizeResponse(request("en"), response)).text());
  assert.equal(english.error, "You've reached the feedback limit. Please wait 12 min and try again");
});

test("流式回答逐行处理：只换 data 里的提示字段，正文不动", async () => {
  const stream = new Response(`data: {"type":"delta","text":"本周期"}\n\ndata: {"type":"error","message":"${usageServerCopy.emptyReply}"}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  const text = await (await localizeResponse(request("en"), stream)).text();
  assert.match(text, /"text":"本周期"/);
  assert.match(text, /"message":"The AI didn't return anything to show. Please send it again"/);
});

test("服务端文案的每一句静态中文都能换成对应英文", () => {
  let checked = 0;
  const walk = (zh: unknown, en: unknown) => {
    if (typeof zh === "string" && typeof en === "string") {
      if (zh !== en) assert.equal(translateServerText(zh, "en"), en, zh);
      checked += 1;
    } else if (zh && en && typeof zh === "object" && typeof en === "object") {
      for (const key of Object.keys(zh)) walk((zh as Record<string, unknown>)[key], (en as Record<string, unknown>)[key]);
    }
  };
  for (const [name, pair] of registeredCopies()) if (name.startsWith("server:")) walk(pair.zh, pair.en);
  assert.ok(checked > 300);
});

test("本站接口带上语言请求头，跨域地址不带（避免预检）", () => {
  assert.deepEqual(localeRequestHeaders("/api/check-usage"), { [LOCALE_HEADER]: "zh" });
  assert.deepEqual(localeRequestHeaders("https://bucket.example.com/signed"), {});
});

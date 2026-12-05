import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import worker from "../cloudflare/worker.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const head = new JSDOM(read("index.html")).window.document.head;
const expectedTitle = "StudyWAM｜AI 引导做题、追问与讲题检查";
const expectedDescription = "StudyWAM 是帮助学生把题目想明白的 AI 学习工具。支持拍照或输入题目，在多轮对话中继续追问、补充图片，查找作业中的错题，并通过讲题检查获得反馈，整理错题与学习卡片。";
const shareImage = "https://studywam.com/icon-512.png";

function exactlyOne(selector: string): Element {
  const elements = head.querySelectorAll(selector);
  assert.equal(elements.length, 1, `期望 ${selector} 唯一`);
  return elements[0];
}

test("sitemap is valid XML and contains exactly the three public canonical URLs", () => {
  const document = new JSDOM(read("public/sitemap.xml"), { contentType: "application/xml" }).window.document;
  assert.equal(document.querySelector("parsererror"), null);
  assert.equal(document.documentElement.localName, "urlset");
  assert.equal(document.documentElement.namespaceURI, "http://www.sitemaps.org/schemas/sitemap/0.9");
  const urls = [...document.querySelectorAll("urlset > url > loc")].map((element) => element.textContent);
  assert.deepEqual(urls, [
    "https://studywam.com/",
    "https://studywam.com/privacy",
    "https://studywam.com/terms",
  ]);
  for (const value of urls) {
    assert.equal(new URL(value!).origin, "https://studywam.com");
  }
});

test("robots file contains the four-line public indexing policy", () => {
  assert.equal(read("public/robots.txt"), [
    "User-agent: *",
    "Allow: /",
    "",
    "Sitemap: https://studywam.com/sitemap.xml",
    "",
  ].join("\n"));
});

test("head metadata is unique and retains the existing app and icon declarations", () => {
  assert.equal(head.querySelector("title")?.textContent, expectedTitle);
  assert.equal(exactlyOne('meta[name="description"]').getAttribute("content"), expectedDescription);
  assert.equal(exactlyOne('link[rel="canonical"]').getAttribute("href"), "https://studywam.com/");

  const expected = new Map([
    ['meta[property="og:type"]', "website"],
    ['meta[property="og:site_name"]', "StudyWAM"],
    ['meta[property="og:title"]', expectedTitle],
    ['meta[property="og:description"]', expectedDescription],
    ['meta[property="og:url"]', "https://studywam.com/"],
    ['meta[property="og:image"]', shareImage],
    ['meta[property="og:image:width"]', "512"],
    ['meta[property="og:image:height"]', "512"],
    ['meta[name="twitter:card"]', "summary"],
    ['meta[name="twitter:title"]', expectedTitle],
    ['meta[name="twitter:description"]', expectedDescription],
    ['meta[name="twitter:image"]', shareImage],
    ['meta[name="twitter:image:width"]', "512"],
    ['meta[name="twitter:image:height"]', "512"],
  ]);
  for (const [selector, content] of expected) {
    assert.equal(exactlyOne(selector).getAttribute("content"), content);
  }

  assert.ok(head.querySelector('meta[name="theme-color"]'));
  assert.ok(head.querySelector('link[rel="manifest"][href="/manifest.json"]'));
  assert.ok(head.querySelector('link[rel="icon"][sizes="16x16"]'));
  assert.ok(head.querySelector('link[rel="icon"][sizes="32x32"]'));
  assert.ok(head.querySelector('link[rel="apple-touch-icon"][sizes="180x180"]'));

  const icon = readFileSync(join(root, "public/icon-512.png"));
  assert.equal(icon.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(icon.readUInt32BE(16), 512);
  assert.equal(icon.readUInt32BE(20), 512);
});

test("all static assets pass through the Worker for security headers", () => {
  const configText = read("wrangler.jsonc");
  assert.match(configText, /"run_worker_first"\s*:\s*true\b/);
  assert.match(configText, /"not_found_handling"\s*:\s*"single-page-application"/);
});

test("Worker delegates sitemap and robots requests unchanged to Static Assets", async () => {
  for (const path of ["/sitemap.xml", "/robots.txt"]) {
    const calls: Request[] = [];
    const request = new Request(`https://studywam.com${path}`);
    const body = read(`public${path}`);
    const contentType = path.endsWith(".xml") ? "application/xml; charset=utf-8" : "text/plain; charset=utf-8";
    const response = await worker.fetch(request, {
      ASSETS: {
        fetch(assetRequest) {
          calls.push(assetRequest);
          return Promise.resolve(new Response(body, { status: 200, headers: {
            "Content-Type": contentType,
            "Cache-Control": "public, max-age=3600",
            "ETag": '"seo-assets"',
          } }));
        },
      },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [request]);
    assert.equal(calls[0].url, request.url);
    assert.equal(await response.text(), body);
    assert.equal(response.headers.get("content-type"), contentType);
    assert.equal(response.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(response.headers.get("etag"), '"seo-assets"');
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("content-security-policy"), null);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const privacy = read("public/privacy.html");
const terms = read("public/terms.html");
const viteConfig = read("vite.config.js");

const privacyNav = /^\/privacy(?:\.html)?(?:[/?]|$)/;
const termsNav = /^\/terms(?:\.html)?(?:[/?]|$)/;

test("公开法律页是不依赖脚本的当前文本", () => {
  for (const html of [privacy, terms]) {
    assert.match(html, /<!doctype html>/i);
    assert.match(html, /lang="zh-CN"/);
    assert.match(html, /aiyanwang11@gmail\.com/);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /待确认/);
    assert.doesNotMatch(html, /id="root"/);
    assert.doesNotMatch(html, /内容安全审核/);
  }
  assert.match(privacy, /href="\/terms"/);
  assert.match(terms, /href="\/privacy"/);
  assert.match(privacy, /这是 StudyWAM 当前的隐私政策/);
  assert.match(terms, /这是 StudyWAM 当前的用户协议/);
});

test("隐私政策写明 Google 登录收到的资料和用途", () => {
  assert.match(privacy, /使用 Google 登录/);
  assert.match(privacy, /Supabase Auth/);
  assert.match(privacy, /姓名、邮箱和头像/);
  assert.match(privacy, /只用于建立账号和登录/);
  assert.match(privacy, /不出售/);
  assert.match(privacy, /不用于广告/);
  assert.match(privacy, /name, email address, and profile photo/);
  assert.match(privacy, /do not sell this information/);
  assert.match(privacy, /do not use it for advertising/);
  assert.match(privacy, /6 位验证码/);
  assert.match(privacy, /邮箱和密码/);
});

test("服务工作者不会把法律页换成应用外壳", () => {
  assert.match(viteConfig, /privacy\.html", "terms\.html"/);
  assert.equal(privacyNav.test("/privacy"), true);
  assert.equal(privacyNav.test("/privacy/"), true);
  assert.equal(privacyNav.test("/privacy.html"), true);
  assert.equal(privacyNav.test("/privacy?from=google"), true);
  assert.equal(privacyNav.test("/private"), false);
  assert.equal(termsNav.test("/terms"), true);
  assert.equal(termsNav.test("/terms/"), true);
  assert.equal(termsNav.test("/terms.html"), true);
  assert.equal(termsNav.test("/terminal"), false);
  assert.match(viteConfig, /\/\^\\\/privacy\(\?:\\\.html\)\?\(\?:\[\/\?\]\|\$\)\//);
  assert.match(viteConfig, /\/\^\\\/terms\(\?:\\\.html\)\?\(\?:\[\/\?\]\|\$\)\//);
});

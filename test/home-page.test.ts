import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { window, mount, type Mounted } from "./support-dom.ts";
import { defaultTeacherProfile } from "../shared/botProfiles.ts";
import type { TeammateMember, TeammateRoster } from "../shared/teammateRoster.ts";
import { getLocale } from "../src/i18n/locale.ts";
import { PRIMARY_NAV_ITEMS, ROUTE_CONFIG } from "../src/app/routeConfig.ts";
import { shellCopy } from "../src/copy/shell.ts";
import { homeCopy } from "../src/copy/home.ts";
import { teammatesPageCopy as copy } from "../src/copy/teammatesPage.ts";
import { multiplayerCopy } from "../src/copy/multiplayer.ts";
import { saveRoster } from "../src/teammates/rosterStorage.ts";
import { teacherPreview } from "../src/home/teacherPreview.ts";
import { primaryNavOptions } from "../src/teammates/paneHistory.ts";

/*
 * F20 H1：主页。真实的 RouteContent + HomePage + TeammatesPage 在 JSDOM 里挂载；
 * 只替身三样外部依赖：登录（固定一个账号）、队友聊天（记录打开的是谁）、老师对话 SolveRoute（记录挂载 / 卸载次数）。
 */

Object.defineProperty(globalThis, "localStorage", { configurable: true, value: window.localStorage });
Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
window.confirm = () => true;
globalThis.fetch = (async () => new Response(JSON.stringify({ rooms: [] }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

const OWNER = "h1-owner";
const LIN = "mate-0000b001" as const;
const MIA = "mate-0000b002" as const;
const GROUP = "grp-0000b0a1" as const;
const teacherName = defaultTeacherProfile(getLocale()).name;
const root = fileURLToPath(new URL("../", import.meta.url));

type Bucket = {
  auth: { user: { id: string; user_metadata: Record<string, unknown> }; accessToken: string; refreshSession: () => Promise<null> };
  chats: { target: string; groupId: string }[];
  solve: { mounts: number; unmounts: number };
  /** false = a Free account (one teammate, no group chats). */
  paid?: boolean;
};
const bucket = globalThis as typeof globalThis & { __h1: Bucket };
bucket.__h1 = {
  auth: { user: { id: OWNER, user_metadata: {} }, accessToken: "token", refreshSession: async () => null },
  chats: [],
  solve: { mounts: 0, unmounts: 0 },
};

const pagePath = resolve(root, "src/teammates/TeammatesPage.tsx");
const homePath = resolve(root, "src/home/HomePage.tsx");
const cacheDir = await mkdtemp(resolve(tmpdir(), "studywam-h1-"));
const vite = await createServer({
  root, configFile: false, envFile: false, cacheDir,
  server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] },
  define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": '""' },
  plugins: [react(), {
    name: "h1-home-page",
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer || !source.startsWith(".")) return;
      const from = resolve(dirname(importer), source);
      if (importer === pagePath) {
        if (from.endsWith(`${sep}TeammateChat.tsx`)) return "\0h1-chat";
        if (from.endsWith(`${sep}teammateConversation.ts`)) return "\0h1-conversation";
        if (from.endsWith(`${sep}AuthContext.tsx`)) return "\0h1-auth";
        if (from.endsWith(`${sep}useTeammateGroupsAllowed.ts`)) return "\0h1-groups";
        if (from.endsWith(`${sep}serverRound.ts`)) return "\0h1-rounds";
      }
      if (importer === homePath) {
        if (from.endsWith(`${sep}AuthContext.tsx`)) return "\0h1-auth";
        if (from.endsWith(`${sep}SolveRoute.tsx`)) return "\0h1-solve";
      }
    },
    load(id) {
      if (id === "\0h1-chat") return `
        import React from "react";
        export default function TeammateChat(props) {
          return React.createElement("div", { "data-testid": "mate-chat", "data-group": props.groupId || "", "data-members": (props.members || []).map(member => member.id).join(",") });
        }`;
      if (id === "\0h1-conversation") return `
        export * from ${JSON.stringify(resolve(root, "src/teammates/teammateConversation.ts"))};
        export const readTeammateConversation = async () => null;
        export const ensureTeammateConversation = async () => ({ sessionId: "session", room: null });
        export const deleteTeammateConversation = async () => {};`;
      if (id === "\0h1-auth") return `
        export function useAuth() { return globalThis.__h1.auth; }
        export function useOptionalAuth() { return globalThis.__h1.auth; }`;
      if (id === "\0h1-groups") return `export function useTeammateGroupsAllowed() { return globalThis.__h1.paid !== false; }`;
      if (id === "\0h1-rounds") return `export async function syncServerRounds() {}`;
      if (id === "\0h1-solve") return `
        import React from "react";
        import { useHomePaneBack } from ${JSON.stringify(resolve(root, "src/home/homePaneBack.tsx"))};
        export default function SolveRoute(props) {
          React.useEffect(() => { globalThis.__h1.solve.mounts += 1; return () => { globalThis.__h1.solve.unmounts += 1; }; }, []);
          // SolvePage reads the home-pane signal (TeammatesPage's context) to move the teacher's name into the app top bar; there is no back arrow (S5).
          const back = useHomePaneBack();
          return React.createElement("div", { "data-testid": "teacher-pane" }, back && React.createElement("header", { className: "msc-session-header", "data-in-home-pane": "" }), React.createElement("input", { "aria-label": "draft", defaultValue: "" }));
        }`;
    },
  }],
});
const { default: RouteContent } = await vite.ssrLoadModule("/src/app/RouteContent.tsx") as { default: React.ComponentType<{ runtime: unknown }> };
const { HomeCreateRegistryProvider } = await vite.ssrLoadModule("/src/app/homeCreate.tsx") as typeof import("../src/app/homeCreate.tsx");
const { default: ActionMenu } = await vite.ssrLoadModule("/src/ui/ActionMenu.tsx") as typeof import("../src/ui/ActionMenu.tsx");
test.after(async () => { await vite.close(); await rm(cacheDir, { recursive: true, force: true }); });

const member = (id: `mate-${string}`, name: string): TeammateMember => ({
  id, role: "classmate", name, personality: "", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "", aptitude: "middle", gender: "female",
});
const FULL: TeammateRoster = { version: 1, members: [member(LIN, "Lin"), member(MIA, "Mia")], groups: [{ id: GROUP, name: "Weekend", members: [LIN, MIA], teacher: true }] };

function seed(roster: TeammateRoster) {
  window.localStorage.clear();
  bucket.__h1.chats = []; bucket.__h1.solve = { mounts: 0, unmounts: 0 }; bucket.__h1.paid = true;
  saveRoster(OWNER, roster);
}

const seen: string[] = [];
const seenKeys = new Set<string>();
let navigateTo: (to: string | number, options?: Record<string, unknown>) => void = () => {};
function LocationProbe() {
  const location = useLocation();
  seenKeys.add(location.key);
  navigateTo = useNavigate() as unknown as typeof navigateTo;
  seen.push(`${location.pathname}${location.search}${location.hash}`);
  return null;
}

type SolveProps = { conversation: unknown[]; aiBusy: boolean; reviewDueCount: number; reviewChat?: { view: { active: boolean } } };
async function open(url: string, solve: Partial<SolveProps> = {}, runtime: Record<string, unknown> = {}): Promise<Mounted> {
  seen.length = 0;
  const props: SolveProps = { conversation: [], aiBusy: false, reviewDueCount: 0, ...solve };
  const view = await mount(() => React.createElement(MemoryRouter, { initialEntries: [url] },
    React.createElement(LocationProbe), React.createElement(RouteContent, { runtime: { solve: props, ...runtime } })));
  // The conversation list loads after the first paint (its code is a separate chunk).
  for (let attempt = 0; attempt < 600 && !view.container.querySelector(".msc-mates-page"); attempt += 1) {
    await act(async () => { await new Promise(done => window.setTimeout(done, 25)); });
  }
  await view.rerender();
  return view;
}
const titles = (view: Mounted) => view.findAll(".msc-mates-list .msc-mates-row strong").map(row => row.textContent || "");
const teacherPane = (view: Mounted) => view.find(".msc-home-teacher") as HTMLElement;
const clickRow = async (view: Mounted, title: string) => {
  const row = view.findAll(".msc-mates-row").find(item => item.querySelector("strong")?.textContent === title);
  assert.ok(row, `列表里没有「${title}」`);
  await act(async () => { row.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })); });
  await view.rerender();
};

test("主导航只剩 主页 / 书架 / 我的，队友路由隐藏", () => {
  assert.deepEqual(PRIMARY_NAV_ITEMS.map(item => item.tab), ["solve", "notebooks", "mine"]);
  assert.equal(PRIMARY_NAV_ITEMS[0].title, shellCopy.routes.solve);
  assert.equal(shellCopy.routes.solve, getLocale() === "zh" ? "主页" : "Home");
  const teammates = ROUTE_CONFIG.find(route => route.tab === "teammates");
  assert.equal(teammates?.navigation, "hidden");
  assert.equal(teammates?.path, "/teammates");
  assert.equal(ROUTE_CONFIG.find(route => route.tab === "solve")?.path, "/");
});

test("老师在列表第一位，宽屏默认打开老师；手机先显示列表", async () => {
  seed(FULL);
  const view = await open("/");
  try {
    assert.equal(titles(view)[0], teacherName);
    assert.equal(titles(view).includes("Weekend"), true);
    assert.equal(titles(view).includes("Lin"), true);
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, teacherName);
    assert.equal(teacherPane(view).hidden, false);
    assert.equal(view.findAll("[data-testid=teacher-pane]").length, 1);
    assert.equal(view.findAll("[data-testid=mate-chat]").length, 0);
    // 没有进行中的会话：手机先看到列表（CSS 按 data-view 切换）。
    assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "list");
    assert.equal(view.find("h1").textContent, shellCopy.routes.solve);
    // Free 账号也没有任何锁：老师那一行是普通按钮。
    assert.equal(view.find(".msc-home-teacher-row .msc-mates-row").querySelector("svg.lucide-lock-keyhole"), null);
  } finally { view.unmount(); }
});

test("?with=teacher 打开老师（手机直接进对话），不再是第一个群", async () => {
  seed(FULL);
  const view = await open("/?with=teacher");
  try {
    assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "pane");
    assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "teacher");
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, teacherName);
    assert.equal(teacherPane(view).hidden, false);
    assert.equal(view.findAll("[data-testid=mate-chat]").length, 0);
  } finally { view.unmount(); }
});

test("进行中的会话让手机直接进老师对话；老师那行显示最近一条和到期数", async () => {
  seed(FULL);
  const view = await open("/", { conversation: [{ id: "m1", role: "assistant", text: "先说说你卡在哪一步？" }], reviewDueCount: 3 });
  try {
    assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "pane");
    const row = view.find(".msc-home-teacher-row .msc-mates-row");
    assert.match(row.textContent || "", /先说说你卡在哪一步/);
    const badge = row.querySelector(".msc-mates-badge");
    assert.equal(badge?.textContent, "3");
    assert.equal(badge?.getAttribute("aria-label"), homeCopy.dueBadge(3));
  } finally { view.unmount(); }
});

test("没有队友时老师那一行仍在，下面照常是「添加第一位队友」", async () => {
  seed({ version: 1, members: [] });
  const view = await open("/");
  try {
    assert.equal(titles(view)[0], teacherName);
    assert.equal(titles(view).includes("Lin"), false);
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, teacherName);
    // S9: no explanation or big link in the list any more; the heading's small "+" is the entry and the group says "none yet".
    assert.equal(view.find(".msc-mates-new-mate").getAttribute("aria-label"), copy.add);
    assert.equal((view.container.textContent || "").includes(copy.emptyMates), false);
    assert.equal((view.container.textContent || "").includes(copy.needMates), false);
    assert.ok((view.container.textContent || "").includes(copy.noneYet));
  } finally { view.unmount(); }
});

test("切到队友再切回老师：老师对话一直挂着，没有被卸载", async () => {
  seed(FULL);
  const view = await open("/");
  try {
    const mountsBefore = bucket.__h1.solve.mounts, unmountsBefore = bucket.__h1.solve.unmounts;
    const draft = view.find("[data-testid=teacher-pane] input") as HTMLInputElement;
    const paneBefore = view.find("[data-testid=teacher-pane]");

    await clickRow(view, "Lin");
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Lin");
    assert.equal(teacherPane(view).hidden, true, "老师对话只是藏起来");
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-members"), LIN);
    assert.equal(seen.at(-1), `/?with=${LIN}`);

    await clickRow(view, teacherName);
    assert.equal(teacherPane(view).hidden, false);
    assert.equal(view.findAll("[data-testid=mate-chat]").length, 0);
    assert.equal(view.find("[data-testid=teacher-pane]"), paneBefore, "同一个 DOM 节点，没有重建");
    assert.equal(view.find("[data-testid=teacher-pane] input"), draft);
    assert.equal(bucket.__h1.solve.mounts, mountsBefore);
    assert.equal(bucket.__h1.solve.unmounts, unmountsBefore);
    assert.equal(seen.at(-1), "/", "选回老师后地址不再带 ?with=");
  } finally { view.unmount(); }
});

test("审查修复：老师窗格被队友盖住时通知 App（路由仍是 solve），选回老师和离开主页时恢复为可见", async () => {
  seed(FULL);
  const told: boolean[] = [];
  const view = await open("/", {}, { onTeacherVisibleChange: (visible: boolean) => { told.push(visible); } });
  try {
    assert.equal(told.at(-1), true, "一开始老师在屏幕上");
    await clickRow(view, "Lin");
    assert.equal(told.at(-1), false, "打开队友后老师窗格被藏起来");
    await clickRow(view, "Weekend");
    assert.equal(told.at(-1), false, "群聊同样");
    await clickRow(view, teacherName);
    assert.equal(told.at(-1), true, "选回老师");
    await clickRow(view, "Mia");
    assert.equal(told.at(-1), false);
  } finally { view.unmount(); }
  assert.equal(told.at(-1), true, "主页卸载（去了别的页面）后按可见处理，回来时不会卡在隐藏");
});

test("审查修复：手机上停在对话列表时老师窗格不可见，点进老师后恢复；宽屏上列表和窗格同时显示，算可见", async () => {
  const w = window as unknown as { matchMedia?: unknown };
  const original = w.matchMedia;
  const media = (width: number) => (query: string) => ({ matches: /max-width: (\d+)px/.test(query) && width <= Number(query.match(/max-width: (\d+)px/)![1]), media: query, addEventListener() {}, removeEventListener() {} });
  try {
    // Phone and tablet: the list shows first and the selected teacher pane is behind it.
    for (const width of [390, 900, 1023]) {
      w.matchMedia = media(width);
      seed(FULL);
      const told: boolean[] = [];
      const view = await open("/", {}, { onTeacherVisibleChange: (visible: boolean) => { told.push(visible); } });
      try {
        assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "list");
        assert.equal(told.at(-1), false, "手机列表视图：老师不在屏幕上");
        await clickRow(view, teacherName);
        assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "pane");
        assert.equal(told.at(-1), true, "点进老师后恢复");
        assert.equal(view.findAll(".msc-home-pane-back").length, 0, "单栏老师窗格没有返回箭头");
        await menuHome(view);
        assert.equal(told.at(-1), false, "回到列表又不可见");
      } finally { view.unmount(); }
    }
    // Wide screen: the list and the pane are both on screen.
    w.matchMedia = media(1024);
    seed(FULL);
    const wide: boolean[] = [];
    const wideView = await open("/", {}, { onTeacherVisibleChange: (visible: boolean) => { wide.push(visible); } });
    try {
      assert.equal(wideView.find(".msc-mates-page").getAttribute("data-view"), "list");
      assert.equal(wide.at(-1), true);
    } finally { wideView.unmount(); }
  } finally { w.matchMedia = original; }
});

test("审查修复：从队友链接进入主页时，一开始就通知老师窗格不可见", async () => {
  seed(FULL);
  const told: boolean[] = [];
  const view = await open(`/?with=${MIA}`, {}, { onTeacherVisibleChange: (visible: boolean) => { told.push(visible); } });
  try {
    assert.equal(told.at(-1), false);
  } finally { view.unmount(); }
});

test("?with=<队友 id> 直接打开该队友，老师对话藏着但还在", async () => {
  seed(FULL);
  const view = await open(`/?with=${MIA}`);
  try {
    assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "pane");
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Mia");
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-members"), MIA);
    assert.equal(teacherPane(view).hidden, true);
    assert.equal(view.find(".msc-home-page").getAttribute("data-pane"), "other");
  } finally { view.unmount(); }
});

test("/teammates 转到 /，查询串和 hash 原样带上，并打开对应队友", async () => {
  seed(FULL);
  const view = await open(`/teammates?with=${LIN}&utm=1#top`);
  try {
    assert.equal(seen[0], `/teammates?with=${LIN}&utm=1#top`);
    assert.equal(seen.at(-1), `/?with=${LIN}&utm=1#top`);
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Lin");
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-members"), LIN);
  } finally { view.unmount(); }

  seed(FULL);
  const bare = await open("/teammates");
  try {
    assert.equal(seen.at(-1), "/");
    assert.equal(bare.find(".msc-mates-row.is-active strong").textContent, teacherName);
  } finally { bare.unmount(); }
});

test("队友对话开着时开始复习，会把老师带回前面", async () => {
  seed(FULL);
  const solve: SolveProps = { conversation: [], aiBusy: false, reviewDueCount: 0 };
  const url = `/?with=${LIN}`;
  const view = await mount(() => React.createElement(MemoryRouter, { initialEntries: [url] },
    React.createElement(RouteContent, { runtime: { solve } })));
  try {
    for (let attempt = 0; attempt < 600 && !view.container.querySelector(".msc-mates-page"); attempt += 1) {
      await act(async () => { await new Promise(done => window.setTimeout(done, 25)); });
    }
    await view.rerender();
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Lin");
    solve.reviewChat = { view: { active: true } };
    await view.rerender();
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, teacherName);
    assert.equal(teacherPane(view).hidden, false);
  } finally { view.unmount(); }
});

test("队友对话开着时点应用的「主页」（地址回到 /）会回到老师", async () => {
  seed(FULL);
  const view = await open(`/?with=${LIN}`);
  try {
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Lin");
    await act(async () => { navigateTo("/"); });
    await view.rerender();
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, teacherName);
    assert.equal(teacherPane(view).hidden, false);
    assert.equal(view.findAll("[data-testid=mate-chat]").length, 0);
  } finally { view.unmount(); }
});

test("老师那一行的预览：进行中、最近一条、只有图、还没有消息", () => {
  assert.equal(teacherPreview([], false), homeCopy.teacherIdle);
  assert.equal(teacherPreview(undefined, false), homeCopy.teacherIdle);
  assert.equal(teacherPreview([{ role: "assistant", text: "好的。\n\n先看第一步。" }], false), "好的。 先看第一步。");
  assert.equal(teacherPreview([{ role: "assistant", text: "x".repeat(200) }], false).length, 60);
  assert.notEqual(teacherPreview([{ role: "assistant", text: "a" }], true), "a");
});

test("F20 H6：主页根元素带当前窗格的 data-pane；选中非老师窗格时 home.css 藏起顶栏的科目行", async () => {
  const [pageSource, css] = await Promise.all([readFile(pagePath, "utf8"), readFile(resolve(root, "src/home/home.css"), "utf8")]);
  // The home root is the teammates section rendered with `home`; it carries data-pane="teacher" or "other".
  assert.match(pageSource, /msc-home-page[^\n]*data-pane=\{home \? \(pane\.kind === "teacher" \? "teacher" : "other"\) : undefined\}/);
  // The teacher's subject row is hidden in the app header while the home is on a teammate or group.
  assert.match(css, /:root\[data-home-pane="other"\] \.msc-app[^{]*\.msc-header-controls[^{]*\{\s*display:\s*none;\s*\}/);
});

// 主页返回导航（2026-11-02）：手机返回键、页内返回按钮、主导航「主页」三种退回方式。
async function atWidth<T>(width: number, run: () => Promise<T>): Promise<T> {
  const w = window as unknown as { matchMedia?: unknown };
  const original = w.matchMedia;
  w.matchMedia = (query: string) => ({ matches: /max-width: (\d+)px/.test(query) && width <= Number(query.match(/max-width: (\d+)px/)![1]), media: query, addEventListener() {}, removeEventListener() {} });
  try { return await run(); } finally { w.matchMedia = original; }
}
const dataView = (view: Mounted) => view.find(".msc-mates-page").getAttribute("data-view");
const activeTitle = (view: Mounted) => view.find(".msc-mates-row.is-active strong").textContent;
const go = async (view: Mounted, to: string | number, options?: Record<string, unknown>) => { await act(async () => { navigateTo(to, options); }); await view.rerender(); };
// 菜单（☰）→「主页」= AppShell.navigatePrimary → 带 primaryNav 戳的 replace 跳转；每次用新戳，等于网址没变也算一次新点击。
let navStamp = 1000;
const menuHome = (view: Mounted) => go(view, "/", { replace: true, ...primaryNavOptions(++navStamp) });
const clickBack = async (view: Mounted, selector: string) => {
  await act(async () => { (view.find(selector) as HTMLElement).dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })); });
  await view.rerender();
};

test("宽屏菜单重选主页后，同学、群聊和老师之间切换不触发主导航重置", () => atWidth(1024, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    await go(view, "/", { replace: true, ...primaryNavOptions(9) });

    await clickRow(view, "Lin");
    assert.equal(activeTitle(view), "Lin");
    assert.equal(teacherPane(view).hidden, true);
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-members"), LIN);
    assert.equal(seen.at(-1), `/?with=${LIN}`);

    await clickRow(view, "Weekend");
    assert.equal(activeTitle(view), "Weekend");
    assert.equal(teacherPane(view).hidden, true);
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-group"), GROUP);
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-members"), `${LIN},${MIA}`);
    assert.equal(seen.at(-1), `/?with=${GROUP}`);

    await clickRow(view, teacherName);
    assert.equal(activeTitle(view), teacherName);
    assert.equal(teacherPane(view).hidden, false);
    assert.equal(view.findAll("[data-testid=mate-chat]").length, 0);
    assert.equal(seen.at(-1), "/");
  } finally { view.unmount(); }
}));

test("返回键：手机上点进群聊，后退回到列表；前进再打开群聊", () => atWidth(390, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    assert.equal(dataView(view), "list");
    await clickRow(view, "Weekend");
    assert.equal(dataView(view), "pane");
    assert.equal(seen.at(-1), `/?with=${GROUP}`);
    await go(view, -1);
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/");
    assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "teacher", "地址没有参数，窗格回到默认的老师");
    await go(view, 1);
    assert.equal(dataView(view), "pane");
    assert.equal(activeTitle(view), "Weekend");
  } finally { view.unmount(); }
}));

test("返回键：手机上点进老师，后退回到列表；点进同学再换同学只留一条历史", () => atWidth(390, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    await clickRow(view, teacherName);
    assert.equal(dataView(view), "pane");
    await go(view, -1);
    assert.equal(dataView(view), "list");
    // 列表 → Lin（push）→ 页内跳到 Weekend（replace）：一次后退就回到列表。
    await clickRow(view, "Lin");
    await clickRow(view, "Weekend");
    assert.equal(dataView(view), "pane");
    await go(view, -1);
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/");
  } finally { view.unmount(); }
}));

test("返回键：手机上点进联机房间入口，后退回到列表", () => atWidth(390, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    await clickBack(view, ".msc-mates-list .msc-rooms-new");
    assert.equal(dataView(view), "pane");
    await go(view, -1);
    assert.equal(dataView(view), "list");
    // 房间窗格里再换成同学是同级切换（replace）：一次后退仍回到列表。
    await clickBack(view, ".msc-mates-list .msc-rooms-new");
    await clickRow(view, "Lin");
    await go(view, -1);
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/");
  } finally { view.unmount(); }
}));

test("页内返回按钮（队友 / 群聊）：带标记就后退一格，不堆历史；没有标记只显示列表；老师窗格不再有箭头", () => atWidth(390, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    await clickRow(view, "Lin");
    assert.equal(dataView(view), "pane");
    await clickBack(view, ".msc-mates-chat-head .msc-mates-back");
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/", "按钮走 navigate(-1)，地址也回到列表那条");
    await clickRow(view, teacherName);
    assert.equal(view.findAll(".msc-home-pane-back").length, 0, "老师窗格没有返回箭头：回列表靠 ☰ → 主页和手机返回键");
    await menuHome(view);
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/");
  } finally { view.unmount(); }
  // 直接链接进来的那条记录没有标记：按钮只显示列表。
  seed(FULL);
  const direct = await open(`/?with=${LIN}`);
  try {
    assert.equal(dataView(direct), "pane");
    await clickBack(direct, ".msc-mates-chat-head .msc-mates-back");
    assert.equal(dataView(direct), "list");
  } finally { direct.unmount(); }
}));

test("主导航「主页」：在 ?with= 的对话里点主页，清掉参数并回到默认视图（手机列表 / 宽屏老师）", async () => {
  await atWidth(390, async () => {
    seed(FULL);
    const view = await open(`/?with=${LIN}`);
    try {
      assert.equal(dataView(view), "pane");
      await go(view, "/", primaryNavOptions(1));
      assert.equal(seen.at(-1), "/");
      assert.equal(dataView(view), "list");
      assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "teacher");
    } finally { view.unmount(); }
  });
  await atWidth(1280, async () => {
    seed(FULL);
    const view = await open(`/?with=${LIN}`);
    try {
      assert.equal(activeTitle(view), "Lin");
      await go(view, "/", primaryNavOptions(1));
      assert.equal(activeTitle(view), teacherName);
      assert.equal(teacherPane(view).hidden, false);
    } finally { view.unmount(); }
  });
});

test("主导航「主页」：网址没变时重复点（老师窗格里）也回到手机列表", () => atWidth(390, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    await clickRow(view, teacherName);
    assert.equal(dataView(view), "pane");
    await go(view, "/", { replace: true, ...primaryNavOptions(2) });
    assert.equal(seen.at(-1), "/");
    assert.equal(dataView(view), "list");
    await clickRow(view, teacherName);
    await go(view, "/", { replace: true, ...primaryNavOptions(3) });
    assert.equal(dataView(view), "list", "再点一次（网址仍然没变）同样有效");
  } finally { view.unmount(); }
}));

test("平板竖屏（744 / 820）单栏：窗格标题行的返回箭头可点，从抽屉点「主页」回到列表", async () => {
  for (const width of [744, 820]) {
    await atWidth(width, async () => {
      for (const title of ["Weekend", "Lin", teacherName]) {
        seed(FULL);
        const view = await open("/");
        try {
          await clickRow(view, title);
          assert.equal(dataView(view), "pane");
          if (title !== teacherName) {
            // 返回箭头（图标按钮）在单栏里存在且有名字；点它回到列表。
            const arrow = view.find(".msc-mates-chat-head .msc-mates-back.is-icon") as HTMLElement;
            assert.ok(arrow.getAttribute("aria-label"));
            await clickBack(view, ".msc-mates-chat-head .msc-mates-back.is-icon");
            assert.equal(dataView(view), "list");
            await clickRow(view, title);
          }
          // 抽屉里点「主页」= AppShell.navigatePrimary → 带 primaryNav 戳的跳转。
          await go(view, "/", { replace: true, ...primaryNavOptions(width) });
          assert.equal(dataView(view), "list", `${width}px ${title}：列表可见`);
          assert.equal(seen.at(-1), "/");
        } finally { view.unmount(); }
      }
    });
  }
});

test("抽屉里的一级入口都经 navigatePrimary；房间返回用 workspace 的单栏判断", async () => {
  const shell = await readFile(resolve(root, "src/app/AppShell.tsx"), "utf8");
  assert.match(shell, /variant="drawer"[^\n]*onTabChange=\{next=>\{closeDrawer\(\);navigatePrimary\(next\);\}\}/);
  assert.match(shell, /onTabChange\(next, primaryNavOptions\(\)\)/);
  const page = await readFile(resolve(root, "src/teammates/TeammatesPage.tsx"), "utf8");
  assert.match(page, /onBack=\{\(\) => narrow \? backToList\(\) : open\(\{ kind: "rooms" \}\)\}/);
  assert.doesNotMatch(page, /matchMedia\?\.\("\(max-width: 767px\)"\)/);
});

test("返回箭头的断点：CSS 只在两栏宽度隐藏，和 JS 的单栏判断一致", async () => {
  const { HOME_SINGLE_COLUMN_QUERY, PAGE_SINGLE_COLUMN_QUERY } = await import("../src/teammates/paneHistory.ts");
  assert.equal(HOME_SINGLE_COLUMN_QUERY, "(max-width: 1023px)");
  assert.equal(PAGE_SINGLE_COLUMN_QUERY, "(max-width: 767px)");
  const slim = await readFile(resolve(root, "src/app/phoneSlim.css"), "utf8");
  // 每个隐藏 .msc-mates-back.is-icon 的规则：≥768 的必须排除主页，只有 ≥1024 的才能不分页面。
  const hides = [...slim.matchAll(/@media \(min-width: (\d+)px\) \{\s*([^{]*\.msc-mates-back\.is-icon)\s*\{\s*display: none;/g)];
  assert.ok(hides.length >= 2);
  for (const [, min, selector] of hides) {
    if (Number(min) < 1024) assert.match(selector, /:not\(\.msc-home-page\)/, `min-width ${min}px 的隐藏规则必须排除主页（主页到 1023px 都是单栏）`);
  }
  assert.ok(hides.some(([, min]) => min === "1024"));
  // 主页单栏（≤1023）显示返回箭头；/mates（≤767）显示。
  const shell = await readFile(resolve(root, "src/desktop-shell.css"), "utf8");
  assert.match(shell, /@media \(min-width: 768px\) and \(max-width: 1023px\) \{[^@]*\.msc-home-page \.msc-mates-back \{\s*display: inline-flex/);
  assert.match(shell, /\.msc-home-page \.msc-mates-back\.is-icon \{[^}]*width: 44px/);
  const page = await readFile(resolve(root, "src/teammates/teammatesPage.css"), "utf8");
  assert.match(page, /@media \(max-width: 767px\) \{[^@]*\.msc-mates-back \{\s*display: inline-flex/);
});

// S3（2026-11-07）：从抽屉「最近」/ 历史页点旧对话，sessionId 变化时老师窗格要到前台（手机上盖在列表下面也一样）。
type SolveState = SolveProps & { sessionId: string };
const solveState = (sessionId = "", conversation: unknown[] = []): SolveState => ({ conversation, aiBusy: false, reviewDueCount: 0, sessionId });
const setSession = async (view: Mounted, solve: SolveState, sessionId: string) => { solve.sessionId = sessionId; await view.rerender(); };
const someChat = [{ id: "m", role: "assistant", text: "x" }];

test("S3：手机列表上老师没有对话，sessionId 从空变成 id → 老师窗格显示，返回键回到列表", () => atWidth(390, async () => {
  seed(FULL);
  const solve = solveState();
  const view = await open("/", {}, { solve });
  try {
    assert.equal(dataView(view), "list");
    const keys = seenKeys.size;
    await setSession(view, solve, "s-1");
    assert.equal(dataView(view), "pane");
    assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "teacher");
    assert.equal(seenKeys.size, keys + 1, "从列表打开 push 了一条历史记录");
    await go(view, -1);
    assert.equal(dataView(view), "list", "手机返回键回到列表");
  } finally { view.unmount(); }
}));

test("S3：已在老师对话、退回列表后 sessionId 换成另一个 → 老师窗格显示；菜单「主页」回到列表", () => atWidth(390, async () => {
  seed(FULL);
  const solve = solveState("s-1", someChat);
  const view = await open("/", {}, { solve });
  try {
    assert.equal(dataView(view), "pane");
    await menuHome(view);
    assert.equal(dataView(view), "list");
    await setSession(view, solve, "s-2");
    assert.equal(dataView(view), "pane");
    await menuHome(view);
    assert.equal(dataView(view), "list");
  } finally { view.unmount(); }
}));

test("S3：sessionId 变空、id 不变不切换；老师已显示时不额外 push；主导航「主页」回列表不被顶回老师", () => atWidth(390, async () => {
  seed(FULL);
  const solve = solveState("s-1", someChat);
  const view = await open("/", {}, { solve });
  try {
    const keys = seenKeys.size;
    await setSession(view, solve, "s-2");
    assert.equal(dataView(view), "pane");
    assert.equal(seenKeys.size, keys, "老师已在屏幕上：不额外 push");
    await menuHome(view);
    assert.equal(dataView(view), "list");
    await setSession(view, solve, "");
    assert.equal(dataView(view), "list", "点「+」新话题（sessionId 变空）不切");
    await setSession(view, solve, "s-3");
    assert.equal(dataView(view), "pane");
    await go(view, "/", { replace: true, ...primaryNavOptions(5) });
    assert.equal(dataView(view), "list", "主导航回到手机列表，不被新逻辑顶回老师");
    await setSession(view, solve, "s-3");
    assert.equal(dataView(view), "list", "同一个 id 继续也不切");
  } finally { view.unmount(); }
}));

test("S3：宽屏 sessionId 变化不改变布局（老师本来就在屏幕上，不 push）", () => atWidth(1280, async () => {
  seed(FULL);
  const solve = solveState();
  const view = await open("/", {}, { solve });
  try {
    const keys = seenKeys.size;
    await setSession(view, solve, "s-1");
    assert.equal(activeTitle(view), teacherName);
    assert.equal(teacherPane(view).hidden, false);
    assert.equal(seenKeys.size, keys);
  } finally { view.unmount(); }
}));


// 回归：已打开同学时，老师侧 conversation/attention 变真，不得把窗格拽回老师（否则像「点同学没反应」）。
test("回归：宽屏已打开同学时，老师对话从空变成有内容，不得拽回老师", () => atWidth(1280, async () => {
  seed(FULL);
  const props: Record<string, unknown> = { conversation: [], aiBusy: false, reviewDueCount: 0, sessionId: "", silentResumeSessionId: "" };
  const view = await openWithMutableSolve(props);
  try {
    await clickRow(view, "Lin");
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Lin");
    assert.equal(teacherPane(view).hidden, true);
    props.sessionId = "plain"; props.conversation = [{ id: "m1", role: "assistant", text: "老师这边冒出来了" }];
    await view.rerender();
    assert.equal(view.find(".msc-mates-row.is-active strong").textContent, "Lin", "仍停在同学");
    assert.equal(teacherPane(view).hidden, true, "老师窗格继续藏着");
    assert.equal(view.find("[data-testid=mate-chat]").getAttribute("data-members"), LIN);
  } finally { view.unmount(); }
}));

test("回归：手机列表点进同学后，老师对话变有内容，不得拽回老师窗格", () => atWidth(390, async () => {
  seed(FULL);
  const props: Record<string, unknown> = { conversation: [], aiBusy: false, reviewDueCount: 0, sessionId: "", silentResumeSessionId: "" };
  const view = await openWithMutableSolve(props);
  try {
    assert.equal(dataView(view), "list");
    await clickRow(view, "Lin");
    assert.equal(dataView(view), "pane");
    assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "other");
    props.sessionId = "plain"; props.conversation = [{ id: "m1", role: "assistant", text: "老师冒泡" }];
    await view.rerender();
    assert.equal(dataView(view), "pane");
    assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "other", "不得拽回老师");
    assert.match(seen.at(-1) || "", new RegExp(`with=${LIN}`));
  } finally { view.unmount(); }
}));

// C2（T4）：打开 App 静默接上今天的对话，不能把停在对话列表的手机用户顶进老师窗格（S3）。
async function openWithMutableSolve(props: Record<string, unknown>): Promise<Mounted> {
  seen.length = 0;
  const view = await mount(() => React.createElement(MemoryRouter, { initialEntries: ["/"] },
    React.createElement(LocationProbe), React.createElement(RouteContent, { runtime: { solve: { ...props }, onTeacherVisibleChange: undefined } })));
  for (let attempt = 0; attempt < 600 && !view.container.querySelector(".msc-mates-page"); attempt += 1) {
    await act(async () => { await new Promise(done => window.setTimeout(done, 25)); });
  }
  await view.rerender();
  return view;
}

test("C2：静默接上的对话不把手机上停在列表的人顶进老师窗格；普通地打开另一段对话仍然会", () => atWidth(390, async () => {
  seed(FULL);
  const props: Record<string, unknown> = { conversation: [], aiBusy: false, reviewDueCount: 0, sessionId: "", silentResumeSessionId: "" };
  const view = await openWithMutableSolve(props);
  try {
    assert.equal(dataView(view), "list");
    // 对照：没有静默标记时，对话冒出来 = 学生打开了一段对话，窗格被带到前台。
    props.sessionId = "plain"; props.conversation = [{ id: "m1", role: "assistant", text: "你好" }];
    await view.rerender();
    assert.equal(dataView(view), "pane", "对照组：普通地打开会进老师窗格");
  } finally { view.unmount(); }

  seed(FULL);
  const silentProps: Record<string, unknown> = { conversation: [], aiBusy: false, reviewDueCount: 0, sessionId: "", silentResumeSessionId: "today" };
  const silentView = await openWithMutableSolve(silentProps);
  try {
    assert.equal(dataView(silentView), "list");
    silentProps.sessionId = "today"; silentProps.conversation = [{ id: "m1", role: "assistant", text: "接着上次的对话" }];
    await silentView.rerender();
    assert.equal(dataView(silentView), "list", "手机仍停在对话列表");
    assert.equal(seen.at(-1), "/", "没有 push 历史记录");
    assert.match(silentView.find(".msc-home-teacher-row .msc-mates-row").textContent || "", /接着上次的对话/, "老师那一行预览照样显示");
    // 标记一旦让位（打开了另一段），照常带到前台。
    silentProps.silentResumeSessionId = ""; silentProps.sessionId = "other";
    await silentView.rerender();
    assert.equal(dataView(silentView), "pane");
    // 手机返回键仍回到列表。
    await go(silentView, -1);
    assert.equal(dataView(silentView), "list");
  } finally { silentView.unmount(); }
}));


// S5（2026-11-07）：单栏老师窗格没有返回箭头，三种退回方式：手机返回键、菜单「主页」、重复点「主页」。
test("S5：390 宽打开老师：窗格里没有返回箭头；☰ → 主页 回列表；手机返回键（navigate(-1)）回列表", () => atWidth(390, async () => {
  seed(FULL);
  const view = await open("/");
  try {
    assert.equal(dataView(view), "list");
    const keys = seenKeys.size;
    await clickRow(view, teacherName);
    assert.equal(dataView(view), "pane");
    assert.equal(view.find(".msc-mates-page").getAttribute("data-pane"), "teacher");
    assert.equal(seenKeys.size, keys + 1, "点进老师 push 了一条历史记录");
    assert.ok(view.find("[data-in-home-pane]"), "SolvePage 拿得到「在主页老师窗格」的信号（顶栏插槽靠它）");
    assert.equal(view.findAll(".msc-home-pane-back").length, 0, "单栏不渲染返回箭头");
    // ☰ → 主页
    await menuHome(view);
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/");
    // 再进老师，手机返回键。
    await clickRow(view, teacherName);
    assert.equal(dataView(view), "pane");
    await go(view, -1);
    assert.equal(dataView(view), "list");
    assert.equal(seen.at(-1), "/");
    // 在老师窗格里重复点「主页」（网址没变）同样有效。
    await clickRow(view, teacherName);
    await menuHome(view);
    assert.equal(dataView(view), "list");
    await clickRow(view, teacherName);
    await menuHome(view);
    assert.equal(dataView(view), "list", "再点一次同样有效");
  } finally { view.unmount(); }
}));

// S9：应用顶栏的「+」。主页 + （宽屏 或 手机列表视图）= 创建菜单；手机老师窗格里照旧换个话题。
// 这里的探针和 AppShell 做同样的事：TeammatesPage 把菜单登记进来，探针据 menuActive 选「菜单」还是「换个话题」按钮。
type Registered = { menuActive: boolean; items: readonly { id: string; label: unknown; onSelect: () => void }[] } | null;
let registered: Registered = null;
function PlusProbe() {
  const [create, setCreate] = React.useState<Registered>(null);
  registered = create;
  return React.createElement(HomeCreateRegistryProvider, { value: (next: unknown) => setCreate(next as Registered) },
    create?.menuActive
      ? React.createElement(ActionMenu, { triggerClassName: "msc-mobile-new", triggerAriaLabel: shellCopy.createMenu, menuAriaLabel: shellCopy.createMenu, items: create.items as never })
      : React.createElement("button", { type: "button", className: "msc-mobile-new", "aria-label": shellCopy.newProblem }),
    React.createElement(RouteContent, { runtime: { solve: { conversation: [], aiBusy: false, reviewDueCount: 0 } } }));
}
async function openWithPlus(url: string): Promise<Mounted> {
  seen.length = 0;
  const view = await mount(() => React.createElement(MemoryRouter, { initialEntries: [url] }, React.createElement(LocationProbe), React.createElement(PlusProbe)));
  for (let attempt = 0; attempt < 600 && !view.container.querySelector(".msc-mates-page"); attempt += 1) {
    await act(async () => { await new Promise(done => window.setTimeout(done, 25)); });
  }
  await view.rerender();
  return view;
}
const click = async (view: Mounted, element: Element | null) => {
  assert.ok(element, "找不到要点的元素");
  await act(async () => { element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })); });
  await view.rerender();
};
const plus = (view: Mounted) => view.find(".msc-mobile-new");
const menuItems = () => Array.from(window.document.querySelectorAll<HTMLElement>(".msc-action-menu [role=menuitem]"));

test("S9：宽屏「+」是创建菜单（添加队友 / 新建群聊 / 新建或加入房间），选「添加队友」打开添加窗格", async () => {
  seed(FULL);
  const view = await openWithPlus("/");
  try {
    assert.equal(plus(view).getAttribute("aria-label"), shellCopy.createMenu);
    await click(view, plus(view));
    assert.deepEqual(menuItems().map(item => item.textContent), [copy.add, copy.newGroup, multiplayerCopy.newRoomJoin]);
    await click(view, menuItems()[0]);
    assert.ok(view.find("#mates-add-title"), "添加队友窗格已打开");
    assert.equal(view.find("#mates-add-title").textContent, copy.add);
  } finally { view.unmount(); }
});

test("S9：手机列表视图「+」也是创建菜单；选后 push 一条历史，返回键回到列表", () => atWidth(390, async () => {
  seed(FULL);
  const view = await openWithPlus("/");
  try {
    assert.equal(dataView(view), "list");
    assert.equal(plus(view).getAttribute("aria-label"), shellCopy.createMenu);
    await click(view, plus(view));
    await click(view, menuItems()[1]);
    assert.equal(dataView(view), "pane");
    assert.ok(view.find("#mates-group-title"), "新建群聊窗格已打开");
    // 一次后退就回到列表，说明窗格是 push 进来的（不是 replace）。
    await go(view, -1);
    assert.equal(dataView(view), "list");
    // 房间入口同理。
    await click(view, plus(view));
    await click(view, menuItems()[2]);
    assert.equal(dataView(view), "pane");
    await go(view, -1);
    assert.equal(dataView(view), "list");
  } finally { view.unmount(); }
}));

test("S9：手机老师窗格里「+」仍是换个话题，不是创建菜单", () => atWidth(390, async () => {
  seed(FULL);
  const view = await openWithPlus("/?with=teacher");
  try {
    assert.equal(dataView(view), "pane");
    assert.equal(plus(view).getAttribute("aria-label"), shellCopy.newProblem);
    assert.equal(registered?.menuActive, false);
    await menuHome(view);
    assert.equal(plus(view).getAttribute("aria-label"), shellCopy.createMenu, "回到列表后又是创建菜单");
  } finally { view.unmount(); }
}));

test("S9：左栏没有说明文字和大链接，只有分组标题和右侧小「+」", async () => {
  seed({ version: 1, members: [] });
  const view = await open("/");
  try {
    const text = view.container.textContent || "";
    for (const gone of [copy.needMates, copy.emptyMates, copy.groupsLocked, copy.moreMatesLocked, copy.addFirst, multiplayerCopy.noRooms]) assert.equal(text.includes(gone), false, gone);
    assert.equal(view.findAll(".msc-mates-list .msc-mates-section-add").length, 3);
    assert.deepEqual(view.findAll(".msc-mates-list .msc-mates-section-add").map(button => button.getAttribute("aria-label")), [copy.newGroup, copy.add, multiplayerCopy.newRoomJoin]);
    assert.equal(view.findAll(".msc-mates-list .msc-btn").length, 0, "列表里没有大按钮");
  } finally { view.unmount(); }
});

test("S9：Free 账号已有一位队友，点添加才弹出限制说明；群聊也一样", async () => {
  seed({ version: 1, members: [member(LIN, "Lin")] });
  bucket.__h1.paid = false;
  const view = await openWithPlus("/");
  try {
    assert.equal(window.document.querySelector(".msc-mates-limit"), null, "平时没有限制说明");
    assert.equal((view.container.textContent || "").includes(copy.moreMatesLocked), false);
    await click(view, plus(view));
    await click(view, menuItems()[0]);
    assert.equal(window.document.querySelector(".msc-mates-limit p")?.textContent, copy.moreMatesLocked);
    assert.equal(view.findAll("#mates-add-title").length, 0, "没有打开添加窗格");
    await click(view, window.document.querySelector(".msc-mates-limit .msc-btn-text"));
    await click(view, view.find(".msc-mates-list .msc-mates-new-group"));
    assert.equal(window.document.querySelector(".msc-mates-limit p")?.textContent, copy.groupsLocked);
  } finally { view.unmount(); }
});

test("S9：老师的「…」菜单里有换个话题，宽屏老师窗格不渲染「退出」（源码约束）", async () => {
  const solve = await readFile(resolve(root, "src/solve/SolvePage.tsx"), "utf8");
  assert.match(solve, /data-session-menu-action="new-topic"/);
  assert.match(solve, /role="menuitem"[\s\S]*?className="msc-action-menu-item"[\s\S]*?data-session-menu-action="new-topic"/);
  assert.match(solve, /bubbleView && newTopic/);
  assert.match(solve, /sessionActive && !bubbleView && \(/);
  const css = await readFile(resolve(root, "src/home/home.css"), "utf8");
  assert.match(css, /\.msc-solve-page\.is-active > \.msc-session-header \{ min-height: 40px; max-height: 48px; \}/);
});

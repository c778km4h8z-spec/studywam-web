import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryRouter } from "react-router-dom";
import { window, mount, type Mounted } from "./support-dom.ts";
import { defaultTeacherProfile } from "../shared/botProfiles.ts";
import { pairOf, pairTarget, type TeammateMember, type TeammateRoster } from "../shared/teammateRoster.ts";
import { getLocale } from "../src/i18n/locale.ts";
import { teammatesPageCopy as copy } from "../src/copy/teammatesPage.ts";
import { saveRoster } from "../src/teammates/rosterStorage.ts";

Object.defineProperty(globalThis, "localStorage", { configurable: true, value: window.localStorage });
Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
window.confirm = () => true;
const fetchOk = async () => new Response(JSON.stringify({ rooms: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
globalThis.fetch = fetchOk as typeof fetch;

const OWNER = "u8-owner";
const LIN = "mate-0000a001" as const;
const MIA = "mate-0000a002" as const;
const GROUP = "grp-0000a0a1" as const;
const teacherName = defaultTeacherProfile(getLocale()).name;
const root = fileURLToPath(new URL("../", import.meta.url));

type ChatRecord = { groupId: string; teacher: boolean; memberIds: string[]; readOnly: boolean };
type Bucket = {
  auth: { user: { id: string; user_metadata: Record<string, unknown> }; accessToken: string; refreshSession: () => Promise<null> };
  chats: ChatRecord[];
  reads: string[];
  ensures: string[];
  deletes: string[];
  read: (ownerId: string, target: string) => Promise<{ messages: { text: string }[] } | null>;
  ensure: (ownerId: string, target: string) => Promise<{ sessionId: string; room: null }>;
  del: (ownerId: string, target: string) => Promise<void>;
};
const bucket = globalThis as typeof globalThis & { __u8: Bucket };
bucket.__u8 = {
  auth: { user: { id: OWNER, user_metadata: {} }, accessToken: "token", refreshSession: async () => null },
  chats: [], reads: [], ensures: [], deletes: [],
  read: async (_ownerId, target) => {
    bucket.__u8.reads.push(target);
    if (target === "teacher") return { messages: [{ text: "stored-teacher-chat" }] };
    if (pairOf(target)) return { messages: [{ text: "private note" }] };
    return null;
  },
  ensure: async (_ownerId, target) => { bucket.__u8.ensures.push(target); return { sessionId: "session", room: null }; },
  del: async (_ownerId, target) => { bucket.__u8.deletes.push(target); },
};

const pagePath = resolve(root, "src/teammates/TeammatesPage.tsx");
const cacheDir = await mkdtemp(resolve(tmpdir(), "studywam-u8-"));
const vite = await createServer({
  root, configFile: false, envFile: false, cacheDir,
  server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  optimizeDeps: { noDiscovery: true, include: [] },
  define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": '""' },
  plugins: [react(), {
    name: "u8-teammates-page",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer !== pagePath || !source.startsWith(".")) return;
      const from = resolve(dirname(importer), source);
      if (from.endsWith(`${sep}TeammateChat.tsx`)) return "\0u8-chat";
      if (from.endsWith(`${sep}teammateConversation.ts`)) return "\0u8-conversation";
      if (from.endsWith(`${sep}AuthContext.tsx`)) return "\0u8-auth";
      if (from.endsWith(`${sep}useTeammateGroupsAllowed.ts`)) return "\0u8-groups";
      if (from.endsWith(`${sep}serverRound.ts`)) return "\0u8-rounds";
    },
    load(id) {
      if (id === "\0u8-chat") return `
        import React from "react";
        export default function TeammateChat(props) {
          globalThis.__u8.chats.push({ groupId: props.groupId || "", teacher: Boolean(props.teacher), memberIds: (props.members || []).map(member => member.id), readOnly: Boolean(props.readOnly) });
          return React.createElement("div", { "data-testid": "mate-chat", "data-group": props.groupId || "", "data-teacher": props.teacher ? "1" : "0", "data-readonly": props.readOnly ? "1" : "0" });
        }`;
      if (id === "\0u8-conversation") return `
        export * from ${JSON.stringify(resolve(root, "src/teammates/teammateConversation.ts"))};
        export const readTeammateConversation = (...args) => globalThis.__u8.read(...args);
        export const ensureTeammateConversation = (...args) => globalThis.__u8.ensure(...args);
        export const deleteTeammateConversation = (...args) => globalThis.__u8.del(...args);`;
      if (id === "\0u8-auth") return `export function useAuth() { return globalThis.__u8.auth; }`;
      if (id === "\0u8-groups") return `export function useTeammateGroupsAllowed() { return true; }`;
      if (id === "\0u8-rounds") return `export async function syncServerRounds() {}`;
    },
  }],
});
const { default: TeammatesPage } = await vite.ssrLoadModule(pagePath) as { default: React.ComponentType };
test.after(async () => { await vite.close(); await rm(cacheDir, { recursive: true, force: true }); });

const member = (id: `mate-${string}`, name: string): TeammateMember => ({
  id, role: "classmate", name, personality: "", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "", aptitude: "middle", gender: "female",
});
function seed(roster: TeammateRoster) {
  window.localStorage.clear();
  bucket.__u8.chats = []; bucket.__u8.reads = []; bucket.__u8.ensures = []; bucket.__u8.deletes = [];
  saveRoster(OWNER, roster);
}
async function open(search = ""): Promise<Mounted> {
  return mount(() => React.createElement(MemoryRouter, { initialEntries: [`/teammates${search}`] }, React.createElement(TeammatesPage)));
}
const titles = (view: Mounted) => view.findAll(".msc-mates-list .msc-mates-row strong").map(row => row.textContent || "");
const pill = (view: Mounted) => view.find(".msc-mates-pill strong").textContent;

test("an empty roster shows the empty state and does not list or delete the teacher chat", async () => {
  seed({ version: 1, members: [] });
  const view = await open("?with=teacher");
  try {
    assert.equal(view.find(".msc-mates-page").getAttribute("data-view"), "list");
    assert.equal(titles(view).includes(teacherName), false);
    assert.equal(view.container.textContent?.includes("stored-teacher-chat"), false);
    assert.ok((view.container.textContent || "").includes(copy.emptyMates));
    assert.equal(view.find(".msc-mates-new-mate").getAttribute("aria-label"), copy.add);
    assert.equal(bucket.__u8.deletes.includes("teacher"), false);
    assert.equal(bucket.__u8.ensures.includes("teacher"), false);
    assert.ok(bucket.__u8.reads.includes("teacher"), "The stored teacher chat is still read");
  } finally { view.unmount(); }
});

test("the page opens the first group, and ?with=teacher does the same", async () => {
  const roster: TeammateRoster = { version: 1, members: [member(LIN, "Lin"), member(MIA, "Mia")], groups: [{ id: GROUP, name: "Weekend", members: [LIN, MIA], teacher: true }] };
  seed(roster);
  const plain = await open();
  try {
    assert.equal(titles(plain).includes(teacherName), false);
    assert.equal(plain.find(".msc-mates-row.is-active strong").textContent, "Weekend");
    assert.equal(pill(plain), "Weekend");
    assert.equal(plain.find("[data-testid=mate-chat]").getAttribute("data-teacher"), "1");
    assert.equal(plain.find("[data-testid=mate-chat]").getAttribute("data-group"), GROUP);
    assert.ok((plain.container.textContent || "").includes(copy.groupMeta(2, true)));
    assert.ok(titles(plain).includes(`Lin ↔ ${teacherName}`) || titles(plain).includes(`${teacherName} ↔ Lin`), titles(plain).join(" | "));
    assert.match(plain.container.textContent || "", /private note/);
  } finally { plain.unmount(); }

  seed(roster);
  const teacherLink = await open("?with=teacher");
  try {
    assert.equal(teacherLink.find(".msc-mates-page").getAttribute("data-view"), "pane");
    assert.equal(pill(teacherLink), "Weekend");
    assert.equal(titles(teacherLink).includes(teacherName), false);
    assert.equal(bucket.__u8.ensures.includes("teacher"), false);
  } finally { teacherLink.unmount(); }

  seed(roster);
  const mia = await open(`?with=${MIA}`);
  try {
    assert.equal(pill(mia), "Mia");
    assert.equal(mia.find("[data-testid=mate-chat]").getAttribute("data-teacher"), "0");
  } finally { mia.unmount(); }
});

test("a private teacher conversation still opens, and a new group can still include the teacher", async () => {
  const roster: TeammateRoster = { version: 1, members: [member(LIN, "Lin"), member(MIA, "Mia")], groups: [{ id: GROUP, name: "Weekend", members: [LIN, MIA], teacher: false }] };
  seed(roster);
  const view = await open();
  try {
    const pairRow = view.findAll(".msc-mates-row").find(row => (row.textContent || "").includes(teacherName) && (row.textContent || "").includes("private note"));
    assert.ok(pairRow, "The teacher duo stays in the list");
    await act(async () => { pairRow.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })); });
    await view.rerender();
    const opened = bucket.__u8.chats.at(-1);
    assert.equal(opened?.readOnly, true);
    assert.equal(opened?.teacher, true);
    assert.equal(pairOf(pairTarget(LIN, "teacher"))?.includes("teacher"), true);
    await view.click(".msc-mates-new-group");
    const box = view.find("#mate-group-teacher") as HTMLInputElement;
    assert.equal(box.type, "checkbox");
    assert.ok((view.find(".msc-mates-with-teacher").textContent || "").includes(copy.withTeacher));
    await view.click(".msc-mates-group-form button[type=button]");
    assert.equal(pill(view), "Weekend");
  } finally { view.unmount(); }
});

test("removing the last teammate shows the empty state and keeps the stored teacher chat", async () => {
  seed({ version: 1, members: [member(LIN, "Lin")] });
  const view = await open();
  try {
    assert.equal(pill(view), "Lin");
    await view.click(".msc-mates-edit");
    await view.click(".msc-mates-remove");
    assert.equal(titles(view).includes(teacherName), false);
    assert.equal(view.findAll(".msc-mates-pill").length, 0);
    assert.ok((view.container.textContent || "").includes(copy.emptyMates));
    assert.equal(view.find(".msc-mates-new-mate").getAttribute("aria-label"), copy.add);
    assert.equal(bucket.__u8.deletes.includes("teacher"), false);
    assert.ok(bucket.__u8.deletes.includes(LIN));
  } finally { view.unmount(); }
});

test("the page no longer links the list to the teacher chat, and the other teacher paths stay", () => {
  const page = readFileSync(new URL("../src/teammates/TeammatesPage.tsx", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../src/teammates/TeammateChat.tsx", import.meta.url), "utf8");
  const stored = readFileSync(new URL("../src/teammates/teammateConversation.ts", import.meta.url), "utf8");
  assert.doesNotMatch(page, /target: "teacher"/);
  assert.match(page, /teacher=\{teacher\}/);
  assert.match(page, /#teacher/);
  assert.match(chat, /askTeacher/);
  assert.match(stored, /\["teacher"/);
});

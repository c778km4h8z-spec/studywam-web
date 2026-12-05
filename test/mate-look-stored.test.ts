import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HAIR_BY_GENDER, MATE_LOOK_CHOICES, cleanMateLooks, mateLook, randomMateLook, resolveMateLook, stepMateLook, validMateLook, validMateLooks, type MateLook } from "../shared/mateLook.ts";
import { addRosterMember, emptyRoster, memberLook, removeRosterMember, validTeammateRoster } from "../shared/teammateRoster.ts";
import { validateTeammatesDocument } from "../shared/teammatesCloud.ts";
import { createServer } from "vite";

// The components are .tsx, so they load through vite's SSR loader (one instance of every module).
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const SpeakerBadge = (await vite.ssrLoadModule("/src/teammates/SpeakerBadge.tsx")).default;
const MateLookPicker = (await vite.ssrLoadModule("/src/teammates/MateLookPicker.tsx")).default;
const { setStoredLooks } = await vite.ssrLoadModule("/src/teammates/storedLooks.ts");
const { mateLookCopy } = await vite.ssrLoadModule("/src/copy/mateLook.ts");
test.after(() => vite.close());

const girlLook: MateLook = { face: 1, hair: 6, eyes: 2, mouth: 1, extra: 4 };
const boyLook: MateLook = { face: 2, hair: 3, eyes: 1, mouth: 0, extra: 5 };

test("validation: legal, out of range, wrong hair for the gender, missing parts, extra keys", () => {
  assert.ok(validMateLook(girlLook, "female"));
  assert.ok(validMateLook(boyLook, "male"));
  assert.equal(validMateLook({ ...girlLook, face: MATE_LOOK_CHOICES.face }, "female"), false);
  assert.equal(validMateLook({ ...girlLook, extra: -1 }, "female"), false);
  assert.equal(validMateLook({ ...girlLook, eyes: 1.5 }, "female"), false);
  assert.equal(validMateLook(girlLook, "male"), false, "hair 6 is a girls' style");
  assert.equal(validMateLook({ face: 0, hair: 0, eyes: 0, mouth: 0 }, "male"), false);
  assert.equal(validMateLook({ ...boyLook, more: 1 }, "male"), false);
  assert.equal(validMateLook(null, "male"), false);
  assert.equal(validMateLook([1, 2, 3, 4, 5], "male"), false);
});

test("looks live outside the roster: members never carry one, and memberLook merges by id (generated when none, hair fitted to gender)", () => {
  const roster = addRosterMember(addRosterMember(emptyRoster(), "Mia", "top", "female"), "Kai", "top", "male");
  const [mia, kai] = roster.members;
  assert.ok(validTeammateRoster(roster));
  assert.ok(!JSON.stringify(roster).includes("look"), "the roster is exactly the old format");
  assert.deepEqual(memberLook(mia), mateLook(mia.id, "female"), "no look picked: generated from the id");
  assert.deepEqual(memberLook(mia, { [mia.id]: girlLook }), girlLook);
  assert.equal(memberLook(kai, { [kai.id]: girlLook }).hair, mateLook(kai.id, "male").hair, "a hair of the other gender is swapped for the generated one");
  assert.deepEqual(memberLook(kai, { [mia.id]: girlLook }), mateLook(kai.id, "male"), "another member's look is not used");
  assert.ok(validTeammateRoster(removeRosterMember(roster, mia.id)));
});

test("the looks map: valid ids and looks only; clean() keeps usable entries of current teammates", () => {
  assert.ok(validMateLooks({ "mate-0a1b2c3d": girlLook, "mate-0a1b2c3e": boyLook }));
  assert.equal(validMateLooks({ "mate-0a1b2c3d": { ...girlLook, face: 9 } }), false);
  assert.equal(validMateLooks({ nope: girlLook }), false);
  assert.equal(validMateLooks([]), false);
  assert.deepEqual(cleanMateLooks({ "mate-0a1b2c3d": girlLook, "mate-0a1b2c3e": boyLook, "mate-0a1b2c3f": { face: 99 } }, ["mate-0a1b2c3d", "mate-0a1b2c3f"]), { "mate-0a1b2c3d": girlLook });
  assert.deepEqual(cleanMateLooks("junk", ["mate-0a1b2c3d"]), {});
});

test("steps wrap round; hair only cycles through the gender's styles; random is always legal", () => {
  let look = mateLook("mate-00000001", "female");
  const seen = new Set<number>();
  for (let n = 0; n < 8; n++) { look = stepMateLook(look, "hair", 1, "female"); seen.add(look.hair); }
  assert.deepEqual([...seen].sort(), [...HAIR_BY_GENDER.female].sort());
  assert.equal(stepMateLook({ ...look, face: 0 }, "face", -1, "female").face, MATE_LOOK_CHOICES.face - 1);
  assert.equal(stepMateLook({ ...look, extra: MATE_LOOK_CHOICES.extra - 1 }, "extra", 1, "female").extra, 0);
  for (let n = 0; n < 200; n++) for (const gender of ["male", "female"] as const) assert.ok(validMateLook(randomMateLook(gender, () => (n * 37 + 11) % 256), gender));
});

test("avatars draw the stored look; the teacher and members without one are unchanged", () => {
  const roster = addRosterMember(addRosterMember(emptyRoster(), "Mia", "top", "female"), "Kai", "top", "male");
  const [mia, kai] = roster.members;
  setStoredLooks({ [mia.id]: girlLook });
  const draw = (id: string, gender: "male" | "female", look?: MateLook) => renderToStaticMarkup(React.createElement(SpeakerBadge, { id, name: "x", gender, look }));
  assert.equal(draw(mia.id, "female"), draw(mia.id, "female", girlLook), "the stored look is what is drawn");
  assert.notEqual(draw(mia.id, "female"), draw(mia.id, "female", mateLook(mia.id, "female")));
  assert.equal(draw(kai.id, "male"), draw(kai.id, "male", mateLook(kai.id, "male")), "no stored look means the generated one");
  assert.equal(draw("teacher", "male"), draw("teacher", "male", girlLook), "the teacher never changes");
});

test("the picker has one labelled step pair per part (aria-labels from copy), a random button and a preview", () => {
  const html = renderToStaticMarkup(React.createElement(MateLookPicker, { look: girlLook, gender: "female", name: "Mia", onChange: () => {} }));
  for (const part of ["face", "hair", "eyes", "mouth", "extra"] as const) {
    assert.ok(html.includes(`aria-label="${mateLookCopy.previous(mateLookCopy[part])}"`), part);
    assert.ok(html.includes(`aria-label="${mateLookCopy.next(mateLookCopy[part])}"`), part);
  }
  assert.ok(html.includes(mateLookCopy.random));
  assert.match(html, /<svg/);
});

test("the picker's buttons call onChange with the stepped / random look", () => {
  const seen: MateLook[] = [];
  const tree = MateLookPicker({ look: girlLook, gender: "female", name: "Mia", onChange: (look: MateLook) => seen.push(look) }) as React.ReactElement;
  const buttons: any[] = [];
  const walk = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === "button") buttons.push(node);
    walk(node.props?.children);
  };
  walk(tree);
  const find = (part: string, step: string) => buttons.find(b => b.props["data-part"] === part && b.props["data-step"] === step);
  find("face", "next").props.onClick();
  find("hair", "previous").props.onClick();
  buttons.find(b => b.props["aria-label"] === mateLookCopy.randomLabel).props.onClick();
  assert.deepEqual(seen[0], { ...girlLook, face: 2 });
  assert.ok(validMateLook(seen[1], "female"));
  assert.notEqual(seen[1].hair, girlLook.hair);
  assert.ok(validMateLook(seen[2], "female"));
});

test("the member editor shows the picker", () => {
  const roster = addRosterMember(emptyRoster(), "Mia", "top", "female");
  setStoredLooks({ [roster.members[0].id]: girlLook });
  return vite.ssrLoadModule("/src/teammates/TeammateMemberEditor.tsx").then(({ default: Editor }) => {
    const html = renderToStaticMarkup(React.createElement(Editor, { member: roster.members[0], ownerId: "user-1", onSave() {}, onForget() {}, onRemove() {}, onCancel() {} }));
    assert.ok(html.includes(`aria-label="${mateLookCopy.next(mateLookCopy.hair)}"`));
    assert.ok(html.includes(mateLookCopy.random));
  });
});

test("local storage: picked looks are per account under their own key, saved by id, pruned when a teammate is removed, and read back", async () => {
  const store = new Map<string, string>();
  const events: string[] = [];
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); }, key: (n: number) => [...store.keys()][n] ?? null, get length() { return store.size; } };
  Object.assign(globalThis, { localStorage, window: Object.assign(new EventTarget(), { localStorage }) });
  const storage = await vite.ssrLoadModule("/src/teammates/rosterStorage.ts");
  (globalThis as any).window.addEventListener("studywam:teammates-roster-changed", () => events.push("changed"));
  const owner = "user-1", other = "user-2";
  let roster = addRosterMember(addRosterMember(emptyRoster(), "Mia", "top", "female"), "Kai", "top", "male");
  storage.saveRoster(owner, roster);
  const [mia, kai] = roster.members;
  storage.saveMateLook(mia.id, girlLook, owner);
  storage.saveMateLook(kai.id, boyLook, owner);
  assert.deepEqual(storage.readMateLooks(owner).looks, { [mia.id]: girlLook, [kai.id]: boyLook });
  assert.deepEqual(storage.readMateLooks(other).looks, {}, "another account sees none");
  assert.ok(events.length >= 3, "changes notify the roster hook so avatars redraw");
  const rosterKey = [...store.keys()].find(k => k.includes("teammates-roster"))!;
  assert.ok(!store.get(rosterKey)!.includes("look"), "the stored roster has no look");
  const looksKey = [...store.keys()].find(k => k.includes("teammate-looks-v1"))!;
  assert.ok(looksKey);
  roster = removeRosterMember(storage.readRoster(owner), kai.id);
  storage.saveRoster(owner, roster);
  assert.deepEqual(Object.keys(storage.readMateLooks(owner).looks), [mia.id], "a removed teammate's look is cleared");
  store.set(looksKey, "{not json");
  assert.deepEqual(storage.readMateLooks(owner).looks, {}, "an unreadable store just means no picked looks");
});

test("the cloud looks document accepts valid looks and rejects an invalid one or extra fields", () => {
  const doc = (looks: unknown, extra: object = {}) => ({ kind: "teammates-looks", schemaVersion: 1, looks, looksUpdatedAt: null, ...extra });
  validateTeammatesDocument("tm:looks", doc({ "mate-0a1b2c3d": girlLook }));
  assert.throws(() => validateTeammatesDocument("tm:looks", doc({ "mate-0a1b2c3d": { ...girlLook, hair: 99 } })), /invalid_teammates_document/);
  assert.throws(() => validateTeammatesDocument("tm:looks", doc({}, { more: 1 })), /invalid_teammates_document/);
  assert.throws(() => validateTeammatesDocument("tm:roster", doc({})), /invalid_teammates_document/);
});

test("adding: the face picked in the form is the new teammate's face, per account; the gender switch fixes the hair; ownerId is explicit", async () => {
  const store = new Map<string, string>();
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); }, key: (n: number) => [...store.keys()][n] ?? null, get length() { return store.size; } };
  Object.assign(globalThis, { localStorage, window: Object.assign(new EventTarget(), { localStorage }) });
  const storage = await vite.ssrLoadModule("/src/teammates/rosterStorage.ts");
  const a = storage.addTeammateWithLook("user-a", "Mia", "female", girlLook);
  const b = storage.addTeammateWithLook("user-b", "Kai", "male", boyLook);
  assert.deepEqual(storage.readMateLooks("user-a").looks, { [a.member.id]: girlLook }, "account A has only its own teammate's face");
  assert.deepEqual(storage.readMateLooks("user-b").looks, { [b.member.id]: boyLook }, "account B is not mixed with A");
  assert.deepEqual(memberLook(a.member, storage.readMateLooks("user-a").looks), girlLook);
  assert.ok(!JSON.stringify(storage.readRoster("user-a")).includes('"look"'), "the roster format is unchanged");
  // Switching gender in the form: a girls' hair is replaced by one this gender draws, the other parts stay.
  const switched = resolveMateLook("mate-00000000", "male", girlLook);
  assert.ok(validMateLook(switched, "male"));
  assert.deepEqual({ ...switched, hair: 0 }, { ...girlLook, hair: 0 });
});

test("the add form renders the look picker", async () => {
  const { AddTeammate } = await vite.ssrLoadModule("/src/teammates/TeammatesPage.tsx");
  const html = renderToStaticMarkup(React.createElement(AddTeammate, { first: true, disabled: false, onAdd() {} }));
  assert.ok(html.includes(`aria-label="${mateLookCopy.next(mateLookCopy.hair)}"`));
  assert.ok(html.includes(mateLookCopy.random));
});

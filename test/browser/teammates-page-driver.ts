/** Home's teammate list: groups can include the teacher. Replies write a teammate's hidden state
 * (level, reading of the learner, long-term memory) or a group's teacher notes back, and later
 * requests carry that state. Complete application with the synthetic provider/Queue; no external requests. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/cua_node/lib/node_modules/playwright-core/index.mjs");
const output = process.env.STUDYWAM_TEAMMATES_OUTPUT || "/tmp/studywam-teammates-page";
await mkdir(output, { recursive: true });
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
const backend = async (name: string, body?: unknown) => { const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }); assert.ok(r.ok); return r.json() as Promise<any>; };
const results: Record<string, unknown>[] = []; let active: any;
const inputOf = (job: any) => JSON.parse(job.body.messages[0].content);

async function roster(page: any): Promise<any> {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.endsWith(":teammates-roster-v1"));
    return key ? JSON.parse(localStorage.getItem(key)!) : { members: [] };
  });
}
async function toList(page: any) {
  const back = page.locator(".msc-mates-back:visible").first();
  if (await back.isVisible()) await back.click();
}
async function addTeammate(page: any, name: string, gender?: "male" | "female") {
  await toList(page); await page.locator(".msc-mates-new-mate").click();
  assert.equal(await page.locator('input[name="mate-new-gender"][value="random"]').isChecked(), true, "Random is the default");
  if (gender) await page.locator(`input[name="mate-new-gender"][value="${gender}"]`).check();
  await page.locator("#mate-new-name").fill(name); await page.locator(".msc-mates-add-form button[type=submit]").click();
  await page.locator(".msc-mates-pill strong", { hasText: name }).waitFor();
}
async function addGroup(page: any, name: string, members: string[], teacher: boolean) {
  await toList(page); await page.locator(".msc-mates-new-group").click();
  await page.locator("#mate-group-name").fill(name);
  for (const member of members) await page.locator(".msc-mates-group-members .msc-mates-check", { hasText: member }).locator("input").check();
  if (teacher) await page.locator("#mate-group-teacher").check();
  await page.locator(".msc-mates-group-form button[type=submit]").click();
  await page.locator(".msc-mates-pill strong", { hasText: name }).waitFor();
}
async function openRow(page: any, title: string) { await toList(page); await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: title }) }).first().click(); }
async function send(page: any, text: string, lastReply: string) {
  await page.locator("#teammate-input").fill(text);
  await page.locator(".msc-teammates-composer button[type=submit]").click();
  await page.waitForFunction((expected: string) => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes(expected))
    && !!document.querySelector(".msc-teammates-composer"), lastReply);
}
/** Waits until the synthetic queue holds a reply, so a release cannot arrive before the job exists. */
async function heldJob() {
  for (let n = 0; n < 200; n++) {
    const job = (await backend("state")).jobs.find((job: any) => job.held);
    if (job) return job;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for a held synthetic reply");
}
const state = (json: object) => `\n<mate-state>${JSON.stringify(json)}</mate-state>`;
const PNG = await readFile(new URL("../../public/favicon-32.png", import.meta.url));
async function allowInlineDraftImages(page: any) {
  // The local fixture has no draft-image upload endpoint. A 405 is the supported inline-image fallback.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
      const method = init?.method || (input instanceof Request ? input.method : "GET");
      if (url.pathname === "/api/conversations" && url.searchParams.has("draftImage") && method === "PUT")
        return Promise.resolve(new Response(null, { status: 405 }));
      return original(input, init);
    };
  });
}

try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    const key = `${width}-${theme}-${locale}`; await backend("reset", {});
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = active = await context.newPage(); page.setDefaultTimeout(45_000); const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(TEAMMATES_ORIGIN) || /^(data|blob):/.test(url)) await route.continue(); else await route.abort(); });
    await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=${locale}`); await page.locator(".msc-app").waitFor({ timeout: 60_000 });
    await allowInlineDraftImages(page);

    // Home owns the teammate list; the primary nav has three entries.
    const desktopNav = page.locator(".msc-desktop-sidebar");
    if (!(await desktopNav.isVisible())) await page.locator(".msc-mobile-menu").click();
    const nav = (await desktopNav.isVisible()) ? desktopNav : page.locator(".msc-nav-drawer");
    const labels: string[] = await nav.locator(".msc-sidebar-item .msc-sidebar-label").allInnerTexts();
    const primary = locale === "zh" ? ["主页", "书架", "我的"] : ["Home", "Shelf", "Me"];
    assert.deepEqual(labels.map(text => text.trim()), primary, `nav order ${labels.join(" ")}`);
    await nav.locator(".msc-sidebar-item", { hasText: primary[0] }).click(); await page.locator(".msc-home-page").waitFor();

    // The teacher is the first home row, while the teammate list starts empty.
    const teacherName = locale === "zh" ? "老师" : "Teacher";
    assert.equal((await roster(page)).members.length, 0, "No teammates by default");
    assert.equal(await page.locator(".msc-home-teacher-row .msc-mates-row").count(), 1);
    assert.match(await page.locator(".msc-home-teacher-row .msc-mates-row").innerText(), new RegExp(teacherName));
    assert.equal(await page.locator(".msc-mates-list > ul:not(.msc-home-teacher-row):not(.msc-rooms-section) > li > .msc-mates-row").count(), 0);
    assert.equal(await page.locator(".msc-mates-new-group").isDisabled(), true, "Groups need a teammate first");
    await page.screenshot({ path: `${output}/${key}-empty.png` });

    // Four teammates and three different groups.
    const [A, B, C, D] = locale === "zh" ? ["阿杰", "小雨", "Kai", "Dora"] : ["Jay", "Mia", "Kai", "Dora"];
    // A is chosen as a girl, D as a boy; B and C are random.
    for (const [name, gender] of [[A, "female"], [B], [C], [D, "male"]] as [string, ("male" | "female")?][]) await addTeammate(page, name, gender);
    const genders = Object.fromEntries((await roster(page)).members.map((member: any) => [member.name, member.gender]));
    assert.deepEqual([genders[A], genders[D]], ["female", "male"]);
    assert.ok([genders[B], genders[C]].every(gender => ["male", "female"].includes(gender)), "Random picks boy or girl");
    const ids: Record<string, string> = Object.fromEntries((await roster(page)).members.map((member: any) => [member.name, member.id]));
    // Each new teammate gets a random learning level, shown next to its name in the list.
    const levelLabel: Record<string, string> = locale === "zh" ? { top: "学霸", middle: "中等", struggling: "学渣" } : { top: "Top student", middle: "Average", struggling: "Struggling" };
    const aptitudes: Record<string, string> = Object.fromEntries((await roster(page)).members.map((member: any) => [member.name, member.aptitude]));
    await toList(page);
    for (const name of [A, B, C, D]) {
      assert.ok(Object.keys(levelLabel).includes(aptitudes[name]), `${name} has a level`);
      assert.equal(await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: name }) }).locator(".msc-mates-tag").innerText(), levelLabel[aptitudes[name]]);
    }

    // A new teammate opens by asking what to learn together; the answer becomes its long-term focus.
    await openRow(page, A);
    const opener = page.locator(".msc-teammates-message.is-opener");
    assert.equal(await opener.innerText().then((text: string) => text.includes(locale === "zh" ? "你想让我陪你学什么？" : "What would you like me to learn with you?")), true);
    await backend("scenario", { text: "Biology it is! What topic are you on right now?" + state({ focus: "Biology", learner: "high-school biology" }) });
    await send(page, "Biology, please.", "Biology it is");
    assert.equal(await page.locator(".msc-teammates-message.is-opener").count(), 0, "The opener is only for an empty chat");
    assert.equal((await roster(page)).members.find((item: any) => item.id === ids[A]).state.focus, "Biology");
    assert.ok(!(await page.locator(".msc-teammates-log").innerText()).includes("mate-state"), "The state block is never shown");
    await backend("scenario", { text: "So what does a cell membrane do, in your words?" });
    await send(page, "Cells.", "cell membrane");
    assert.equal(inputOf((await backend("state")).jobs.at(-1)).ownState.focus, "Biology", "The focus goes into every later request");
    assert.equal(await page.locator(".msc-teammates-peer").count(), 0, "A private chat has nobody to discuss with");
    // Voice input sits in the composer; a picture is compressed, previewed, sent first in the request and kept with the message.
    assert.equal(await page.locator(".msc-teammates-composer .msc-voice-input-button").count(), 1, "Voice input is offered");
    await page.locator(".msc-teammates-image input[type=file]").setInputFiles({ name: "cell.png", mimeType: "image/png", buffer: PNG });
    await page.locator(".msc-teammates-attachments img").first().waitFor();
    await page.locator(".msc-teammates-attachments .msc-study-image-status:not(.is-uploading):not(.is-preparing)").waitFor({ timeout: 12_000 });
    const imageStatus = await page.locator(".msc-teammates-attachments .msc-study-image-status").getAttribute("class");
    assert.ok(imageStatus?.includes("is-inline"), "The draft picture is ready through the inline fallback");
    await backend("scenario", { text: "Oh, that's a cell diagram! Which part is the membrane, do you think?" });
    await send(page, "", "cell diagram");
    let content = (await backend("state")).jobs.at(-1).body.messages[0].content;
    assert.ok(Array.isArray(content) && content[0].type === "image" && content[0].source.type === "base64", "The picture goes first, as an image block");
    assert.equal(JSON.parse(content.at(-1).text).learnerImages, 1);
    assert.equal(JSON.parse(content.at(-1).text).question, locale === "zh" ? "看看这张图" : "Take a look at this picture", "A picture alone is enough to send");
    assert.equal(await page.locator(".msc-teammates-attachments").count(), 0, "The pending picture is cleared after sending");
    await page.locator(".msc-teammates-message.is-user img").last().waitFor();
    assert.equal((await roster(page)).members.length, 4);
    // The teacher is on call in a private teammate chat: "Ask the teacher" adds the mention and the teacher answers.
    await page.locator(".msc-teammates-ask-teacher").click();
    assert.equal(await page.locator("#teammate-input").inputValue(), `@${teacherName} `);
    await page.locator("#teammate-input").press("End"); await page.locator("#teammate-input").type("why is the membrane selective?");
    await backend("scenario", { text: "It lets some molecules through and not others. Can you say which kind passes easily?" });
    await page.locator(".msc-teammates-composer button[type=submit]").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes("passes easily")) && !!document.querySelector(".msc-teammates-composer"));
    let job = (await backend("state")).jobs.at(-1);
    assert.equal(job.body.teammate.id, "teacher", "Only the teacher answers an @teacher");
    assert.deepEqual([inputOf(job).calledIn, inputOf(job).askedBy], [true, "learner"]);
    assert.ok(inputOf(job).participants.some((p: any) => p.id === "teacher"));
    assert.match(await page.locator(".msc-teammates-message.is-assistant").last().innerText(), new RegExp(teacherName));
    assert.match(await page.locator('.msc-teammates-event[data-event="teacherJoined"]').innerText(), new RegExp(teacherName), "An event says the teacher joined");
    await addGroup(page, "ABC", [A, B, C], false);
    await addGroup(page, "BCD", [B, C, D], true);
    await addGroup(page, "ACD", [A, C, D], false);
    const groups = (await roster(page)).groups;
    assert.deepEqual(groups.map((group: any) => [group.name, group.members.map((id: string) => Object.keys(ids).find(name => ids[name] === id)), group.teacher]),
      [["ABC", [A, B, C], false], ["BCD", [B, C, D], true], ["ACD", [A, C, D], false]]);

    // In BCD everyone answers in order and the teacher last; each reply's state is written back.
    await openRow(page, "BCD");
    await backend("scenario", { holdAfter: 0, text: "Hmm, why do the denominators need to match before adding?" + state({ level: "unsure about common denominators", learner: "knows simple fractions", remember: ["Learner explains with pizza slices"] }) });
    await backend("scenario", { holdAfter: 6, text: "I think I see it, but what happens with 1/2 + 1/3?" + state({ level: "can add like fractions" }) });
    await backend("scenario", { text: "I keep forgetting which number goes on the bottom." });
    await backend("scenario", { text: "Good discussion. Explain in your own words why we rewrite 1/2 as 3/6." + state({ notes: "Group BCD ready for unlike denominators" }) });
    // Live round: the speaking order with each one's state, what the current speaker is doing, and who is next.
    await page.locator("#teammate-input").fill("Let's add 1/2 + 1/3 together.");
    await page.locator(".msc-teammates-composer button[type=submit]").click();
    const live = page.locator(".msc-teammates-live");
    const liveStatesNow = () => live.locator("li").evaluateAll((items: Element[]) => items.map(item => item.getAttribute("data-live-state")));
    await page.waitForFunction(() => document.querySelector('.msc-teammates-live li[data-live-state="thinking"]'));
    assert.deepEqual(await liveStatesNow(), ["thinking", "waiting", "waiting", "waiting"]);
    assert.match(await live.innerText(), locale === "zh" ? new RegExp(`${B} 正在想[\\s\\S]*接下来是 ${C}`) : new RegExp(`${B} is thinking[\\s\\S]*${C} is next`));
    const groupRow = page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "BCD" }) });
    const immediateRowText = await groupRow.innerText();
    const held = await heldJob();
    const heldRowText = await groupRow.innerText();
    const storedPending = await page.evaluate(async () => {
      const storagePath = "/src/localStudyStorage.ts";
      const { readAllHistorySessionsRaw, readHistorySessionRaw } = await import(storagePath);
      const sessions = await readAllHistorySessionsRaw("notebooks-local-acceptance");
      return Promise.all(sessions.filter((session: any) => session.id.startsWith("mates-")).map(async (session: any) => {
        const stored = await readHistorySessionRaw("notebooks-local-acceptance", session.id);
        const pending = stored?.teammates?.pending;
        return { sessionId: session.id, pending: !!pending, speaker: pending?.speaker, generationKey: pending?.generationKey };
      }));
    });
    const liveDiagnostic = { key, immediateRowText, heldRowText, heldJobId: held.jobId, storedPending };
    await writeFile(`${output}/${key}-live-diagnostic.json`, JSON.stringify(liveDiagnostic, null, 2));
    if (width === 1280) {
      await page.waitForFunction((expected: string) => [...document.querySelectorAll(".msc-mates-row")].some(row => row.querySelector("strong")?.textContent === "BCD" && row.textContent?.includes(expected)), locale === "zh" ? "正在回应" : "Replying");
      assert.match(await groupRow.innerText(), locale === "zh" ? /正在回应/ : /Replying/, "The list shows the conversation is replying once the contribution is pending");
    }
    await page.screenshot({ path: `${output}/${key}-live.png` });
    await heldJob(); await backend("release", {});
    await page.waitForFunction(() => document.querySelector('.msc-teammates-live li:nth-child(2)[data-live-state="writing"]'));
    assert.deepEqual(await liveStatesNow(), ["done", "writing", "waiting", "waiting"]);
    assert.match(await live.innerText(), locale === "zh" ? new RegExp(`${C} 正在写`) : new RegExp(`${C} is writing`));
    await heldJob(); await backend("release", {});
    await page.waitForFunction(() => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes("why we rewrite 1/2 as 3/6")) && !!document.querySelector(".msc-teammates-composer"));
    await page.waitForFunction(() => !document.querySelector(".msc-teammates-live")); // The live strip goes when the round ends.
    assert.ok(await page.locator(".msc-teammates-message.is-new").count() >= 4, "Replies that arrived during the visit rise in");
    let jobs = (await backend("state")).jobs.slice(-4);
    assert.deepEqual(jobs.map((job: any) => job.body.teammate.id), [ids[B], ids[C], ids[D], "teacher"]);
    assert.deepEqual(inputOf(jobs[0]).participants.map((p: any) => p.name), [B, C, D, teacherName], "Everyone in the group is listed for the model");
    assert.deepEqual(inputOf(jobs[0]).participants.map((p: any) => p.aptitude), [aptitudes[B], aptitudes[C], aptitudes[D], undefined], "Teammates see each other's level");
    assert.deepEqual(jobs.map((job: any) => inputOf(job).ownAptitude), [aptitudes[B], aptitudes[C], aptitudes[D], undefined], "Each speaker gets its own level; the teacher has none");
    assert.deepEqual(jobs.map((job: any) => inputOf(job).ownGender), [genders[B], genders[C], genders[D], undefined], "Each teammate speaks as a boy or a girl");
    assert.deepEqual(inputOf(jobs[0]).participants.map((p: any) => p.gender), [genders[B], genders[C], genders[D], undefined]);
    let saved = await roster(page);
    const member = (name: string) => saved.members.find((item: any) => item.name === name);
    assert.deepEqual(member(B).state, { level: "unsure about common denominators", learner: "knows simple fractions", memory: ["Learner explains with pizza slices"] });
    assert.equal(member(C).state.level, "can add like fractions");
    assert.equal(member(D).state, undefined, "A reply without a state block changes nothing");
    assert.equal(saved.groups.find((group: any) => group.name === "BCD").notes, "Group BCD ready for unlike denominators");
    await page.screenshot({ path: `${output}/${key}-group.png` });

    // The next request carries the stored state and memories; the teacher gets its notes for this group.
    await backend("scenario", { text: "Wait, is 3/6 really the same as 1/2? Can you show me why?" });
    await backend("scenario", { text: "So the bottom number tells the size of each piece?" });
    await backend("scenario", { text: "I'm still not sure why 6 works." });
    await backend("scenario", { text: "Try explaining it to them with your pizza example." });
    await send(page, "Because we cut each half into three pieces.", "pizza example");
    jobs = (await backend("state")).jobs.slice(-4);
    assert.deepEqual(inputOf(jobs[0]).ownState.memory, ["Learner explains with pizza slices"], "Long-term memory goes into the next request");
    assert.equal(inputOf(jobs[0]).ownState.level, "unsure about common denominators");
    assert.equal(inputOf(jobs[3]).groupNotes, "Group BCD ready for unlike denominators");
    assert.equal(inputOf(jobs[3]).teacherMemory, undefined, "The home teacher has no old teammate-chat memory");

    // "Let them keep discussing": the three teammates talk among themselves, no teacher, no new learner message.
    const learnerMessages = await page.locator(".msc-teammates-message.is-user").count();
    await backend("scenario", { text: "Kai, I think the 6 comes from 2 times 3. Does that make sense to you?" });
    await backend("scenario", { text: "Sort of, but why not 5? Dora, what do you think?" });
    await backend("scenario", { text: "I'm not sure either. Which of us is right? Can you settle it?" });
    await page.locator(".msc-teammates-peer").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes("Can you settle it?"))
      && !!document.querySelector(".msc-teammates-composer") && !document.querySelector(".msc-teammates-peer:disabled"));
    jobs = (await backend("state")).jobs.slice(-3);
    assert.deepEqual(jobs.map((job: any) => job.body.teammate.id), [ids[B], ids[C], ids[D]], "Teammates only, rotating after the last one");
    assert.ok(jobs.every((job: any) => inputOf(job).peerTurn === true), "Each request is marked as a peer turn");
    assert.equal(await page.locator('.msc-teammates-event[data-event="peerStart"]').count(), 1, "An event says the teammates are discussing");
    assert.ok(jobs.every((job: any) => inputOf(job).question === "Because we cut each half into three pieces."), "They continue from the learner's latest message");
    assert.equal(await page.locator(".msc-teammates-message.is-user").count(), learnerMessages, "No learner message is added");
    assert.equal(await page.locator(".msc-teammates-count").count(), 0, "No turn counter: conversations have no cap");
    assert.ok(await page.locator(".msc-teammates-log").evaluate((el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 2), "The log follows the discussion to the newest message");
    await page.screenshot({ path: `${output}/${key}-peers.png` });

    // ABC has no teacher: only the three teammates answer.
    await openRow(page, "ABC");
    for (const text of ["A asks.", "B asks.", "C asks."]) await backend("scenario", { text });
    await send(page, "Who wants to explain equivalent fractions?", "C asks.");
    jobs = (await backend("state")).jobs.slice(-3);
    assert.deepEqual(jobs.map((job: any) => job.body.teammate.id), [ids[A], ids[B], ids[C]]);
    assert.ok(jobs.every((job: any) => inputOf(job).teacherOnCall === true), "Teammates know the teacher is on call");

    // A genuinely stuck teammate asks the teacher in: the teacher answers last, once; right afterwards it is not asked again.
    await backend("scenario", { text: "I really can't see why 2/4 = 1/2. Let's ask the teacher?" + state({ askTeacher: true }) });
    await backend("scenario", { text: "B wonders too." + state({ askTeacher: true }) });
    await backend("scenario", { text: "C waits." });
    await backend("scenario", { text: "Both are the same amount cut differently. Can you show it with a drawing?" });
    await send(page, "Is 2/4 the same as 1/2?", "same amount cut differently");
    jobs = (await backend("state")).jobs.slice(-4);
    assert.deepEqual(jobs.map((job: any) => job.body.teammate.id), [ids[A], ids[B], ids[C], "teacher"], "Asked once, answered once, at the end");
    assert.deepEqual([inputOf(jobs[3]).calledIn, inputOf(jobs[3]).askedBy], [true, ids[A]]);
    assert.match(await page.locator('.msc-teammates-event[data-event="askedTeacher"]').innerText(), new RegExp(A), "An event says who asked the teacher");
    for (const text of ["A again." + state({ askTeacher: true }), "B again.", "C again."]) await backend("scenario", { text });
    await send(page, "And 3/6?", "C again.");
    jobs = (await backend("state")).jobs.slice(-3);
    assert.deepEqual(jobs.map((job: any) => job.body.teammate.id), [ids[A], ids[B], ids[C]], "Not again while the teacher just spoke");
    assert.equal(inputOf(jobs[0]).sinceTeacher, 1, "Only the learner message follows the teacher before the first teammate answers");

    // Group rounds: each speaker decides whether to speak. A stays silent; B and C reply.
    await backend("scenario", { text: state({ pass: true }) });
    await backend("scenario", { text: "B here." });
    await backend("scenario", { text: "C too." });
    const before = await page.locator(".msc-teammates-message.is-assistant").count();
    await send(page, "Anyone want to try 4/8?", "C too.");
    jobs = (await backend("state")).jobs.slice(-3);
    assert.deepEqual(jobs.map((job: any) => inputOf(job).mayPass), [true, true, true], "Unaddressed group rounds let everyone decide");
    const speakers = await page.locator(".msc-teammates-message.is-assistant").evaluateAll((items: Element[]) => items.map(item => item.getAttribute("data-speaker")));
    assert.deepEqual(speakers.slice(before), [ids[B], ids[C]], "The silent teammate leaves no message");
    // Nobody spoke yet: the last speaker must answer.
    for (const text of [state({ pass: true }), state({ pass: true }), "Only C."]) await backend("scenario", { text });
    await send(page, "And 5/10?", "Only C.");
    jobs = (await backend("state")).jobs.slice(-3);
    assert.deepEqual(jobs.map((job: any) => inputOf(job).mayPass), [true, true, undefined], "The last speaker answers when nobody else did");
    // Whoever is addressed by name must answer.
    for (const text of ["A answers.", "B answers."]) await backend("scenario", { text });
    await send(page, `@${A} @${B} which is bigger?`, "B answers.");
    jobs = (await backend("state")).jobs.slice(-2);
    assert.deepEqual(jobs.map((job: any) => inputOf(job).mayPass), [undefined, undefined], "Addressed teammates cannot stay silent");

    // Memories are visible on the teammate's page and can be deleted one by one.
    await openRow(page, B); await page.locator(".msc-mates-edit").click();
    await page.locator(".msc-mates-memory li", { hasText: "pizza slices" }).waitFor();
    assert.match(await page.locator(".msc-mates-memory dl").innerText(), /unsure about common denominators/);
    await page.screenshot({ path: `${output}/${key}-memory.png`, fullPage: true });
    await page.locator(".msc-mates-memory li button").first().click();
    await page.waitForFunction(() => !document.querySelector(".msc-mates-memory li"));
    saved = await roster(page);
    assert.deepEqual(saved.members.find((item: any) => item.name === B).state.memory, []);
    // The learner can change the level; the next request uses it.
    // Gender is chosen once, at creation: the editor only shows it.
    assert.equal(await page.locator('input[name="mate-gender"]').count(), 0, "No gender choice in the editor");
    await page.locator(".msc-mates-gender-fixed").waitFor();
    const changed = aptitudes[B] === "struggling" ? "top" : "struggling";
    await page.locator(".msc-mates-aptitude label", { hasText: levelLabel[changed] }).locator("input").check();
    await page.locator(".msc-mates-editor button[type=submit]").click(); await page.locator(".msc-mates-editor [role=status]").waitFor();
    saved = await roster(page);
    assert.equal(saved.members.find((item: any) => item.name === B).aptitude, changed);
    assert.equal(saved.members.find((item: any) => item.name === B).gender, genders[B], "Saving keeps the gender chosen at creation");
    assert.deepEqual(saved.members.find((item: any) => item.name === B).state.memory, [], "Saving the persona keeps the state");
    await toList(page);
    assert.equal(await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: B }) }).locator(".msc-mates-tag").innerText(), levelLabel[changed]);

    // Editing a group: ACD drops D and adds the teacher. Removing C takes C out of every group.
    await openRow(page, "ACD"); await page.locator(".msc-mates-edit").click();
    await page.locator(".msc-mates-group-members .msc-mates-check", { hasText: D }).locator("input").uncheck();
    await page.locator("#mate-group-teacher").check();
    await page.locator(".msc-mates-group-form button[type=submit]").click(); await page.locator(".msc-mates-pill strong", { hasText: "ACD" }).waitFor();
    saved = await roster(page);
    const acd = saved.groups.find((group: any) => group.name === "ACD");
    assert.deepEqual([acd.members, acd.teacher], [[ids[A], ids[C]], true]);
    await openRow(page, C); await page.locator(".msc-mates-edit").click();
    page.once("dialog", (dialog: any) => dialog.accept());
    await page.locator(".msc-mates-remove").click();
    await page.waitForFunction(() => document.querySelectorAll(".msc-mates-list > ul:not(.msc-home-teacher-row):not(.msc-rooms-section) > li > .msc-mates-row").length === 3 + 3);
    saved = await roster(page);
    assert.ok(saved.groups.every((group: any) => !group.members.includes(ids[C])), "A removed teammate leaves every group");
    // Old rosters may still carry teacherMemory from before the unified learning-memory model.
    // The account page keeps a deletion control for these legacy entries.
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(value => value.endsWith(":teammates-roster-v1"));
      if (!key) throw new Error("teammate roster missing");
      const current = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...current, teacherMemory: ["Legacy teacher memory"] }));
    });
    await page.goto(`${TEAMMATES_ORIGIN}/settings?theme=${theme}&locale=${locale}#teacher`);
    await page.locator(".msc-mates-memory li", { hasText: "Legacy teacher memory" }).waitFor();
    await page.locator(".msc-mates-memory li button").first().click();
    await page.waitForFunction(() => !document.querySelector(".msc-mates-memory li"));
    assert.deepEqual((await roster(page)).teacherMemory, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "No horizontal scroll");
    assert.deepEqual(errors, []);
    results.push({ key, passed: true, liveDiagnostic }); console.log(JSON.stringify(results.at(-1))); await context.close();
  }
  await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
} catch (error) { if (active && !active.isClosed()) { await active.screenshot({ path: `${output}/failure.png` }); await writeFile(`${output}/failure.txt`, String(error) + "\n" + await active.locator("body").innerText()); } throw error; }
finally { await browser.close(); await fixture.close(); }

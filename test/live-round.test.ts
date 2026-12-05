import test from "node:test";
import assert from "node:assert/strict";
import { liveStates } from "../src/teammates/liveRound.ts";

test("the live round shows who is done, who is next, and whether the current speaker reads, thinks or writes", () => {
  const order = ["mate-0000a001", "mate-0000a002", "teacher"];
  const states = (active: number, previewing = false, pictures = false) => liveStates({ order, active, previewing, pictures }).map(item => item.state);
  assert.deepEqual(states(0), ["thinking", "waiting", "waiting"]);
  assert.deepEqual(states(0, false, true), ["reading", "waiting", "waiting"], "Before any text, a message with pictures is being looked at");
  assert.deepEqual(states(1, true, true), ["done", "writing", "waiting"], "Once text streams in, the speaker is writing");
  assert.deepEqual(states(2), ["done", "done", "thinking"]);
  assert.deepEqual(liveStates({ order, active: 1, previewing: false, pictures: false }).map(item => item.id), order);
});

test("an open chat reads a server round every half second right after a change, then backs off", async () => {
  const { serverRoundPollMs, SERVER_ROUND_POLL_MS } = await import("../src/teammates/liveRound.ts");
  assert.equal(serverRoundPollMs(0), 500);
  assert.equal(serverRoundPollMs(19_999), 500);
  assert.equal(serverRoundPollMs(20_000), 1000);
  assert.equal(serverRoundPollMs(60_000), SERVER_ROUND_POLL_MS);
});

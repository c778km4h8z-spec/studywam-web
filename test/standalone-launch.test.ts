import test from "node:test";
import assert from "node:assert/strict";
import { startStandaloneAtHome } from "../src/pwa/standaloneLaunch.ts";

function launch(pathname: string, { standalone = true, search = "", hash = "", stored = new Map<string, string>() } = {}) {
  const replaced: string[] = [];
  const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
  startStandaloneAtHome({ standalone, location: { pathname, search, hash }, storage, replace: path => replaced.push(path) });
  return { replaced, stored };
}

test("a cold home-screen launch on another page opens the solve page; coming back from the background does not", () => {
  const first = launch("/review");
  assert.deepEqual(first.replaced, ["/"], "iOS launched at the page it was added from");
  assert.deepEqual(launch("/review", { stored: first.stored }).replaced, [], "Same session (back from the background): the page stays");
  assert.deepEqual(launch("/").replaced, []);
});

test("browser tabs, sign-in links and deep links are left alone", () => {
  assert.deepEqual(launch("/review", { standalone: false }).replaced, []);
  assert.deepEqual(launch("/account", { hash: "#access_token=x" }).replaced, []);
  assert.deepEqual(launch("/teammates", { search: "?with=teacher" }).replaced, []);
});

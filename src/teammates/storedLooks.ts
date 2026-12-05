import type { MateLook, MateLooks } from "../../shared/mateLook.ts";

/** The looks the learner picked, by teammate id (ids are random, so accounts never collide). Filled whenever the picked looks
 * are read or saved (rosterStorage.ts), so every avatar can draw them without each caller passing the member along. */
let stored: MateLooks = {};

export function setStoredLooks(looks: MateLooks): void { stored = looks; }
export const storedLookFor = (id: string): MateLook | undefined => stored[id];

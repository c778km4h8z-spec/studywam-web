import { createContext, useContext } from "react";
import type { ActionMenuItem } from "../ui/ActionMenu.tsx";

/**
 * The "+" in the app's top bar on home. Wide screens and the phone's conversation list: it opens a create menu (add a teammate / new group /
 * new or join a room). On a phone with a conversation open it keeps its old job (a new topic). The menu belongs to the teammates list, the
 * button to the shell, so the list hands the shell its menu through `HomeCreateRegistry`; the shell is the only reader of `HomeCreate`.
 */
export type HomeCreate = {
  /** True when the "+" should open the menu instead of starting a new topic (wide screens, the phone list). */
  menuActive: boolean;
  items: readonly ActionMenuItem[];
};

/** `null` takes the menu away again (the page left or the user signed out). */
export type HomeCreateRegistry = (create: HomeCreate | null) => void;

const HomeCreateRegistryContext = createContext<HomeCreateRegistry | null>(null);
export const HomeCreateRegistryProvider = HomeCreateRegistryContext.Provider;
export const useHomeCreateRegistry = (): HomeCreateRegistry | null => useContext(HomeCreateRegistryContext);

/** "New topic" for pages inside the shell: the same action as the "+" had before, so the teacher's "…" menu can offer it. Null outside the shell. */
const NewTopicContext = createContext<(() => void) | null>(null);
export const NewTopicProvider = NewTopicContext.Provider;
export const useNewTopic = (): (() => void) | null => useContext(NewTopicContext);

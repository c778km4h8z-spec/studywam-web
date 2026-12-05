import { createContext, useContext } from "react";

/**
 * "This page is the home teacher pane": TeammatesPage provides it around `home.pane`, SolvePage reads it to move the teacher's name and
 * "…" into the app's top bar on phones (src/app/headerSlot.tsx). It used to carry the back arrow of the pane (S1); since S5 a phone has no
 * arrow there: back to the list is ☰ → Home and the phone's back key. `onBack` is TeammatesPage's `backToList`, kept for callers that need it.
 */
export type HomePaneBack = { label: string; onBack: () => void };

const HomePaneBackContext = createContext<HomePaneBack | null>(null);

export const HomePaneBackProvider = HomePaneBackContext.Provider;
export const useHomePaneBack = (): HomePaneBack | null => useContext(HomePaneBackContext);

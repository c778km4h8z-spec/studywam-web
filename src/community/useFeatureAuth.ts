import { useAuth } from "../auth/AuthContext.tsx";
import type { AuthSessionGetter } from "../auth/sessionRequest.ts";
// Typed adapter for the existing JavaScript auth context, used only inside signed-in routes.
export function useFeatureAuth() {
  return useAuth() as unknown as {
    user: { id: string; email?: string };
    accessToken: string;
    refreshSession: AuthSessionGetter;
    signOut: () => Promise<unknown>;
    clearSession: () => void;
  };
}

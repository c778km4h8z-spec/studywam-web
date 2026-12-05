import type { Plugin } from "vite";

/** Validate only browser configuration; never include values in diagnostics. */
export function assertFrontendAuthEnvironment(env: Record<string, string | undefined>): void {
  for (const name of ["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY"]) {
    const value = env[name]?.trim();
    if (!value || /YOUR_PROJECT|REPLACE_ME/.test(value)) {
      throw new Error(`[frontend auth] ${name} must be configured before building. Worker runtime variables do not configure the frontend.`);
    }
  }
  const url = env.VITE_SUPABASE_URL!.trim();
  try {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol)) throw new Error();
  } catch {
    throw new Error("[frontend auth] VITE_SUPABASE_URL must be a valid HTTP(S) URL.");
  }
  if (env.VITE_SUPABASE_PUBLISHABLE_KEY!.trim().startsWith("sb_secret_")) {
    throw new Error("[frontend auth] Server-only Supabase keys must never be included in a frontend build.");
  }
}

export function frontendAuthBuildGuard(): Plugin {
  return {
    name: "frontend-auth-build-guard",
    apply: "build",
    configResolved(config) {
      // Use Vite's resolved environment so mode files and process overrides agree
      // with the exact values substituted into import.meta.env.
      assertFrontendAuthEnvironment(config.env);
    },
  };
}

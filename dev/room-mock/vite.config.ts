import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { assertRoomMockDev } from "./guard.ts";
const root = fileURLToPath(new URL("./", import.meta.url));
const repo = fileURLToPath(new URL("../../", import.meta.url));
export default defineConfig(({ command, mode }) => {
  assertRoomMockDev(command, mode);
  return {
    root, cacheDir: "/tmp/studywam-room-mock-vite", envFile: false, envDir: false, envPrefix: [],
    optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "katex"] }, plugins: [react(), { name: "room-mock-boundaries", enforce: "pre",
      load(id) {
        if (id === `${repo}src/VoiceInputButton.tsx`) return 'export default function VoiceInputButton() { return null; }';
        if (id === `${repo}cloudflare/api/jobs/legacy-runtime.ts`) return 'export const workerClient = () => { throw new Error("room_mock_server_boundary"); };';
        if (id === `${repo}src/account/EntitlementProvider.tsx`) return 'export const useEntitlement = () => ({ canUploadImages: false, allFreeMode: false, entitlement: { planKey: "free" } });';
      } }],
    define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": '""' },
    server: { host: "127.0.0.1", port: 4176, strictPort: true, hmr: false, ws: false, fs: { allow: [repo] },
      headers: { "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; worker-src 'none'" } },
  };
});

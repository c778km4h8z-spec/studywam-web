import { createServer } from "vite";
import { fileURLToPath } from "node:url";
const server = await createServer({ configLoader: "native", configFile: fileURLToPath(new URL("./vite.config.ts", import.meta.url)), mode: "room-mock", envFile: false });
await server.listen(); server.printUrls();

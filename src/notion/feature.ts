/// <reference types="vite/client" />
import { notionClientEnabled } from "../../shared/runtimeFlags.ts";
export const NOTION_MCP_ENABLED = notionClientEnabled(import.meta.env ?? {});

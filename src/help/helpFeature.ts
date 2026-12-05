/// <reference types="vite/client" />
import { helpCenterEnabled } from "../../shared/runtimeFlags.ts";

export const HELP_CENTER_ENABLED = helpCenterEnabled(import.meta.env ?? {});

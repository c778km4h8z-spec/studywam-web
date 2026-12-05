import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/kalam/400.css";
import "@fontsource/kalam/700.css";
import "@fontsource/zcool-kuaile";
// Render supplied DC prototypes with already-installed React/fonts while offline.
Object.assign(window, { React, ReactDOM: { createRoot } });
const script=document.createElement("script");script.src="/docs/handoff/design/support.js";
document.head.append(script);

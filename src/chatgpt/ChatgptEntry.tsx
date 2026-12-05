import React from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { ChatgptEntryContent } from "./ChatgptEntryContent.tsx";
export default function ChatgptEntry() {
  return <ChatgptEntryContent auth={useAuth()} />;
}

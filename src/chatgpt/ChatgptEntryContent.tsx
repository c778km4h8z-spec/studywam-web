import { paperUiCopy } from "../copy/paperUi.ts";
import React, { useEffect, useState } from "react";
import MathText from "../ui/MathText.tsx";
import { chatgptCopy } from "../copy/chatgpt.ts";
import { mcpClientName } from "./clientName.ts";
import type { ConversationDocument } from "../../shared/conversationCloud.ts";
import { localeRequestHeaders } from "../i18n/locale.ts";
import { isChatgptOAuthAuthorizationRequest, requestedMcpScopes } from "../../shared/chatgptSubmission.ts";
import { useTimeTheme } from "../theme.ts";
import { RootShellMarker } from "../app/rootFlags.ts";

export interface ChatgptAuth { accessToken: string; user?: { id: string; email?: string } | null; refreshSession: (options?: { force?: boolean }) => Promise<{ access_token?: string | null } | null> }
export function ChatgptEntryContent({auth}: {auth: ChatgptAuth}) {
  const params=new URLSearchParams(window.location.search);
  const scopes=requestedMcpScopes(params);
  const theme=useTimeTheme();
  const recordId=params.get("studywam-record");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [document,setDocument]=useState<ConversationDocument | null>(null);
  async function request(path:string,body:unknown) {
    let response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",...localeRequestHeaders(path),Authorization:`Bearer ${auth.accessToken}`},body:JSON.stringify(body)});
    if (response.status===401) {
      const session=await auth.refreshSession({force:true});
      if (!session?.access_token) throw new Error(chatgptCopy.signInAgain);
      response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",...localeRequestHeaders(path),Authorization:`Bearer ${session.access_token}`},body:JSON.stringify(body)});
    }
    const result=await response.json();
    if (!response.ok) throw new Error(result.error || chatgptCopy.notDone);
    return result;
  }
  useEffect(()=>{
    if (!recordId) return;
    let active=true;
    setDocument(null); setError("");
    void request("/api/conversations",{action:"get",conversationId:recordId}).then(result=>{
      if (!active) return;
      if (!result.document) setError(chatgptCopy.recordNotFound);
      else setDocument(result.document);
    }).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[recordId,auth.user?.id]);
  async function authorize(approve:boolean) {
    setBusy(true);setError("");
    try {
      const result=await request("/oauth/authorize",{query:params.toString(),approve});
      const redirect=new URL(result.redirect);
      if (redirect.protocol!=="https:") throw new Error(chatgptCopy.badRedirect);
      window.location.assign(redirect.href);
    } catch(e) {setError(e instanceof Error?(e.message==="mcp_plan_required"?chatgptCopy.maxRequired:e.message):chatgptCopy.authorizeFailed);} finally {setBusy(false);}
  }
  async function revoke() {
    setBusy(true);setError("");
    try {await request("/oauth/revoke-all",{});setNotice(chatgptCopy.revoked);}
    catch(e){setError(e instanceof Error?e.message:chatgptCopy.revokeFailed);}finally{setBusy(false);}
  }
  if (window.self !== window.top) return <p role="alert">{chatgptCopy.openStandalone}</p>;
  return <main className="msc-card msc-chatgpt-entry" data-theme={theme} style={{maxWidth:800,margin:"32px auto",padding:24}}>
    <RootShellMarker shell="chatgpt-entry" theme={theme} />
    <h1>{recordId?chatgptCopy.archiveTitle:chatgptCopy.connectTitle(mcpClientName(params.get("client_id")) || "ChatGPT")}</h1>
    <p>{chatgptCopy.currentAccount(String(auth.user?.email || ""))}</p>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {recordId ? <>
      <details><summary>{chatgptCopy.saveDetails}</summary><p>{chatgptCopy.submissionDetails}</p><p>{chatgptCopy.readOnly}</p></details>
      {!document && !error && <p role="status">{chatgptCopy.loading}</p>}
      {document && <><h2>{String(document.session.title || chatgptCopy.recordFallback)}</h2>{document.session.messages.map(message=><article key={message.id} style={{marginBlock:24}}><h3>{message.role==="user"?paperUiCopy.yourSubmission:chatgptCopy.teachingText}</h3><MathText text={message.displayText}/>{message.imageCount>0 && <p>{chatgptCopy.noImages}</p>}</article>)}</>}
      <a href="/history">{chatgptCopy.goHistory}</a>
    </> : (isChatgptOAuthAuthorizationRequest(window.location.pathname,params) || params.has("studywam-authorize")) ? <>
      <p>{chatgptCopy.client(String(mcpClientName(params.get("client_id")) || ""))}</p>
      <p>{chatgptCopy.allow(scopes.includes("study:read"), scopes.includes("study:write"))}{" "}{chatgptCopy.authorizationDuration}</p>
      <p>{chatgptCopy.submissionDetails}</p>
      {scopes.includes("study:read") && <p>{chatgptCopy.previewNote}</p>}
      {scopes.includes("study:write") && <p>{chatgptCopy.writeScopeNote}</p>}
      <button className="msc-btn" disabled={busy} onClick={()=>void authorize(true)}>{chatgptCopy.approve}</button>{" "}<button className="msc-btn msc-btn-ghost" disabled={busy} onClick={()=>void authorize(false)}>{chatgptCopy.cancel}</button>
    </> : <button className="msc-btn" disabled={busy} onClick={()=>void revoke()}>{chatgptCopy.revokeAll}</button>}
    <p><a href="/?studywam-connections=1">{chatgptCopy.manage}</a>{" · "}<a href="/">{chatgptCopy.backToApp}</a></p>
  </main>;
}

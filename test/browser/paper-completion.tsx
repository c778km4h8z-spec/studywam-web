import { createRoot } from "react-dom/client";
import { useState } from "react";
import AuthScreen from "../../src/auth/AuthScreen.tsx";
import { AuthProvider } from "../../src/auth/AuthContext.tsx";
import BatchCheckResultPanel from "../../src/solve/BatchCheckResultPanel.tsx";
import AppShell from "../../src/app/AppShell.tsx";
import type { BatchCheckResult } from "../../src/solve/batchCheck.ts";
import "../../src/fonts.css";
import "../../src/paper.css";
import "../../src/paper-shell.css";
import "../../src/app/navDrawer.css";
const result = {rawText:"", issues:[{number:2,imageIndex:1,status:"problem",errorType:"calculation",confidence:"certain",transcript:"",hasFigure:false},{number:5,imageIndex:1,status:"problem",errorType:"concept",confidence:"image_affected",transcript:"",hasFigure:false}], unreadable:[{number:11,imageIndex:1,status:"unreadable",reason:"handwriting_unclear",message:""}], allClear:false, hasRemainder:true, parseFailed:false, parseFailureCode:null, complete:true,imageCount:1} as BatchCheckResult;
const noop=()=>{};
function Harness(){const [reset,setReset]=useState(false);const [feedback,setFeedback]=useState(false);const params=new URLSearchParams(location.search);return <AuthProvider>{params.get("view")==="auth"?<AuthScreen theme={params.get("theme")==="night"?"night":"day"}/>:<AppShell tab="solve" theme={params.get("theme")||"day"} entitlement hasFeature={()=>true} onTabChange={noop} onDismissStopConfirm={noop} reviewDueCount={3} pageClassName="msc-page">{reset?<p>已返回重新拍照</p>:<BatchCheckResultPanel result={result} subjectLabel="数学" problemImages={[{dataUrl: "/icon-180.png"}]} feedbackGiven={feedback} onFeedback={()=>setFeedback(true)} onSelectIssue={noop} onRetake={()=>setReset(true)} />}</AppShell>}</AuthProvider>}

createRoot(document.getElementById("root")!).render(<Harness/>);

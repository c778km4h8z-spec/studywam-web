import { MemoryRouter } from "react-router-dom";
import { createRoot } from "react-dom/client";
import AppShell from "../../src/app/AppShell.tsx";
import { AuthProvider } from "../../src/auth/AuthContext.tsx";
import { NotebookHarness } from "./notebooks.tsx";
import { ReviewHarness } from "./review-queue.tsx";
import MyPage from "../../src/account/MyPage.tsx";
import "../../src/fonts.css";
import "../../src/paper.css";
import "../../src/paper-shell.css";
import "../../src/app/navDrawer.css";
const noop = () => {};
const params = new URLSearchParams(location.search);
const view = params.get("view") || "notebooks";
const tab = view === "review" ? "review" : view === "my" ? "my" : "notebooks";
createRoot(document.getElementById("root")!).render(<MemoryRouter><AuthProvider><AppShell tab={tab} theme={params.get("theme") || "day"} entitlement hasFeature={() => true} onTabChange={noop} onDismissStopConfirm={noop} reviewDueCount={3} pageClassName="msc-page">
{view === "review" ? <ReviewHarness /> : view === "my" ? <MyPage user={{ id: "fixture", email: "student@example.com" }} entitlement={{ effectivePlanKey: "pro", remainingPercent: 68, topupGranted: 100, topupBalance: 100 }} onSignOut={noop} /> : <NotebookHarness />}
</AppShell></AuthProvider></MemoryRouter>);

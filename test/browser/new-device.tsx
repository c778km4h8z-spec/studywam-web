import { useState } from "react";
import { createRoot } from "react-dom/client";
import NewDeviceImportPrompt from "../../src/backup/NewDeviceImportPrompt.tsx";

const params = new URLSearchParams(location.search);
const account = params.get("account") || "browser-new-device";
const mode = params.get("mode") || "missing";

function Harness() {
  const [userId, setUserId] = useState(account);
  const [signalMode, setSignalMode] = useState(mode);
  const [opened, setOpened] = useState(false);
  // paid：本机同样为空，但套餐有云同步，必须保持静默
  const missing = signalMode !== "equal";
  const localCounts = missing
    ? { entries: 0, flashcards: 0, history: 0 }
    : { entries: 3, flashcards: 2, history: 1 };

  return (
    <div className="msc-new-device-browser-harness" id="harness-ready">
      <div className="msc-new-device-browser-tools">
        <button type="button" data-action="switch-account" onClick={() => setUserId(`${account}-other`)}>
          切换账号
        </button>
        <button type="button" data-action="equal-counts" onClick={() => setSignalMode("equal")}>
          本机已有记录
        </button>
        <span id="backup-opened" aria-live="polite">{opened ? "已打开备份与恢复" : ""}</span>
      </div>
      <NewDeviceImportPrompt
        key={`${userId}-${signalMode}`}
        userId={userId}
        localReady
        historyReady
        accountReady
        cloudSync={signalMode === "paid"}
        accountCreatedAt="2026-01-01T00:00:00Z"
        localCounts={localCounts}
        onOpenBackup={() => setOpened(true)}
      />
    </div>
  );
}

const app = document.querySelector(".msc-app");
app?.setAttribute("data-theme", params.get("theme") || "day");
const mount = document.querySelector("#mount");
if (!mount) throw new Error("缺少新设备提示验收挂载点");
createRoot(mount).render(<Harness />);

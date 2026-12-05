import { useState } from "react";
import { createRoot } from "react-dom/client";
import ActionMenu from "../../src/ui/ActionMenu.tsx";

function Harness() {
  const [notice, setNotice] = useState("尚未操作");
  return (
    <section id="action-menu-ready" style={{ maxWidth: 720, margin: "40px auto", padding: 20 }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
        <div><h1 className="msc-title">按钮与更多菜单</h1><p className="msc-subtitle">真实交互浏览器夹具</p></div>
        <ActionMenu
          title="数学错题"
          triggerAriaLabel="数学错题的更多操作"
          menuAriaLabel="数学错题 · 操作"
          items={[
            { id: "rename", label: "重命名", onSelect: () => setNotice("已选择重命名") },
            { id: "move", label: "移动到其他书本", onSelect: () => setNotice("已选择移动") },
            { id: "disabled", label: "暂不可用", disabled: true, onSelect: () => {} },
            { id: "delete", label: "删除", danger: true, onSelect: () => setNotice("已选择删除") },
          ]}
        />
      </header>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--btn-gap)", marginTop: 32 }}>
        <button type="button" className="msc-btn msc-btn-primary">主要按钮</button>
        <button type="button" className="msc-btn msc-btn-ghost">次要按钮</button>
        <button type="button" className="msc-btn msc-btn-text">文字按钮</button>
        <button type="button" className="msc-btn msc-btn-ghost" disabled>禁用按钮</button>
      </div>
      <p id="action-menu-notice" aria-live="polite">{notice}</p>
    </section>
  );
}

const params = new URLSearchParams(location.search);
document.querySelector(".msc-app")?.setAttribute("data-theme", params.get("theme") === "night" ? "night" : "day");
const root = document.getElementById("mount");
if (!root) throw new Error("Missing ActionMenu fixture root");
createRoot(root).render(<Harness />);

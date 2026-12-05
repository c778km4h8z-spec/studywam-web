import { useEffect, useState, type ReactNode } from "react";
import BounceDots from "../ui/BounceDots.tsx";
import useBounceMotion from "../ui/useBounceMotion.ts";
import { RootShellMarker } from "./rootFlags.ts";

type BrandLoadingStateProps = {
  // 允许传节点：启动画面可以在这里显示品牌或阶段状态文案。
  message: ReactNode;
  phase?: "preparing" | "loading";
};

export default function BrandLoadingState({ message, phase = "preparing" }: BrandLoadingStateProps) {
  const [visible, setVisible] = useState(false);
  const waiting = useBounceMotion("boot", phase);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 400);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <main className="auth-loading-page brand-loading-page" role="status" aria-live="polite" aria-busy="true">
      <RootShellMarker shell="auth-loading" />
      <RootShellMarker shell="brand-loading" />
      {visible && (
        <div className="brand-loading-content">
          <BounceDots size="md" motion={waiting.motion}/>
          <span>{message}</span>
        </div>
      )}
    </main>
  );
}

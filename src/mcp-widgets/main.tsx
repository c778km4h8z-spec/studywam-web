import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import '../theme.css';
import { McpAppsBridge } from './bridge.ts';
import { McpWidget } from './McpWidget.tsx';

const bridge = new McpAppsBridge();

function WidgetApp() {
  const snapshot = useSyncExternalStore(bridge.subscribe, bridge.getSnapshot, bridge.getSnapshot);
  const surfaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => { void bridge.initialize(); return () => bridge.dispose(); }, []);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const report = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const dimensions = surface.getBoundingClientRect();
        bridge.notifySize(dimensions.width, dimensions.height);
      });
    };
    const observer = new ResizeObserver(report);
    observer.observe(surface); report();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [snapshot.status]);
  return <div ref={surfaceRef}><McpWidget result={snapshot.result} bridge={bridge} canCallTools={snapshot.canCallTools}
    hostContext={snapshot.hostContext} status={snapshot.status} /></div>;
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<WidgetApp />);
window.addEventListener('pagehide', () => bridge.dispose(), { once: true });

const GESTURE_EVENTS = ["gesturestart", "gesturechange", "gestureend"] as const;

/**
 * iOS Safari / standalone PWA 会忽略部分 viewport 缩放限制。
 * 保留单指横向、纵向滚动，只阻止系统的双指缩放手势。
 */
export function installViewportLock(target: Document = document): () => void {
  const preventGestureZoom = (event: Event) => event.preventDefault();
  const options: AddEventListenerOptions = { passive: false };

  for (const eventName of GESTURE_EVENTS) {
    target.addEventListener(eventName, preventGestureZoom, options);
  }

  return () => {
    for (const eventName of GESTURE_EVENTS) {
      target.removeEventListener(eventName, preventGestureZoom, options);
    }
  };
}

/** Read the CSS token at the actual surface (including reduced-motion overrides). */
export function motionDuration(element: Element, token: '--dur' | '--dur-fast' | '--dur-slow'): number {
  const value=element.ownerDocument.defaultView?.getComputedStyle(element).getPropertyValue(token).trim() || '';
  const amount=Number.parseFloat(value);
  return Number.isFinite(amount) ? Math.max(0, amount * (value.endsWith('ms') ? 1 : 1000)) : 0;
}
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.getAttribute('data-motion') === 'reduce') return true;
  return typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}
const transitions=new WeakMap<Element,()=>void>();
/** Repeated theme changes restart the short color transition without leaving a global class. */
export function beginThemeTransition(root: Element): () => void {
  transitions.get(root)?.();
  if (prefersReducedMotion()) return () => {};
  root.classList.add('msc-theme-changing');
  const finish=()=>{
    if (transitions.get(root)!==finish) return;
    clearTimeout(timer);
    root.classList.remove('msc-theme-changing');
    transitions.delete(root);
  };
  const timer=setTimeout(finish,motionDuration(root,'--dur-slow'));
  transitions.set(root,finish);
  return finish;
}

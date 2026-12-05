import { flushSync } from 'react-dom';
import { prefersReducedMotion } from './motion.ts';

let active: ReturnType<Document["startViewTransition"]> | undefined;
let generation=0;
/** Only primary-navigation callers opt in. Unsupported browsers remain synchronous. */
export function transitionPage(update:()=>void): void {
  const current=++generation;
  active?.skipTransition();
  if(typeof document==='undefined' || !document.startViewTransition || document.visibilityState==='hidden' || prefersReducedMotion()) {update();return;}
  let applied=false;
  const apply=()=>{if(current===generation && !applied){applied=true;flushSync(update);}};
  try {
    const next=document.startViewTransition(apply);
    active=next;
    // Skipping a superseded transition rejects ready but still resolves finished.
    void next.ready.catch(()=>{});
    void next.updateCallbackDone.catch(()=>{apply();});
    void next.finished.catch(()=>{}).finally(()=>{if(active===next)active=undefined;});
  } catch {apply();}
}

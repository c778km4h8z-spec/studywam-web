import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { motionDuration, prefersReducedMotion } from './motion.ts';

const subscribe=(notify:()=>void)=>{
  const media=typeof window!=='undefined'?window.matchMedia?.('(prefers-reduced-motion: reduce)'):undefined;
  media?.addEventListener('change',notify);
  return ()=>media?.removeEventListener('change',notify);
};
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe,prefersReducedMotion,()=>true);
}
/** State remains interactive only while open; a closing surface is visual residue. */
export default function usePresence(open: boolean, durationToken: "--dur"|"--dur-fast"|"--dur-slow" = "--dur") {
  const reduced=useReducedMotion();
  const [mounted,setMounted]=useState(open);
  useLayoutEffect(()=>{
    if(open) {setMounted(true);return;}
    if(!mounted)return;
    if(reduced) {setMounted(false);return;}
    const duration=motionDuration(document.documentElement,durationToken);
    if(duration<=1) {setMounted(false);return;}
    const timer=setTimeout(()=>setMounted(false),duration);
    return ()=>clearTimeout(timer);
  },[open,mounted,reduced,durationToken]);
  return {present:open || (mounted && !reduced),open,phase:reduced?'static' as const:open?'enter' as const:'exit' as const};
}

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { PresenceContext } from './presenceContext.ts';
import { useReducedMotion } from './usePresence.ts';

/** The exiting copy is inaccessible and cannot change the source list. */
export default function MotionRow({present,children,swap=false,className=''}:{present:boolean;children:ReactNode;swap?:boolean;className?:string}) {
  const reduced=useReducedMotion();
  const ref=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(reduced)return;
    const node=ref.current;
    if(!node || !present)return;
    const measure=()=>node.style.setProperty('--motion-row-height',`${node.scrollHeight}px`);
    measure();
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure);
    observer?.observe(node);
    return ()=>observer?.disconnect();
  },[present,children,reduced]);
  const phase=reduced?'static':present?'enter':'exit';
  return <PresenceContext.Provider value={{open:present,phase}}><div ref={ref}
    className={`msc-motion-row${swap?' is-swap':''}${reduced?'':present?' is-entering':' is-leaving'}${className?` ${className}`:''}`}
    aria-hidden={!present || undefined} {...(!present?{inert:''}:{})}>{children}</div></PresenceContext.Provider>;
}

import { useEffect, useRef, useState } from 'react';
import { motionDuration } from './motion.ts';
import { useReducedMotion } from './usePresence.ts';

type Row<T> = { item: T; present: boolean };
/** Visual-only snapshots. Persistence and list membership remain owned by the caller. */
export default function useMotionItems<T extends {id:string}>(items:T[], scope:string, token:'--dur'|'--dur-slow'='--dur') {
  const reduced=useReducedMotion();
  const signature=JSON.stringify(items.map(item=>item.id));
  const [snapshot,setSnapshot]=useState(()=>({scope,signature,rows:items.map(item=>({item,present:true}))}));
  const latest=useRef(snapshot.rows);
  let rows=snapshot.rows;
  if(snapshot.scope!==scope || snapshot.signature!==signature || reduced && rows.some(row=>!row.present)) {
    const live=new Map(items.map(item=>[item.id,item]));
    rows=items.map(item=>({item,present:true}));
    if(!reduced && snapshot.scope===scope) {
      latest.current.forEach((row,index)=>{if(!live.has(row.item.id))rows.splice(Math.min(index,rows.length),0,{item:row.item,present:false});});
    }
    setSnapshot({scope,signature,rows});
  }
  const live=new Map(items.map(item=>[item.id,item]));
  rows=rows.map(row=>row.present?{...row,item:live.get(row.item.id) ?? row.item}:row);
  latest.current=rows;
  const timerScope=useRef(scope);
  const timers=useRef(new Map<string,ReturnType<typeof setTimeout>>());
  useEffect(()=>{
    if(timerScope.current!==scope){for(const timer of timers.current.values())clearTimeout(timer);timers.current.clear();timerScope.current=scope;}
    const exiting=new Set(rows.filter(row=>!row.present).map(row=>row.item.id));
    for(const [id,timer] of timers.current)if(!exiting.has(id)){clearTimeout(timer);timers.current.delete(id);}
    for(const id of exiting)if(!timers.current.has(id)) {
      const timer=setTimeout(()=>{
        timers.current.delete(id);
        setSnapshot(current=>current.scope!==scope?current:{...current,rows:current.rows.filter(row=>row.item.id!==id || row.present)});
      },motionDuration(document.documentElement,token));
      timers.current.set(id,timer);
    }
  },[rows,scope,token]);
  useEffect(()=>()=>{for(const timer of timers.current.values())clearTimeout(timer);timers.current.clear();},[]);
  return rows as Row<T>[];
}

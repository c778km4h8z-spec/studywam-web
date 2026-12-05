import type {ReactElement} from 'react';
import useMotionItems from './useMotionItems.ts';
import MotionRow from './MotionRow.tsx';
/** Key by item identity, never by reveal state, score state or streamed content. */
export default function MotionSwap({children}:{children:ReactElement|null|false}) {
  const rows=useMotionItems(children?[{id:String(children.key),content:children}]:[],'swap','--dur-slow');
  return <div className="msc-motion-swap">{rows.map(row=><MotionRow key={row.item.id} present={row.present} swap>{row.item.content}</MotionRow>)}</div>;
}

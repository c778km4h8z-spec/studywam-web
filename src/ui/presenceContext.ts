import { createContext } from 'react';
export const PresenceContext=createContext({open:true,phase:'enter' as 'enter'|'exit'|'static'});

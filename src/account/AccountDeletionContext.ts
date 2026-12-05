import { createContext, useContext } from "react";
export const AccountDeletionContext = createContext<((confirmation: string) => void) | null>(null);
export const useAccountDeletion = () => useContext(AccountDeletionContext);

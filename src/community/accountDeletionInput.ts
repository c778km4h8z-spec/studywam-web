import { ACCOUNT_DELETE_CONFIRMATION } from "../../shared/accountDeletion.ts";
import { restrictedCopy } from "../copy/restricted.ts";

/**
 * 用户输入的确认语 → 发给服务端的协议口令。
 * 接受当前语言的确认语，也接受原来的中文口令（换了语言的老用户照旧能用）；都不是就返回 null。
 */
export function deletionConfirmationFor(input: string): string | null {
  const typed = String(input || "").trim();
  return typed === restrictedCopy.deletePhrase || typed === ACCOUNT_DELETE_CONFIRMATION ? ACCOUNT_DELETE_CONFIRMATION : null;
}

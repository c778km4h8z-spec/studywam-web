import { useState } from "react";
import { useAccountDeletion } from "./AccountDeletionContext.ts";
import { deletionConfirmationFor } from "../community/accountDeletionInput.ts";
import { restrictedCopy } from "../copy/restricted.ts";
import { accountDeletionCopy as copy } from "../copy/accountDeletion.ts";

export default function AccountDeletionSection({ isAdmin, onExport }: { isAdmin: boolean; onExport?: () => void }) {
  const begin = useAccountDeletion();
  const [step, setStep] = useState(0);
  const [typed, setTyped] = useState("");
  if (!begin) return null;
  const confirmation = deletionConfirmationFor(typed);
  return <section className="my-section my-deletion">
    <h2>{copy.title}</h2>
    {isAdmin ? <p>{copy.admin}</p> : step === 0 ? <button type="button" className="msc-btn msc-btn-ghost" onClick={() => setStep(1)}>{copy.title}</button> : <>
      <p>{copy.intro}</p><p>{copy.exportNote}</p>
      <div className="community-actions">
        <button type="button" className="msc-btn msc-btn-ghost" onClick={onExport}>{copy.export}</button>
        {step === 1 && <button type="button" className="msc-btn" onClick={() => setStep(2)}>{copy.next}</button>}
        <button type="button" className="msc-btn msc-btn-ghost" onClick={() => { setStep(0); setTyped(""); }}>{copy.cancel}</button>
      </div>
      {step === 2 && <div className="my-deletion-confirm">
        <h3>{copy.confirm}</h3><p>{copy.confirmNote}</p>
        <label htmlFor="self-delete-confirmation">{restrictedCopy.deleteLabel(restrictedCopy.deletePhrase)}</label>
        <input id="self-delete-confirmation" className="msc-input" value={typed} autoComplete="off" onChange={event => setTyped(event.target.value)} />
        <button type="button" className="msc-btn msc-btn-red" disabled={!confirmation} onClick={() => { if (confirmation) begin(confirmation); }}>{restrictedCopy.delete}</button>
      </div>}
    </>}
  </section>;
}

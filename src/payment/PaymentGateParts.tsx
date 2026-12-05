import { maxGiftCopy } from "../copy/maxGift.ts";
import { Copy, ExternalLink, ImageUp, Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import { formatPaymentAmount } from "./api.js";
import { paymentCopy } from "../copy/payment.ts";
import type { AdvanceStatus, PaymentOrder } from "./paymentGateTypes.ts";

const STATUS_COPY: Record<string, string> = paymentCopy.status;
type Action = () => void | Promise<void>;

interface PaymentHeadingProps {
  topupKey: string | null;
  planLabel: string;
  paymentKind: string;
  instantOnApprove: boolean;
  queuedSubscription?: boolean;
  order: PaymentOrder | null;
  advanceGranted: boolean;
}
export function PaymentHeading({ topupKey, planLabel, paymentKind, instantOnApprove, queuedSubscription = false, order, advanceGranted }: PaymentHeadingProps) {
  return (
      <div className="payment-gate-heading">
        <div>
          <h2>{paymentCopy.title(Boolean(topupKey), planLabel)}</h2>
          <p>
            {topupKey
              ? paymentCopy.leadTopup
              : paymentKind === "upgrade"
                ? paymentCopy.leadUpgrade
                : queuedSubscription ? maxGiftCopy.queuedReview : instantOnApprove
                  ? paymentCopy.leadInstant
                  : paymentCopy.lead}
          </p>
        </div>
        {order?.status && (
          <span className={`payment-status status-${order.status}`}>
            {order.status === "pending_review" && advanceGranted && !topupKey
              ? paymentCopy.advanceActive
              : STATUS_COPY[order.status]}
          </span>
        )}
      </div>
  );
}

interface PaymentPresubmitProps {
  order: PaymentOrder | null;
  qrPath: string;
  planLabel: string;
  setQrError: (message: string) => void;
  qrError: string;
  amountCents: number;
  proofDataUrl: string;
  chooseProof: (file: File | undefined) => void | Promise<void>;
  busy: string;
  submitPayment: Action;
}
export function PaymentPresubmit({ order, qrPath, planLabel, setQrError, qrError, amountCents, proofDataUrl, chooseProof, busy, submitPayment }: PaymentPresubmitProps) {
  return (
        <>
          {order?.status === "rejected" && (
            <div className="payment-alert payment-alert-error">
              <strong>{paymentCopy.rejectedTitle}</strong>
              <span>{order.rejectionReason || paymentCopy.rejectedFallback}</span>
            </div>
          )}
          <div className="payment-submit-area">
            <div className="payment-qr-wrap">
              <img
                src={qrPath}
                alt={paymentCopy.qrAlt(planLabel)}
                onError={(event) => {
                  event.currentTarget.hidden = true;
                  setQrError(paymentCopy.qrError);
                }}
              />
              <div className="payment-proof-instruction" role="note">
                <strong>{paymentCopy.proofTip}</strong>
                <span>{paymentCopy.proofTipDetail}</span>
              </div>
              {qrError && <p className="payment-alert payment-alert-error">{qrError}</p>}
              <p>{paymentCopy.exactAmount(formatPaymentAmount(amountCents))}</p>
            </div>

            <div className="payment-proof-form">
              <label className="payment-upload" htmlFor="payment-proof-input">
                <ImageUp size={20} />
                <span>{proofDataUrl ? paymentCopy.rechooseProof : paymentCopy.chooseProofFirst}</span>
                <input
                  id="payment-proof-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(event) => chooseProof(event.target.files?.[0])}
                />
              </label>
              {proofDataUrl && <img className="payment-proof-preview" src={proofDataUrl} alt={paymentCopy.proofPreviewSubmit} />}
              <button
                type="button"
                className="msc-btn msc-btn-primary payment-wide-button"
                disabled={Boolean(busy)}
                onClick={submitPayment}
              >
                {busy === "submit" && <Loader2 className="payment-spin" size={15} />}
                {paymentCopy.createOrder}
              </button>
              <small>
                {paymentCopy.createOrderNote}
              </small>
            </div>
          </div>
        </>
  );
}

interface PaymentOrderDetailsProps {
  order: PaymentOrder;
  copyText: (text: string | undefined, message: string) => void | Promise<void>;
  instantOnApprove: boolean;
  queuedSubscription?: boolean;
  pendingOrderBlocked: boolean;
  busy: string;
  refreshStatus: Action;
  proofDataUrl: string;
  chooseProof: (file: File | undefined) => void | Promise<void>;
  attachProof: Action;
  finalizePaymentSubmission: Action;
  cancelExistingOrder: Action;
  advanceStatus: AdvanceStatus | null;
  advanceGranted: boolean;
  topupKey: string | null;
  planLabel: string;
  claimUrl: string;
  activationCode: string;
  setActivationCode: (code: string) => void;
  activate: Action;
  onNewOrder?: () => void;
}
export function PaymentOrderDetails({ order, copyText, instantOnApprove, queuedSubscription = false, pendingOrderBlocked, busy, refreshStatus, proofDataUrl, chooseProof, attachProof, finalizePaymentSubmission, cancelExistingOrder, advanceStatus, advanceGranted, topupKey, planLabel, claimUrl, activationCode, setActivationCode, activate, onNewOrder }: PaymentOrderDetailsProps) {
  return (
        <>
          <div className="payment-order-line">
            <div>
              <span>{paymentCopy.orderId}</span>
              <strong>{order.orderId}</strong>
            </div>
            <div className="payment-order-amount">
              <span>{paymentCopy.amountDue}</span>
              <strong>{formatPaymentAmount(order.amountCents, order.currency)}</strong>
            </div>
            <button type="button" className="payment-icon-button" onClick={() => copyText(order.orderId, paymentCopy.orderIdCopied) }>
              <Copy size={16} /> {paymentCopy.copy}
            </button>
          </div>

          <ol className="payment-steps">
            <li className="done">{paymentCopy.stepPay}</li>
            <li className={order.proofRegistered ? "done" : "current"}>{paymentCopy.stepProof}</li>
            <li className={order.status !== "created" ? "done" : "current"}>{paymentCopy.stepSubmit}</li>
            <li className={(["approved", "code_issued", "activated"] as string[]).includes(order.status as string) ? "done" : ""}>
              {queuedSubscription ? maxGiftCopy.queuedReview : instantOnApprove ? paymentCopy.stepInstant : paymentCopy.stepReview}
            </li>
            {!instantOnApprove && (
              <li className={order.status === "activated" ? "done" : ""}>{paymentCopy.stepCode}</li>
            )}
          </ol>

          {order.status === "created" && (
            <div className="payment-pending-card">
              {pendingOrderBlocked && (
                <div className="payment-alert payment-alert-error">
                  <strong>{paymentCopy.otherPlanTitle}</strong>
                  <span>{paymentCopy.otherPlanBody}</span>
                </div>
              )}
              <div className="payment-waiting">
                <ImageUp size={24} />
                <div>
                  <strong>{order.proofRegistered ? paymentCopy.proofRegistered : paymentCopy.proofMissing}</strong>
                  <p>
                    {order.proofRegistered
                      ? paymentCopy.proofReadyHint
                      : paymentCopy.proofMissingHint}
                  </p>
                </div>
                <button type="button" className="payment-icon-button" disabled={Boolean(busy)} onClick={() => refreshStatus()}>
                  <RefreshCw size={16} /> {paymentCopy.refresh}
                </button>
              </div>

              <div className="payment-pending-actions">
                <label className="payment-upload" htmlFor="payment-created-proof-input">
                  <ImageUp size={20} />
                  <span>{proofDataUrl ? paymentCopy.rechooseProof : order.proofRegistered ? paymentCopy.rechooseShort : paymentCopy.chooseProof}</span>
                  <input
                    id="payment-created-proof-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(event) => chooseProof(event.target.files?.[0])}
                  />
                </label>
                {proofDataUrl && (
                  <>
                    <img className="payment-proof-preview" src={proofDataUrl} alt={paymentCopy.proofPreviewAttach} />
                    <button
                      type="button"
                      className="msc-btn msc-btn-ghost payment-wide-button"
                      disabled={Boolean(busy)}
                      onClick={attachProof}
                    >
                      {busy === "attach" && <Loader2 className="payment-spin" size={15} />}
                      {paymentCopy.attachProof}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="msc-btn msc-btn-primary payment-wide-button"
                  disabled={Boolean(busy) || !order.proofRegistered}
                  onClick={finalizePaymentSubmission}
                >
                  {busy === "finalize" && <Loader2 className="payment-spin" size={15} />}
                  {paymentCopy.submitReview}
                </button>

                <div className="payment-pending-footer">
                  <button
                    type="button"
                    className="msc-btn msc-btn-ghost"
                    disabled={Boolean(busy)}
                    onClick={cancelExistingOrder}
                  >
                    {busy === "cancel" && <Loader2 className="payment-spin" size={15} />}
                    {paymentCopy.cancelOrder}
                  </button>
                  <small>{paymentCopy.cancelNote}</small>
                </div>
              </div>
            </div>
          )}

          {order.status === "pending_review" && (advanceStatus || advanceGranted) && (
            <div
              className={`payment-advance-banner${
                // used/limit 由服务端下发，这里在外层已经确认 advanceStatus 非空；
                // ! 只做类型收窄，比较本身和迁移前完全一致。
                !topupKey && advanceStatus && advanceStatus.used! >= advanceStatus.limit! ? " exhausted" : ""
              }`}
            >
              {topupKey ? (
                <>
                  <strong>{paymentCopy.topupAdvanceTitle}</strong>
                  <span>
                    {paymentCopy.topupAdvanceBody(Boolean(advanceStatus?.allModels))}
                  </span>
                </>
              ) : (
                <>
                  <strong>
                    {advanceStatus && advanceStatus.used! >= advanceStatus.limit!
                      ? paymentCopy.advanceUsedUp
                      : paymentCopy.advanceOpened(advanceStatus ? Number(advanceStatus.used) : null, advanceStatus ? Number(advanceStatus.limit) : null)}
                  </strong>
                  <span>
                    {paymentCopy.advanceBody(
                      advanceStatus?.fullPlanAccess ? "full" : advanceStatus?.allModels ? "all" : "default",
                      advanceStatus?.planLabel || planLabel,
                      Boolean(instantOnApprove),
                    )}
                  </span>
                </>
              )}
            </div>
          )}

          {order.status === "pending_review" && (
            <div className="payment-pending-card">
              {pendingOrderBlocked && (
                <div className="payment-alert payment-alert-error">
                  <strong>{paymentCopy.otherPendingTitle}</strong>
                  <span>
                    {paymentCopy.otherPendingBody}
                  </span>
                </div>
              )}

              <div className="payment-waiting">
                <ShieldCheck size={24} />
                <div>
                  <strong>{paymentCopy.reviewTitle}</strong>
                  <p>
                    {paymentCopy.reviewBody(Boolean(instantOnApprove))}
                  </p>
                </div>
                <button type="button" className="payment-icon-button" disabled={Boolean(busy)} onClick={() => refreshStatus()}>
                  <RefreshCw size={16} /> {paymentCopy.refresh}
                </button>
              </div>

              <div className="payment-pending-actions">
                <div className="payment-pending-footer">
                  <button
                    type="button"
                    className="msc-btn msc-btn-ghost"
                    disabled={Boolean(busy)}
                    onClick={cancelExistingOrder}
                  >
                    {busy === "cancel" && <Loader2 className="payment-spin" size={15} />}
                    {paymentCopy.cancelOrder}
                  </button>
                  <small>
                    {paymentCopy.cancelNoteLong}
                  </small>
                </div>
              </div>
            </div>
          )}

          {order.status === "approved" && claimUrl && (
            <div className="payment-approved">
              <ShieldCheck size={28} />
              <h3>{paymentCopy.approvedTitle}</h3>
              <p>{paymentCopy.approvedBody}</p>
              <div className="payment-action-row">
                <a className="msc-btn msc-btn-primary" href={claimUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={15} /> {paymentCopy.openClaim}
                </a>
                <button type="button" className="msc-btn msc-btn-ghost" onClick={() => copyText(claimUrl, paymentCopy.claimCopied) }>
                  <Copy size={15} /> {paymentCopy.copyLink}
                </button>
              </div>
            </div>
          )}

          {order.status === "code_issued" && (
            <div className="payment-code-form">
              <label htmlFor="activation-code">{paymentCopy.enterCode}</label>
              <p>{paymentCopy.enterCodeHint}</p>
              <div className="payment-code-row">
                <input
                  id="activation-code"
                  className="msc-input"
                  value={activationCode}
                  onChange={(event) => setActivationCode(event.target.value.toUpperCase())}
                  placeholder="MSC-XXXX-XXXX"
                  autoComplete="one-time-code"
                  maxLength={13}
                />
                <button type="button" className="msc-btn msc-btn-primary" disabled={Boolean(busy)} onClick={activate}>
                  {busy === "activate" && <Loader2 className="payment-spin" size={15} />}
                  {paymentCopy.activate}
                </button>
              </div>
            </div>
          )}

          {order.status === "expired" && (
            <div className="payment-alert payment-alert-error">
              <strong>{paymentCopy.expiredTitle}</strong>
              <span>{paymentCopy.expiredBody}</span>
              {onNewOrder && <button type="button" className="msc-btn msc-btn-ghost" onClick={onNewOrder}>
                {paymentCopy.newOrder}
              </button>}
            </div>
          )}
        </>
  );
}

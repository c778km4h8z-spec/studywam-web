import { useEffect, useRef, useState } from "react";
import { CheckCircle, Copy, KeyRound, Loader2 } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { createPaymentOperationId, paymentRequest } from "./api.ts";
import { paymentCopy } from "../copy/payment.ts";

// retryable=false：链接本身不完整，重试没有意义。
type ClaimState = { status: "loading" | "success" | "error"; code: string; error: string; retryable?: boolean };

// 兑换成功后用于替换地址栏：抹掉一次性凭证，保留其余路径参数。
export function paymentClaimCleanupTarget(location: { pathname?: string; search?: string; hash?: string }) {
  const searchParams = new URLSearchParams(location.search || "");
  searchParams.delete("payment-claim");
  searchParams.delete("order");
  const search = searchParams.toString();

  return {
    pathname: location.pathname,
    search: search ? `?${search}` : "",
    hash: location.hash || "",
  };
}

export default function PaymentClaimPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const claimToken = params.get("payment-claim") || "";
  const orderId = params.get("order") || "";
  const [state, setState] = useState<ClaimState>({ status: "loading", code: "", error: "" });
  const [copied, setCopied] = useState(false);
  const startedRef = useRef(false);
  const operationIdRef = useRef<string | null>(null);

  const redeem = async () => {
    if (!claimToken || !orderId) {
      setState({ status: "error", code: "", error: paymentCopy.claimIncomplete, retryable: false });
      return;
    }
    if (!operationIdRef.current) operationIdRef.current = createPaymentOperationId();
    setState({ status: "loading", code: "", error: "" });
    try {
      const data = await paymentRequest("redeemClaim", {
        orderId,
        claimToken,
        operationId: operationIdRef.current,
      });
      navigate(paymentClaimCleanupTarget(location), { replace: true });
      setState({ status: "success", code: String(data.activationCode || ""), error: "" });
    } catch (error) {
      setState({ status: "error", code: "", error: (error as Error).message });
    }
  };

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (!claimToken || !orderId) {
      setState({ status: "error", code: "", error: paymentCopy.claimIncomplete, retryable: false });
      return;
    }

    redeem();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claimToken, orderId]);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(state.code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <main className="payment-page payment-claim-page">
      <div className="payment-claim-mark">
        {state.status === "success" ? <CheckCircle size={36} /> : <KeyRound size={36} />}
      </div>
      {state.status === "loading" && (
        <div className="payment-claim-state">
          <Loader2 className="payment-spin" size={22} />
          <h1>{paymentCopy.claimLoading}</h1>
          <p>{paymentCopy.claimLoadingHint}</p>
        </div>
      )}
      {state.status === "success" && (
        <div className="payment-claim-state">
          <h1>{paymentCopy.claimSuccess}</h1>
          <p>{paymentCopy.claimSuccessHint}</p>
          <div className="payment-code-display">{state.code}</div>
          <button type="button" className="payment-primary-button" onClick={copyCode}>
            <Copy size={17} /> {copied ? paymentCopy.copied : paymentCopy.copyCode}
          </button>
          <small>{paymentCopy.claimAccountOnly}</small>
        </div>
      )}
      {state.status === "error" && (
        <div className="payment-claim-state">
          <h1>{paymentCopy.claimFailed}</h1>
          <p role="alert">{state.error}</p>
          {state.error && state.retryable !== false && !/已使用|失效|不完整/.test(state.error) && (
            <button type="button" className="payment-primary-button" onClick={redeem}>
              {paymentCopy.claimRetry}
            </button>
          )}
          <p className="payment-claim-help">{paymentCopy.claimHelp}</p>
        </div>
      )}
    </main>
  );
}

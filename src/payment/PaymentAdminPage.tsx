import Squiggle from "../ui/Squiggle.tsx";
import PencilDefs from "../ui/PencilDefs.tsx";
import { useTimeTheme, type ThemeName } from "../theme.ts";
import PencilFrame from "../ui/PencilFrame.tsx";
import "../paper-utility.css";
import { paperUiCopy } from "../copy/paperUi.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle,
  Eye,
  ArrowLeft,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { createPaymentOperationId, formatPaymentAmount, paymentRequest } from "./api.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import { planForKey, topupForKey } from "../../shared/billing.ts";
import { AUTH_SESSION_MESSAGE } from "../auth/sessionRequest.ts";
import { RootShellMarker } from "../app/rootFlags.ts";

const STATUS_LABEL: Record<string, string> = {
  created: "未提交凭证",
  pending_review: "待审核",
  approved: "已通过，待取码",
  code_issued: "已取码，待激活",
  activated: "已激活",
  rejected: "已退回",
};

// 后端返回的订单字段比这里列的多，管理员页只读这几项；索引签名避免和后端结构绑死。
interface AdminOrder {
  orderId: string;
  status: string;
  paymentKind?: string;
  planKey?: string;
  topupKey?: string;
  amountCents?: unknown;
  currency?: string;
  createdAt?: unknown;
  proofSubmittedAt?: unknown;
  reviewedAt?: unknown;
  rejectionReason?: string;
  hasProof?: boolean;
  advanceTier?: unknown;
  [key: string]: unknown;
}

function formatDate(value: unknown): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value as string));
}

// 新订阅订单在用户最终提交审核后可能已经发放预支额度；批准时后端会跳过
// 激活链接直接开通完整套餐，管理员点「确认到账」前应该知道这一点。
function willActivateInstantly(order: AdminOrder): boolean {
  return order.paymentKind === "new" && Boolean(order.planKey) && order.status === "pending_review";
}

// 旧版升级单、补充包单可能带有 returning 预支字段；新版本不再产生这类预支，
// 这里只保留兼容显示，避免历史订单在管理员界面失去处理入口。
function hasAdvancePending(order: AdminOrder): boolean {
  return Boolean(order.advanceTier) && order.status === "pending_review" && !willActivateInstantly(order);
}

interface PaymentAdminPageProps {
  onBack?: () => void;
  theme?: ThemeName;
}

export default function PaymentAdminPage({ onBack, theme: selectedTheme }: PaymentAdminPageProps) {
  const timeTheme = useTimeTheme();
  const { accessToken, user, refreshSession, clearSession } = useAuth();
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [filter, setFilter] = useState("pending_review");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [proof, setProof] = useState<{ orderId: string; url: string }>({ orderId: "", url: "" });
  const initialLoadStartedRef = useRef(false);
  const operationIdsRef = useRef(new Map<string, string>());
  const paymentAuth = {
    accessToken,
    getSession: refreshSession,
    onAuthRetry: () => setError(AUTH_SESSION_MESSAGE),
    onAuthFailure: clearSession,
  };

  const loadOrders = async ({ quiet = false } = {}) => {
    if (!quiet) setBusy("list");
    setError("");
    try {
      const data = await paymentRequest("listOrders", {}, paymentAuth);
      setOrders((data.orders as AdminOrder[]) || []);
    } catch (requestError) {
      const failure = requestError as Error & { status?: number };
      // 401 已由 fetchWithAuthRetry 先刷新会话；只有会话被明确作废时它才会清掉本机登录，
      // 这里不再额外退出登录，避免一次接口错误把管理员踢下线。
      setError(failure.message);
    } finally {
      if (!quiet) setBusy("");
    }
  };

  useEffect(() => {
    if (initialLoadStartedRef.current) return undefined;
    initialLoadStartedRef.current = true;
    loadOrders();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => loadOrders({ quiet: true }), 20000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken]);

  const visibleOrders = useMemo(() => {
    if (filter === "all") return orders;
    return orders.filter((order) => order.status === filter);
  }, [filter, orders]);

  const pendingCount = orders.filter((order) => order.status === "pending_review").length;

  const operationIdFor = (key: string) => {
    const existing = operationIdsRef.current.get(key);
    if (existing) return existing;
    const operationId = createPaymentOperationId();
    operationIdsRef.current.set(key, operationId);
    return operationId;
  };

  const runOrderAction = async (action: string, orderId: string, payload: Record<string, unknown> = {}) => {
    setBusy(`${action}:${orderId}`);
    setError("");
    const operationKey = `${action}:${orderId}`;
    try {
      await paymentRequest(
        action,
        { orderId, ...payload, operationId: operationIdFor(operationKey) },
        paymentAuth
      );
      operationIdsRef.current.delete(operationKey);
      setProof({ orderId: "", url: "" });
      await loadOrders({ quiet: true });
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setBusy("");
    }
  };

  const viewProof = async (orderId: string) => {
    if (proof.orderId === orderId) {
      setProof({ orderId: "", url: "" });
      return;
    }
    setBusy(`proof:${orderId}`);
    setError("");
    try {
      const data = await paymentRequest("getProof", { orderId }, paymentAuth);
      setProof({ orderId, url: data.proofUrl as string });
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setBusy("");
    }
  };

  const approve = (orderId: string, instant: unknown) => {
    const message = instant
      ? "请先核对微信账单，确认这笔款项已经实际到账。批准后会跳过激活链接，直接给这个账号开通完整套餐额度，确认无误吗？"
      : "请先核对微信账单。确认这笔款项已经实际到账，并批准生成一次性激活链接吗？";
    if (window.confirm(message)) {
      runOrderAction("approve", orderId);
    }
  };

  const reject = (orderId: string) => {
    const reason = window.prompt(paperUiCopy.paymentRejectPrompt, "付款信息暂时无法确认，请重新提交清晰截图");
    if (reason !== null) runOrderAction("reject", orderId, { reason });
  };

  return (
    <main className="payment-page payment-admin-page paper-utility-page paper-desk" data-theme={selectedTheme || timeTheme}>
      <RootShellMarker shell="payment-admin" theme={selectedTheme || timeTheme} />
      <PencilDefs />
      <header className="payment-admin-header">
        <div>
          <h1>付款审核<Squiggle width={100}/></h1>
          <p>{user?.email} · 先核对微信实际到账，再批准一次性激活链接。</p>
        </div>
        <div className="payment-admin-header-actions">
          {onBack && (
            <button type="button" onClick={onBack}>
              <ArrowLeft size={16} /> 返回我的
            </button>
          )}
          <button type="button" onClick={() => loadOrders()} disabled={busy === "list"}>
            <RefreshCw size={16} /> 刷新
          </button>
        </div>
      </header>

      <section className="payment-admin-summary">
        <ShieldCheck size={24} />
        <div>
          <strong>{pendingCount} 笔待审核</strong>
          <span>付款截图只是辅助凭证，必须以你的微信账单实际到账为准。</span>
        </div>
      </section>

      <div className="payment-admin-toolbar">
        <label htmlFor="order-filter">显示订单</label>
        <select id="order-filter" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="pending_review">待审核</option>
          <option value="approved">已通过，待取码</option>
          <option value="code_issued">已取码，待激活</option>
          <option value="activated">已激活</option>
          <option value="rejected">已退回</option>
          <option value="created">未提交凭证</option>
          <option value="all">全部订单</option>
        </select>
        <span>共 {visibleOrders.length} 笔</span>
      </div>

      {error && <div className="payment-admin-error" role="alert">{error}</div>}

      <section className="payment-order-list">
        {busy === "list" && orders.length === 0 ? (
          <div className="payment-admin-empty"><Loader2 className="payment-spin" size={20} /> 正在读取订单…</div>
        ) : visibleOrders.length === 0 ? (
          <div className="payment-admin-empty">当前分类没有订单。</div>
        ) : (
          visibleOrders.map((order) => (
            <article className="payment-admin-order" key={order.orderId}><PencilFrame inset={10} />
              <div className="payment-admin-order-main">
                <div className="payment-admin-order-info">
                  <div className="payment-admin-order-title">
                    <strong>{order.orderId}</strong>
                    <span className={`payment-status status-${order.status}`}>{STATUS_LABEL[order.status] || order.status}</span>
                    {willActivateInstantly(order) && (
                      <span className="payment-admin-instant-tag">通过后直接开通，无需取码</span>
                    )}
                    {hasAdvancePending(order) && (
                      <span className="payment-admin-advance-tag">{paperUiCopy.paymentAdvance}</span>
                    )}
                  </div>
                  <div className="payment-admin-order-amount">{formatPaymentAmount(order.amountCents, order.currency)}</div>
                  <dl>
                    <div>
                      <dt>{order.paymentKind === "topup" ? "补充包" : "方案"}</dt>
                      <dd>
                        {order.paymentKind === "topup"
                          ? topupForKey(order.topupKey)?.label || "补充包"
                          : order.planKey ? planForKey(order.planKey).label : "旧版权益"}
                        {order.paymentKind === "upgrade" ? " · 补差价" : ""}
                      </dd>
                    </div>
                    <div><dt>创建</dt><dd>{formatDate(order.createdAt)}</dd></div>
                    <div><dt>提交凭证</dt><dd>{formatDate(order.proofSubmittedAt)}</dd></div>
                    <div><dt>审核</dt><dd>{formatDate(order.reviewedAt)}</dd></div>
                  </dl>
                  {order.rejectionReason && <p className="payment-admin-reason">退回原因：{order.rejectionReason}</p>}
                </div>
                <div className="payment-admin-order-actions">
                  {order.status === "pending_review" && (
                    <>
                      <button
                        type="button"
                        className="approve msc-btn msc-btn-primary"
                        onClick={() => approve(order.orderId, willActivateInstantly(order))}
                        disabled={Boolean(busy)}
                      >
                        {busy === `approve:${order.orderId}` ? <Loader2 className="payment-spin" size={18} /> : <CheckCircle size={18} />}
                        确认到账，批准
                      </button>
                      <button type="button" className="reject msc-btn msc-btn-secondary" onClick={() => reject(order.orderId)} disabled={Boolean(busy)}>
                        <XCircle size={16} /> 退回
                      </button>
                    </>
                  )}
                  {order.hasProof && order.status !== "activated" && (
                    <button type="button" className="ghost msc-btn msc-btn-text" onClick={() => viewProof(order.orderId)} disabled={Boolean(busy)}>
                      {busy === `proof:${order.orderId}` ? <Loader2 className="payment-spin" size={15} /> : <Eye size={15} />}
                      {proof.orderId === order.orderId ? "收起凭证" : "查看凭证"}
                    </button>
                  )}
                  {["approved", "code_issued"].includes(order.status) && (
                    <button type="button" onClick={() => runOrderAction("resetClaim", order.orderId)} disabled={Boolean(busy)}>
                      <RotateCcw size={15} /> 重新签发链接
                    </button>
                  )}
                </div>
              </div>
              {proof.orderId === order.orderId && proof.url && (
                <div className="payment-admin-proof">
                  <img src={proof.url} alt={`订单 ${order.orderId} 的付款截图`} />
                  <p>请对照微信账单中的到账时间、金额和收款账户；不要只凭截图批准。</p>
                </div>
              )}
            </article>
          ))
        )}
      </section>
    </main>
  );
}

// paymentRequest 只保证返回对象；订单/预支的字段由服务端决定，这里只列渲染用到的几项，
// 其余按索引签名放开，和另外几个页面同一种收法。
export interface PaymentOrder {
  orderId?: string;
  status?: string;
  claimToken?: string;
  proofRegistered?: boolean;
  rejectionReason?: string;
  amountCents?: unknown;
  currency?: string;
  [key: string]: unknown;
}

export interface AdvanceStatus {
  used?: number;
  limit?: number;
  allModels?: boolean;
  fullPlanAccess?: boolean;
  planLabel?: string;
  tier?: unknown;
  [key: string]: unknown;
}


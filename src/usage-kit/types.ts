export interface Page<T> {
  pageNum: number
  pageSize: number
  totalSize: number
  totalPages: number
  contentData: T[]
}

export interface UsageQuery {
  pageNum?: number
  pageSize?: number
  startDate?: string
  endDate?: string
}

export type TransactionSource = 'PAYMENT_ORDER' | 'SUBSCRIPTION_PLAN' | 'USER_SUBSCRIPTION' | 'BENEFIT_CARD' | 'ADMIN_GIFT'

export interface TransactionQuery {
  pageNum?: number
  pageSize?: number
  startTime?: string
  endTime?: string
  type?: 0 | 1
  sourceType?: TransactionSource
  paymentId?: string
}

export interface Balance {
  balance: number
  giftBalance: number
  autoRenew: boolean
  pendingAmount: string
  availableBalance: string
}

export interface Subscription {
  id: string
  code: string
  subscriptionId: string | null
  nameZh: string
  nameEn: string
  descriptionZh: string | null
  descriptionEn: string | null
  planType: 'PAID' | 'FREE'
  billingCycle: 'MONTHLY' | 'YEARLY' | null
  priceAmount: number
  startTime: string | null
  endTime: string | null
  status: 'PUBLISHED' | 'INACTIVE'
  usageLimitRules: Array<{ window: '5h' | '7d', limitAmount: number }>
  modelRules: Array<{ modelId: string, modelName: string, contextWindowSize: number, billingMultiplier: number }>
}

export interface SubscriptionQuota {
  planId: string
  nameZh: string
  nameEn: string
  usage: Partial<Record<'5h' | '7d', { remainingPercentage: number, resetAt: string | null }>>
}

export interface UsageRecord {
  modelId: string
  modelName: string
  cardId: string | null
  cardName: string | null
  keyId: string | null
  keyName: string | null
  occurredAt: number
  originalAmount: string | null
  settledAmount: string
  savingsAmount: string | null
  monthOriginalAmountBefore: string | null
  discountRate: string | null
  tierCharges: Array<{ minOriginalAmount: number, maxOriginalAmount: number | null,
    originalAmount: string, discountRate: string }> | null
}

export interface BalanceTransaction {
  reason: string
  sourceId: string | null
  sourceType: TransactionSource
  amount: number
  balanceBefore: number
  balanceAfter: number
  paymentId: string | null
  originPaymentId: string | null
  fundType: 'CASH' | 'GIFT'
  createTime: string
}

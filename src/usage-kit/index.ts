import { getData, getNullableData, type ClientOptions } from '../core/http.js'
import type { Balance, BalanceTransaction, Page, Subscription, SubscriptionQuota,
  TransactionQuery, UsageQuery, UsageRecord } from './types.js'

export { AgentOSApiError } from '../core/http.js'
export type * from './types.js'

const usagePath = '/api/v1/users/current/usage'
const subscriptionPath = '/api/v1/subscription-plans/current'

export class UsageKitClient {
  constructor(private readonly options: ClientOptions) {}

  getSubscription() {
    return getNullableData<Subscription>(this.options, subscriptionPath)
  }

  getQuota() {
    return getNullableData<SubscriptionQuota>(this.options, subscriptionPath + '/usage')
  }

  getBalance() {
    return getData<Balance>(this.options, '/api/v1/balance')
  }

  getUsageSummary() {
    return getData<{ todayAmount: string, recent7DaysAmount: string }>(this.options, usagePath + '/summary')
  }

  listUsageRecords(query: UsageQuery = {}) {
    return getData<Page<UsageRecord>>(this.options, usagePath, query)
  }

  listTransactions(query: TransactionQuery = {}) {
    return getData<Page<BalanceTransaction>>(this.options, '/api/v1/balance/transactions', query)
  }

  getSavingsSummary() {
    return getData<{ todaySavings: string, weekSavings: string, monthSavings: string }>(
      this.options, usagePath + '/savings/summary')
  }

  listSavingsRecords(query: UsageQuery = {}) {
    return getData<Page<UsageRecord>>(this.options, usagePath + '/savings', query)
  }
}

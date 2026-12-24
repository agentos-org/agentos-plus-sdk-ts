import { UsageKitClient } from 'agentos-plus-sdk-ts/usage'

const [mode = 'summary', page = '1', startDate, endDate] = process.argv.slice(2)
const { AGENTOS_BASE_URL: baseUrl, AGENTOS_ACCESS_TOKEN: accessToken } = process.env
if (!baseUrl || !accessToken) throw new Error('请设置 AGENTOS_BASE_URL 和 AGENTOS_ACCESS_TOKEN')
const usage = new UsageKitClient({ baseUrl, accessToken })

if (mode === 'summary') {
  const [plan, quota, balance, spending, savings] = await Promise.all([
    usage.getSubscription(), usage.getQuota(), usage.getBalance(), usage.getUsageSummary(), usage.getSavingsSummary(),
  ])
  console.log('当前套餐', plan?.nameZh ?? '无')
  console.log('各窗口剩余额度及重置时间', quota?.usage ?? {})
  console.log('余额（分）', balance)
  console.log('消费汇总（分）', spending)
  console.log('节省汇总（分）', savings)
} else if (mode === 'records') {
  const pageNum = Number(page)
  if (!Number.isSafeInteger(pageNum) || pageNum < 1) throw new Error('页码必须是从 1 开始的整数')
  const query = { pageNum, pageSize: 10, startDate, endDate }
  const [records, savings, transactions] = await Promise.all([
    usage.listUsageRecords(query),
    usage.listSavingsRecords(query),
    usage.listTransactions({ pageNum, pageSize: 10, startTime: startDate, endTime: endDate }),
  ])
  for (const [name, result] of [['消费明细', records], ['节省明细', savings], ['余额流水', transactions]]) {
    console.log(name, '页码', result.pageNum, '总条数', result.totalSize)
    console.table(result.contentData)
  }
} else {
  throw new Error('用法：pnpm demo:usage summary 或 pnpm demo:usage records [页码] [起始日期] [结束日期]')
}

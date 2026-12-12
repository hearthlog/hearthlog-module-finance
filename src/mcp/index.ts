/**
 * Finance MCP tools: curated domain queries backed directly by Finance's SQLite repositories (`ReadModelSession`),
 * and one write tool, `finance_account_balance`, to correct what a linked account shows.
 */

import { defineMcpModule, defineMcpTool, Type } from '@hearthlog/sdk/mcp';
import { createRepositories } from '../data/repositories.js';

function isoToday(now: Date, override?: string): string {
    if (override && /^\d{4}-\d{2}-\d{2}$/.test(override)) return override;
    return now.toISOString().slice(0, 10);
}

function yearMonth(now: Date, year?: number, month?: number): { year: number; month: number; ym: string } {
    const resolvedYear = year ?? now.getUTCFullYear();
    const resolvedMonth = month ?? now.getUTCMonth() + 1;
    const ym = `${String(resolvedYear).padStart(4, '0')}-${String(resolvedMonth).padStart(2, '0')}`;
    return { year: resolvedYear, month: resolvedMonth, ym };
}

export default defineMcpModule({
    namespace: 'finance',
    tools: [
        defineMcpTool({
            name: 'assets',
            description: 'List all Finance assets/accounts, linked bank connection states, and total balances by type (asset vs debt).',
            inputSchema: Type.Object({}),
            async execute(_input, ctx) {
                const repos = createRepositories(ctx.session);
                const [assets, assetTotal, debtTotal, bankConnections] = await Promise.all([
                    repos.assets.getAssets(),
                    repos.assets.getSumOfAssetsByType('asset'),
                    repos.assets.getSumOfAssetsByType('debt'),
                    repos.assets.getBankConnections(),
                ]);
                return {
                    totals: {
                        assets: assetTotal,
                        debts: debtTotal,
                        net: assetTotal + debtTotal,
                    },
                    assets,
                    bankConnections,
                };
            },
        }),

        defineMcpTool({
            name: 'outlook',
            description: 'Get Finance cash-flow outlook, upcoming runway points, and bank transaction review backlog.',
            inputSchema: Type.Object({
                today: Type.Optional(Type.String({ description: 'Reference date as YYYY-MM-DD (defaults to today).' })),
                runwayLimit: Type.Optional(Type.Integer({ minimum: 1, maximum: 60, description: 'Max runway points to include (default 14).' })),
            }),
            async execute(input, ctx) {
                const repos = createRepositories(ctx.session);
                const today = isoToday(ctx.now, input.today);
                const [outlook, runway, reviewCounts, reviewBacklog] = await Promise.all([
                    repos.timeline.getOutlook({ today }),
                    repos.timeline.getRunwayPoints({ today, limit: input.runwayLimit ?? 14 }),
                    repos.transactions.countReview(),
                    repos.transactions.reviewBacklog(),
                ]);
                return {
                    today,
                    outlook,
                    runway,
                    review: { ...reviewCounts, oldestPending: reviewBacklog.oldest },
                };
            },
        }),

        defineMcpTool({
            name: 'month_summary',
            description: 'Get monthly income/expense flow, category actuals, and optionally the month\'s transactions.',
            inputSchema: Type.Object({
                year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100, description: 'Four-digit year (defaults to current year).' })),
                month: Type.Optional(Type.Integer({ minimum: 1, maximum: 12, description: 'Month 1-12 (defaults to current month).' })),
                today: Type.Optional(Type.String({ description: 'Reference date as YYYY-MM-DD (defaults to today).' })),
                includeTransactions: Type.Optional(Type.Boolean({ description: 'Include the full list of transactions for the month (default true).' })),
            }),
            async execute(input, ctx) {
                const repos = createRepositories(ctx.session);
                const today = isoToday(ctx.now, input.today);
                const { year, month, ym } = yearMonth(ctx.now, input.year, input.month);
                const includeTransactions = input.includeTransactions ?? true;
                const [flow, categoryActuals, transactions] = await Promise.all([
                    repos.timeline.getMonthFlow({ today, month: ym }),
                    repos.timeline.getCategoryActuals({ today, month: ym }),
                    includeTransactions ? repos.transactions.getTransactions(year, month) : Promise.resolve(undefined),
                ]);
                return {
                    year,
                    month,
                    today,
                    flow,
                    categoryActuals,
                    ...(transactions !== undefined ? { transactions } : {}),
                };
            },
        }),

        defineMcpTool({
            name: 'forecast',
            description: 'Compute projected cash-flow forecast summary (starting assets, month end/low, horizon end/low, and optional daily points).',
            inputSchema: Type.Object({
                year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })),
                month: Type.Optional(Type.Integer({ minimum: 1, maximum: 12 })),
                today: Type.Optional(Type.String({ description: 'Reference date as YYYY-MM-DD (defaults to today).' })),
                includePoints: Type.Optional(Type.Boolean({ description: 'Include daily balance points array (default false).' })),
            }),
            async execute(input, ctx) {
                const repos = createRepositories(ctx.session);
                const today = isoToday(ctx.now, input.today);
                const { year, month } = yearMonth(ctx.now, input.year, input.month);
                const summary = await repos.forecasts.getForecastSummary(year, month, today);
                return {
                    year,
                    month,
                    today,
                    first: summary.first,
                    monthEnd: summary.monthEnd,
                    monthLow: summary.monthLow,
                    end: summary.end,
                    low: summary.low,
                    ...(input.includePoints ? { monthPoints: summary.monthPoints, points: summary.points } : {}),
                };
            },
        }),

        defineMcpTool({
            name: 'budgets',
            description: 'List recurring budget plans with aggregated income/expense totals, and optionally expand one plan\'s items.',
            inputSchema: Type.Object({
                planId: Type.Optional(Type.String({ description: 'Optional budget plan ID to include its income and expense items.' })),
            }),
            async execute(input, ctx) {
                const repos = createRepositories(ctx.session);
                const plans = await repos.budgets.getPlans();
                if (!input.planId) return { plans };
                const [incomeItems, expenseItems] = await Promise.all([
                    repos.budgets.getPlanItems(input.planId, 'income', 'amount-desc'),
                    repos.budgets.getPlanItems(input.planId, 'expense', 'amount-desc'),
                ]);
                return {
                    plans,
                    selectedPlan: {
                        planId: input.planId,
                        incomeItems,
                        expenseItems,
                    },
                };
            },
        }),

        defineMcpTool({
            name: 'past_due',
            description: 'List active transactions whose due date is before today.',
            inputSchema: Type.Object({
                today: Type.Optional(Type.String({ description: 'Reference date as YYYY-MM-DD (defaults to today).' })),
            }),
            async execute(input, ctx) {
                const repos = createRepositories(ctx.session);
                const today = isoToday(ctx.now, input.today);
                const transactions = await repos.transactions.getPastDueTransactions(today);
                return { today, count: transactions.length, transactions };
            },
        }),

        defineMcpTool({
            name: 'account_balance',
            readOnly: false,
            description: 'Correct what one Finance account shows: set its balance (and which balance it is), or clear its unexplained-gap flag. '
                + 'The bank-mail handler keeps following its own balance, so the next bank mail or daily notice sets the balance again. '
                + 'Use dryRun to preview. Find account ids with finance_assets.',
            inputSchema: Type.Object({
                accountId: Type.String({ description: 'The asset id, as finance_assets lists it.' }),
                amount: Type.Optional(Type.Number({ description: 'The balance to show, in the account currency.' })),
                balanceType: Type.Optional(Type.String({ description: 'Which balance it is, e.g. "available" or "after booking". Defaults to "available" when amount is set.' })),
                clearGap: Type.Optional(Type.Boolean({ description: 'Clear the unexplained-gap flag (the gap stays unexplained in the rows).' })),
                dryRun: Type.Optional(Type.Boolean({ description: 'Preview the event without writing it.' })),
            }),
            async execute(input, ctx) {
                const repos = createRepositories(ctx.session);
                const account = (await repos.assets.getAssets()).find((asset) => asset.id === input.accountId);
                if (!account) throw new Error(`No Finance account "${input.accountId}".`);
                if (input.amount === undefined && !input.clearGap) throw new Error('Nothing to change: give amount, clearGap, or both.');
                if (input.amount !== undefined && !Number.isFinite(input.amount)) throw new Error('amount must be a finite number.');

                const payload: Record<string, unknown> = { id: account.id };
                if (input.amount !== undefined) {
                    payload.amount = Math.round(input.amount * 100) / 100;
                    payload.balance_type = input.balanceType ?? 'available';
                    payload.synced_at = ctx.now.toISOString();
                }
                if (input.clearGap) {
                    payload.sync_issue = '';
                    payload.issue_amount = 0;
                }
                const commit = await ctx.commitEvents(
                    [{ id: crypto.randomUUID(), type: 'ASSET_UPDATED', timestamp: ctx.now.getTime(), payload }],
                    { dryRun: input.dryRun, label: `Correct the balance of "${account.name}"` },
                );
                return {
                    account: { id: account.id, name: account.name },
                    before: { amount: account.amount, balance_type: account.balance_type, sync_issue: account.sync_issue, issue_amount: account.issue_amount },
                    change: payload,
                    ...commit,
                };
            },
        }),
    ],
});

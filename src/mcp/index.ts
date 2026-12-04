/**
 * Finance MCP tools: curated read-only domain queries backed directly by
 * Finance's SQLite repositories (`ReadModelSession`).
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
    ],
});

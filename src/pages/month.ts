import { deferPage, type PagePublisher } from '@hearthlog/sdk/runtime';
import type { ModuleLoadEvent } from '@hearthlog/sdk/runtime';
import type { Asset, BankConnection, BankMail } from '../data/assets.js';
import type { BudgetItem } from '@hearthlog/sdk/data';
import type { BudgetItemSort, BudgetPlanSummary } from '../data/budgets.js';
import type { BalanceRange, CategoryActuals, MonthFlow, RunwayPoint, TimelineOutlook } from '../data/finance-timeline.js';
import { queryDatabase } from '@hearthlog/sdk/data';
import { parseBudgetItemSort } from '../data/budgets.js';
import { loadBalanceFloor } from '../finance/floor.js';
import { appClock } from '@hearthlog/sdk/runtime';
import { format } from 'date-fns';

export interface FinancePageData {
    /** The month the endless views open at; today's month opens at Today. */
    year: number;
    month: number;
    today: string;
    outlook: TimelineOutlook;
    /** Lowest and highest balance over all history and every plan: one fixed scale. */
    range: BalanceRange;
    pastRange: BalanceRange;
    /** Projected day-end balance points from today forward for the compact runway sparkline. */
    runway: RunwayPoint[];
    /** Current month's non-transfer income and expense totals for the flow pulse. */
    monthFlow: MonthFlow;
    /** Per-category income/expense totals in the current month for Budget-vs-Actual bars. */
    categoryActuals: CategoryActuals;
    floor: number;
    assets: Asset[];
    assetsSum: number;
    /** Links to banks; a linked asset's state comes from its connection. */
    connections: BankConnection[];
    /** Mails set aside that wait for the user: unread ones and forwarding confirmation codes. */
    mails: BankMail[];
    /** Bank rows waiting for review, and how many were not yet checked against the plans. */
    review: { pending: number; unmatched: number };
    budgetPlans: BudgetPlanSummary[];
    budgetIncomeItems: BudgetItem[];
    budgetExpenseItems: BudgetItem[];
    selectedPlanId: string | null;
    incomeSort: BudgetItemSort | null;
    expenseSort: BudgetItemSort | null;
}

function emptyData(year: number, month: number): FinancePageData {
    return {
        year,
        month,
        today: '',
        outlook: { available: 0, low: { amount: 0, date: '' }, end: 0, endDate: null, lastDone: null },
        range: { min: 0, max: 0 },
        pastRange: { min: 0, max: 0 },
        runway: [],
        monthFlow: { income: 0, expense: 0 },
        categoryActuals: {},
        floor: 0,
        assets: [],
        assetsSum: 0,
        connections: [],
        mails: [],
        review: { pending: 0, unmatched: 0 },
        budgetPlans: [],
        budgetIncomeItems: [],
        budgetExpenseItems: [],
        selectedPlanId: null,
        incomeSort: null,
        expenseSort: null,
    };
}

/** Resolves after the next frame (at once where there are no frames), so work queued by the render runs first. */
function afterPaint(): Promise<void> {
    if (typeof requestAnimationFrame !== 'function') return Promise.resolve();
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

const loadData = async (
    { params, parent, url }: ModuleLoadEvent,
    publish: PagePublisher<FinancePageData>,
): Promise<FinancePageData> => {
    // The layout's load supplies the assets; the route loader receives untyped parent data.
    const { assetsData } = await parent() as { assetsData: Promise<{ assets: Asset[]; assetsSum: number; connections: BankConnection[]; mails: BankMail[] }> };
    const assetsReady = assetsData.then((value) => { publish(value, 'assets'); return value; });
    void assetsReady.catch(() => undefined);
    const now = await appClock.ready();
    const today = format(now, 'yyyy-MM-dd');
    const isBudgetTab = url.searchParams.get('tab') === 'budget';
    const requestedPlanId = url.searchParams.get('plan');
    const incomeSort = parseBudgetItemSort(url.searchParams.get('incomeSort'));
    const expenseSort = parseBudgetItemSort(url.searchParams.get('expenseSort'));

    const year = Number(params.year ?? 0);
    const month = Number(params.month ?? 0);
    const currentMonth = today.slice(0, 7);

    // The transaction list opens first: it needs only today, where done history ends, the money available now, the
    // floor and the review count, all cheap reads. The months it shows load their own rows.
    const [floor, basics, review] = await Promise.all([
        loadBalanceFloor(),
        queryDatabase((repositories) => repositories.timeline.getListBasics({ today })),
        queryDatabase((repositories) => repositories.transactions.countReview()),
    ]);
    const listOutlook = { ...emptyData(year, month).outlook, available: basics.available, lastDone: basics.lastDone };
    publish({ year, month, today, floor, review, outlook: listOutlook, incomeSort, expenseSort }, 'list');
    // Let the list ask for its first months before the summaries fill the database queue.
    await afterPaint();

    // The summaries span all months: outlook, range and runway share one read of the day-end balances.
    const [{ assets, assetsSum, connections, mails }, result] = await Promise.all([
        assetsReady,
        queryDatabase(async (repositories) => {
            const [overview, pastRange, monthFlow, budgetPlans, categoryActuals] = await Promise.all([
                repositories.timeline.getOverview({ today }),
                repositories.timeline.getPastRange({ today }),
                repositories.timeline.getMonthFlow({ today, month: currentMonth }),
                isBudgetTab ? repositories.budgets.getPlans() : Promise.resolve([] as BudgetPlanSummary[]),
                isBudgetTab ? repositories.timeline.getCategoryActuals({ today, month: currentMonth }) : Promise.resolve({} as CategoryActuals),
            ]);
            const selectedPlan = budgetPlans.find((plan) => plan.id === requestedPlanId) ?? budgetPlans[0];
            const [budgetIncomeItems, budgetExpenseItems] = selectedPlan
                ? await Promise.all([
                    repositories.budgets.getPlanItems(selectedPlan.id, 'income', incomeSort),
                    repositories.budgets.getPlanItems(selectedPlan.id, 'expense', expenseSort),
                ])
                : [[], []];
            return { ...overview, pastRange, monthFlow, categoryActuals, budgetPlans, budgetIncomeItems, budgetExpenseItems, selectedPlanId: selectedPlan ? selectedPlan.id : null };
        }),
    ]);

    return { year, month, today, floor, review, assets, assetsSum, connections, mails, incomeSort, expenseSort, ...result };
};

export const load = (event: ModuleLoadEvent) => {
    event.depends('app:transactions');
    event.depends('app:budgets');
    return deferPage<FinancePageData>(
        event,
        emptyData(Number(event.params.year ?? 0), Number(event.params.month ?? 0)),
        (publish) => loadData(event, publish),
    );
};

import { sql, type RawBuilder } from 'kysely';
import type { ReadModelSession } from '@hearthlog/sdk/data';
import { withTimeout } from '@hearthlog/sdk/data';
import { isPaused, isTransfer } from './counting.js';
import type { TimelineKind, TimelineSection, TimelineShow } from '../finance/timeline.js';

/**
 * Reads for the endless Finance timeline. Every running balance, grouping,
 * low point and total is computed here in SQLite; the page only lays the rows
 * out and asks for the months that scroll into view.
 *
 * Balance model: current assets plus every plan. A plan is an active row
 * dated today or later. A row is done once it is marked done or its day has
 * passed: done rows are history that assets already reflect, so they never
 * move a balance ahead. After the last plan the balance stays constant.
 *
 * Past balances are not stored. They are worked back from today's assets by
 * undoing the done rows up to today, so a payment missing from the list shifts
 * everything before it. They are only drawn as the dotted line, never shown as
 * a figure. Rows marked done ahead of their day are left out of it.
 *
 * Two kinds of plan stay in the list but move no balance (see `counting.ts`):
 * a transfer between the user's own accounts, and a paused plan, one a bank row
 * names as its likely match. Transfers never count as income or expenses.
 */

const DB_TIMEOUT_MS = 5000;

export interface TimelineRow {
    id: string;
    name: string;
    amount: number;
    date: string;
    category: string;
    status: 'active' | 'archived';
    kind: TimelineKind;
    section: TimelineSection;
    /** Running balance after this row for plans that move it; null for done rows, transfers and paused plans. */
    balanceAfter: number | null;
    /** Balance after this done row, worked back from today; null for plans, transfers and rows done ahead of their day. */
    pastBalance: number | null;
    /** A plan a bank row looks like it paid: shown dimmed, out of the forecast until confirmed or declined. */
    paused: boolean;
    /** The account the row belongs to; empty for rows kept by hand. */
    assetId: string;
    /** `new` for a bank row nobody has looked at yet. */
    review: string;
    /** First visible row of its day within its section. */
    firstOfDay: boolean;
    /** The last plan of the day with the lowest balance ahead. */
    isLow: boolean;
}

export interface TimelineMonth {
    month: string;
    /** Income and expenses of the rows the month's header describes. */
    income: number;
    expense: number;
    /** Projected balance entering the month: available now up to today's month. */
    start: number;
    /** Projected balance after the month's plans. */
    end: number;
    /** Balance entering the month, worked back from today; null after today's month and when nothing happened before it. */
    opening: number | null;
}

export interface TimelineOutlook {
    available: number;
    /** Lowest end-of-day balance across every plan ahead (today when nothing dips). */
    low: { amount: number; date: string };
    /** Balance after the last plan. */
    end: number;
    /** Day of the last plan; null when nothing is planned. */
    endDate: string | null;
    /** Day of the latest done row, which is ahead of today when marked done early; null when nothing is done. */
    lastDone: string | null;
}

export interface BalanceRange {
    min: number;
    max: number;
}

export interface RunwayPoint {
    date: string;
    balance: number;
    isToday?: boolean;
}

export interface MonthFlow {
    income: number;
    expense: number;
}

export type CategoryActuals = Record<string, { income: number; expense: number }>;

export interface TimelineRowsOptions {
    today: string;
    start: string;
    end: string;
    show?: TimelineShow;
    /** The lowest point is searched from today through this day (all plans when omitted). */
    lowThrough?: string;
    limit?: number;
}

const FAR_FUTURE = '9999-12-31';

function toNumber(value: unknown): number {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

function toNullableNumber(value: unknown): number | null {
    return value === null || value === undefined ? null : toNumber(value);
}

/** Shared CTEs: typed transactions and the current asset total. */
function baseCtes(session: ReadModelSession, today: string): RawBuilder<unknown> {
    return sql`
        typed AS (
            SELECT
                id,
                COALESCE(name, '') AS name,
                amount,
                substr(trim(due_date), 1, 10) AS day,
                COALESCE(NULLIF(transaction_category, ''), 'unknown') AS category,
                CASE WHEN transaction_status = 'archived' THEN 'archived' ELSE 'active' END AS status,
                CASE
                    WHEN transaction_status = 'archived' OR substr(trim(due_date), 1, 10) < ${today} THEN 'done'
                    ELSE 'planned'
                END AS kind,
                CASE WHEN ${isTransfer('transactions')} THEN 1 ELSE 0 END AS transfer,
                CASE WHEN transaction_status <> 'archived' AND substr(trim(due_date), 1, 10) >= ${today}
                    AND ${isPaused(session, 'transactions')} THEN 1 ELSE 0 END AS paused,
                COALESCE(asset_id, '') AS asset_id,
                COALESCE(review, '') AS review,
                COALESCE(created_at, '') AS created_at
            FROM ${session.table('transactions')} AS transactions
        ),
        counted AS (
            SELECT * FROM typed WHERE kind = 'planned' AND transfer = 0 AND paused = 0
        ),
        past AS (
            SELECT * FROM typed WHERE kind = 'done' AND transfer = 0 AND day <= ${today}
        ),
        asset_total AS (
            SELECT COALESCE(SUM(amount + COALESCE(overdraft, 0)), 0) AS amount
            FROM ${session.table('assets')} AS assets
            WHERE asset_type = 'asset'
        )`;
}

/** A year back is enough to scale the line; older balances may run along its edge. */
const PAST_RANGE = '-12 months';

/** End-of-day balances on every day with plans. Must follow `WITH`. */
function dayEndCtes(session: ReadModelSession, today: string): RawBuilder<unknown> {
    return sql`
        ${baseCtes(session, today)},
        planned_days AS (
            SELECT day, SUM(amount) AS amount FROM counted GROUP BY day
        ),
        day_end AS (
            SELECT day, (SELECT amount FROM asset_total) + SUM(amount) OVER (
                ORDER BY day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS balance
            FROM planned_days
        )`;
}

export function createTimelineRepository(session: ReadModelSession) {
    return {
        /** Ordered rows for a window: done up to Today, then the rest with running balances for plans. */
        async getRows(options: TimelineRowsOptions): Promise<TimelineRow[]> {
            const { today, start, end, show = 'planned', limit } = options;
            const lowThrough = options.lowThrough ?? FAR_FUTURE;
            const result = await withTimeout(
                session.execute(sql<{
                    id: string; name: string; amount: unknown; date: string; category: string; status: string;
                    kind: TimelineKind; section: unknown; balance_after: unknown; past_balance: unknown; first_of_day: unknown; is_low: unknown; paused: unknown; asset_id: unknown; review: unknown;
                }>`
                    WITH ${baseCtes(session, today)},
                    running AS (
                        SELECT
                            id,
                            day,
                            (SELECT amount FROM asset_total) + SUM(amount) OVER (
                                ORDER BY day, created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                            ) AS balance_after,
                            ROW_NUMBER() OVER (PARTITION BY day ORDER BY created_at DESC, id DESC) AS from_day_end
                        FROM counted
                        WHERE day <= max(${lowThrough}, ${end})
                    ),
                    past_running AS (
                        SELECT
                            id,
                            (SELECT amount FROM asset_total)
                                - COALESCE((SELECT SUM(amount) FROM past WHERE day > ${end}), 0)
                                - COALESCE(SUM(amount) OVER (
                                    ORDER BY day DESC, created_at DESC, id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                                ), 0) AS past_balance
                        FROM past
                        WHERE day >= ${start} AND day <= ${end}
                    ),
                    low_day AS (
                        SELECT day FROM running
                        WHERE from_day_end = 1 AND day <= ${lowThrough} AND balance_after < (SELECT amount FROM asset_total)
                        ORDER BY balance_after ASC, day ASC
                        LIMIT 1
                    ),
                    placed AS (
                        SELECT
                            typed.*,
                            CASE WHEN typed.kind = 'done' AND typed.day <= ${today} THEN 0 ELSE 1 END AS section
                        FROM typed
                        WHERE (${show} = 'all' OR typed.kind = ${show}) AND typed.day >= ${start} AND typed.day <= ${end}
                    )
                    SELECT
                        placed.id,
                        placed.name,
                        placed.amount,
                        placed.day AS date,
                        placed.category,
                        placed.status,
                        placed.kind,
                        placed.section,
                        placed.paused,
                        placed.asset_id,
                        placed.review,
                        running.balance_after,
                        past_running.past_balance,
                        ROW_NUMBER() OVER (
                            PARTITION BY placed.section, placed.day ORDER BY placed.created_at, placed.id
                        ) = 1 AS first_of_day,
                        CASE WHEN running.from_day_end = 1 AND running.day = (SELECT day FROM low_day)
                            THEN 1 ELSE 0 END AS is_low
                    FROM placed
                    LEFT JOIN running ON running.id = placed.id
                    LEFT JOIN past_running ON past_running.id = placed.id
                    ORDER BY placed.section, placed.day, placed.created_at, placed.id
                    ${limit ? sql`LIMIT ${limit}` : sql``}
                `),
                DB_TIMEOUT_MS,
                'Timeline query timed out',
            );
            return result.rows.map((row) => ({
                id: String(row.id),
                name: String(row.name ?? ''),
                amount: toNumber(row.amount),
                date: String(row.date),
                category: String(row.category),
                status: row.status === 'archived' ? 'archived' : 'active',
                kind: row.kind,
                section: toNumber(row.section) as TimelineSection,
                balanceAfter: toNullableNumber(row.balance_after),
                pastBalance: toNullableNumber(row.past_balance),
                paused: toNumber(row.paused) === 1,
                assetId: String(row.asset_id ?? ''),
                review: String(row.review ?? ''),
                firstOfDay: toNumber(row.first_of_day) === 1,
                isLow: toNumber(row.is_low) === 1,
            }));
        },

        /**
         * Income and expenses, and the projected balance around them, for every
         * month from `from` to `to`. The flows count what the month's header
         * describes: done rows under Done, plans under Planned, and under All
         * done rows before today's month and plans from it on.
         */
        async getMonths(options: { today: string; from: string; to: string; show?: TimelineShow }): Promise<TimelineMonth[]> {
            const { today, from, to, show = 'planned' } = options;
            const result = await withTimeout(
                session.execute(sql<{ month: string; income: unknown; expense: unknown; start_balance: unknown; end_balance: unknown; opening: unknown }>`
                    WITH RECURSIVE ${baseCtes(session, today)},
                    months(month) AS (
                        SELECT substr(${from}, 1, 7)
                        UNION ALL
                        SELECT strftime('%Y-%m', date(month || '-01', '+1 month')) FROM months
                        WHERE month < substr(${to}, 1, 7)
                    ),
                    month_flows AS (
                        SELECT
                            substr(day, 1, 7) AS month,
                            SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS income,
                            SUM(CASE WHEN amount < 0 THEN amount ELSE 0 END) AS expense
                        FROM typed
                        WHERE day >= ${from} AND day <= ${to} AND transfer = 0 AND paused = 0 AND CASE ${show}
                            WHEN 'all' THEN kind = 'planned' OR substr(day, 1, 7) < substr(${today}, 1, 7)
                            ELSE kind = ${show}
                        END
                        GROUP BY substr(day, 1, 7)
                    )
                    SELECT
                        months.month,
                        COALESCE(month_flows.income, 0) AS income,
                        COALESCE(month_flows.expense, 0) AS expense,
                        (SELECT amount FROM asset_total) + COALESCE((
                            SELECT SUM(amount) FROM counted WHERE substr(day, 1, 7) < months.month
                        ), 0) AS start_balance,
                        (SELECT amount FROM asset_total) + COALESCE((
                            SELECT SUM(amount) FROM counted WHERE substr(day, 1, 7) <= months.month
                        ), 0) AS end_balance,
                        CASE WHEN months.month <= substr(${today}, 1, 7) AND months.month > (SELECT substr(MIN(day), 1, 7) FROM past)
                            THEN (SELECT amount FROM asset_total) - COALESCE((
                                SELECT SUM(amount) FROM past WHERE substr(day, 1, 7) >= months.month
                            ), 0) END AS opening
                    FROM months
                    LEFT JOIN month_flows ON month_flows.month = months.month
                    ORDER BY months.month
                `),
                DB_TIMEOUT_MS,
                'Timeline months query timed out',
            );
            return result.rows.map((month) => ({
                month: String(month.month),
                income: toNumber(month.income),
                expense: toNumber(month.expense),
                start: toNumber(month.start_balance),
                end: toNumber(month.end_balance),
                opening: toNullableNumber(month.opening),
            }));
        },

        /** Available now, the lowest balance across every plan ahead, the balance after the last plan and the latest done day. */
        async getOutlook(options: { today: string }): Promise<TimelineOutlook> {
            const { today } = options;
            const result = await withTimeout(
                session.execute(sql<{ available: unknown; low_amount: unknown; low_date: unknown; end_balance: unknown; end_date: unknown; last_done: unknown }>`
                    WITH ${dayEndCtes(session, today)},
                    lowest AS (
                        SELECT day, balance FROM day_end ORDER BY balance ASC, day ASC LIMIT 1
                    )
                    SELECT
                        (SELECT amount FROM asset_total) AS available,
                        CASE WHEN (SELECT balance FROM lowest) < (SELECT amount FROM asset_total)
                            THEN (SELECT balance FROM lowest) ELSE (SELECT amount FROM asset_total) END AS low_amount,
                        CASE WHEN (SELECT balance FROM lowest) < (SELECT amount FROM asset_total)
                            THEN (SELECT day FROM lowest) ELSE ${today} END AS low_date,
                        (SELECT amount FROM asset_total) + COALESCE((SELECT SUM(amount) FROM planned_days), 0) AS end_balance,
                        (SELECT MAX(day) FROM planned_days) AS end_date,
                        (SELECT MAX(day) FROM typed WHERE kind = 'done') AS last_done
                `),
                DB_TIMEOUT_MS,
                'Timeline outlook query timed out',
            );
            const row = result.rows[0];
            return {
                available: toNumber(row?.available),
                low: { amount: toNumber(row?.low_amount), date: row?.low_date ? String(row.low_date) : today },
                end: toNumber(row?.end_balance),
                endDate: row?.end_date ? String(row.end_date) : null,
                lastDone: row?.last_done ? String(row.last_done) : null,
            };
        },

        /** Lowest and highest balance from now through every plan: available now and each plan day's end. */
        async getRange(options: { today: string }): Promise<BalanceRange> {
            const { today } = options;
            const result = await withTimeout(
                session.execute(sql<{ min_balance: unknown; max_balance: unknown }>`
                    WITH ${dayEndCtes(session, today)}
                    SELECT
                        min(COALESCE((SELECT MIN(balance) FROM day_end), amount), amount) AS min_balance,
                        max(COALESCE((SELECT MAX(balance) FROM day_end), amount), amount) AS max_balance
                    FROM asset_total
                `),
                DB_TIMEOUT_MS,
                'Timeline range query timed out',
            );
            const row = result.rows[0];
            return { min: toNumber(row?.min_balance), max: toNumber(row?.max_balance) };
        },

        /** Lowest and highest end-of-day balance of the past year, worked back from what is available now. */
        async getPastRange(options: { today: string }): Promise<BalanceRange> {
            const { today } = options;
            const result = await withTimeout(
                session.execute(sql<{ min_balance: unknown; max_balance: unknown }>`
                    WITH ${baseCtes(session, today)},
                    past_days AS (
                        SELECT day, SUM(amount) AS amount FROM past WHERE day >= date(${today}, ${PAST_RANGE}) GROUP BY day
                    ),
                    past_end AS (
                        SELECT (SELECT amount FROM asset_total) - COALESCE(SUM(amount) OVER (
                            ORDER BY day DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                        ), 0) AS balance
                        FROM past_days
                    )
                    SELECT
                        COALESCE((SELECT MIN(balance) FROM past_end), amount) AS min_balance,
                        COALESCE((SELECT MAX(balance) FROM past_end), amount) AS max_balance
                    FROM asset_total
                `),
                DB_TIMEOUT_MS,
                'Timeline past range query timed out',
            );
            const row = result.rows[0];
            return { min: toNumber(row?.min_balance), max: toNumber(row?.max_balance) };
        },

        /** Day-end projected balance points from today forward for the compact runway sparkline. */
        async getRunwayPoints(options: { today: string; limit?: number }): Promise<RunwayPoint[]> {
            const { today, limit = 60 } = options;
            const result = await withTimeout(
                session.execute(sql<{ day: string; balance: unknown; is_today: unknown }>`
                    WITH ${dayEndCtes(session, today)}
                    SELECT ${today} AS day, (SELECT amount FROM asset_total) AS balance, 1 AS is_today
                    UNION ALL
                    SELECT day, balance, 0 AS is_today FROM (
                        SELECT day, balance FROM day_end ORDER BY day ASC LIMIT ${limit}
                    )
                `),
                DB_TIMEOUT_MS,
                'Timeline runway query timed out',
            );
            const points: RunwayPoint[] = [];
            for (const row of result.rows) {
                const date = String(row.day);
                const balance = toNumber(row.balance);
                const isToday = toNumber(row.is_today) === 1;
                if (points.length > 0 && points[points.length - 1].date === date) {
                    points[points.length - 1] = { date, balance, isToday: points[points.length - 1].isToday || isToday };
                } else {
                    points.push({ date, balance, isToday });
                }
            }
            return points;
        },

        /**
         * The outlook, the balance range and the runway from one read: the three need the same day-end balances, which
         * SQLite works out once here (a CTE used more than once is materialized) instead of once per question.
         */
        async getOverview(options: { today: string; runwayLimit?: number }): Promise<{ outlook: TimelineOutlook; range: BalanceRange; runway: RunwayPoint[] }> {
            const { today, runwayLimit = 60 } = options;
            const result = await withTimeout(
                session.execute(sql<{
                    part: string; day: unknown; balance: unknown; available: unknown; low_balance: unknown; low_day: unknown;
                    end_balance: unknown; end_date: unknown; last_done: unknown; min_balance: unknown; max_balance: unknown;
                }>`
                    WITH ${dayEndCtes(session, today)},
                    lowest AS (
                        SELECT day, balance FROM day_end ORDER BY balance ASC, day ASC LIMIT 1
                    ),
                    runway AS (
                        SELECT day, balance FROM day_end ORDER BY day ASC LIMIT ${runwayLimit}
                    )
                    SELECT
                        'summary' AS part, NULL AS day, NULL AS balance,
                        (SELECT amount FROM asset_total) AS available,
                        (SELECT balance FROM lowest) AS low_balance,
                        (SELECT day FROM lowest) AS low_day,
                        (SELECT amount FROM asset_total) + COALESCE((SELECT SUM(amount) FROM planned_days), 0) AS end_balance,
                        (SELECT MAX(day) FROM planned_days) AS end_date,
                        (SELECT MAX(day) FROM typed WHERE kind = 'done') AS last_done,
                        (SELECT MIN(balance) FROM day_end) AS min_balance,
                        (SELECT MAX(balance) FROM day_end) AS max_balance
                    UNION ALL
                    SELECT 'runway', day, balance, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM runway
                `),
                DB_TIMEOUT_MS,
                'Timeline overview query timed out',
            );
            const summary = result.rows.find((row) => row.part === 'summary');
            const available = toNumber(summary?.available);
            const lowBalance = summary?.low_balance === null || summary?.low_balance === undefined ? null : toNumber(summary.low_balance);
            const dips = lowBalance !== null && lowBalance < available;
            const outlook: TimelineOutlook = {
                available,
                low: dips ? { amount: lowBalance, date: String(summary!.low_day) } : { amount: available, date: today },
                end: toNumber(summary?.end_balance),
                endDate: summary?.end_date ? String(summary.end_date) : null,
                lastDone: summary?.last_done ? String(summary.last_done) : null,
            };
            const lowest = summary?.min_balance === null || summary?.min_balance === undefined ? available : toNumber(summary.min_balance);
            const highest = summary?.max_balance === null || summary?.max_balance === undefined ? available : toNumber(summary.max_balance);
            const range: BalanceRange = { min: Math.min(lowest, available), max: Math.max(highest, available) };
            const runway: RunwayPoint[] = [{ date: today, balance: available, isToday: true }];
            const days = result.rows.filter((row) => row.part === 'runway')
                .map((row) => ({ date: String(row.day), balance: toNumber(row.balance) }))
                .sort((left, right) => left.date.localeCompare(right.date));
            for (const { date, balance } of days) {
                const last = runway[runway.length - 1]!;
                if (last.date === date) runway[runway.length - 1] = { date, balance, isToday: last.isToday || false };
                else runway.push({ date, balance, isToday: false });
            }
            return { outlook, range, runway };
        },

        /** What the transaction list needs to open: the money available now and the latest done day. Two cheap reads. */
        async getListBasics(options: { today: string }): Promise<{ available: number; lastDone: string | null }> {
            const { today } = options;
            const result = await withTimeout(
                session.execute(sql<{ available: unknown; last_done: unknown }>`
                    WITH ${baseCtes(session, today)}
                    SELECT
                        (SELECT amount FROM asset_total) AS available,
                        (SELECT MAX(day) FROM typed WHERE kind = 'done') AS last_done
                `),
                DB_TIMEOUT_MS,
                'Timeline list query timed out',
            );
            const row = result.rows[0];
            return { available: toNumber(row?.available), lastDone: row?.last_done ? String(row.last_done) : null };
        },

        /** Total non-transfer income and expense in a single calendar month (`YYYY-MM`). */
        async getMonthFlow(options: { today: string; month: string }): Promise<MonthFlow> {
            const { today, month } = options;
            const result = await withTimeout(
                session.execute(sql<{ income: unknown; expense: unknown }>`
                    WITH ${baseCtes(session, today)}
                    SELECT
                        COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS income,
                        COALESCE(SUM(CASE WHEN amount < 0 THEN amount ELSE 0 END), 0) AS expense
                    FROM typed
                    WHERE substr(day, 1, 7) = ${month} AND transfer = 0 AND paused = 0
                `),
                DB_TIMEOUT_MS,
                'Timeline month flow query timed out',
            );
            const row = result.rows[0];
            return {
                income: toNumber(row?.income),
                expense: toNumber(row?.expense),
            };
        },

        /** Actual + planned non-transfer totals per category for a calendar month (`YYYY-MM`). */
        async getCategoryActuals(options: { today: string; month: string }): Promise<CategoryActuals> {
            const { today, month } = options;
            const result = await withTimeout(
                session.execute(sql<{ category: string; income: unknown; expense: unknown }>`
                    WITH ${baseCtes(session, today)}
                    SELECT
                        category,
                        COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) AS income,
                        COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) AS expense
                    FROM typed
                    WHERE substr(day, 1, 7) = ${month} AND transfer = 0 AND paused = 0
                    GROUP BY category
                `),
                DB_TIMEOUT_MS,
                'Category actuals query timed out',
            );
            const actuals: CategoryActuals = {};
            for (const row of result.rows) {
                actuals[String(row.category)] = {
                    income: toNumber(row.income),
                    expense: toNumber(row.expense),
                };
            }
            return actuals;
        },
    };
}

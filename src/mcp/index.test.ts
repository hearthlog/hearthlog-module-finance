import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { Kysely, SqliteDialect } from 'kysely';
import {
    ASSET_DDL,
    BANK_CONNECTION_DDL,
    BUDGET_ITEM_DDL,
    BUDGET_PLAN_DDL,
    TRANSACTION_DDL,
} from '@hearthlog/sdk/data';
import { createReadModelSession, type ReadModelDatabase } from '@hearthlog/sdk/testing';
import financeMcp from './index.js';

const databases: Array<Kysely<ReadModelDatabase>> = [];
afterEach(async () => {
    await Promise.all(databases.splice(0).map((database) => database.destroy()));
});

function wrap(statement: StatementSync, query: string) {
    return {
        reader: /^\s*(?:PRAGMA|SELECT|WITH|EXPLAIN)\b/i.test(query),
        all: (parameters: ReadonlyArray<unknown>) => statement.all(...(parameters as SQLInputValue[])),
        run: (parameters: ReadonlyArray<unknown>) => statement.run(...(parameters as SQLInputValue[])),
        iterate: (parameters: ReadonlyArray<unknown>) => statement.iterate(...(parameters as SQLInputValue[])),
    };
}

function createFixture() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(ASSET_DDL);
    sqlite.exec(BANK_CONNECTION_DDL);
    sqlite.exec(TRANSACTION_DDL);
    sqlite.exec(BUDGET_PLAN_DDL);
    sqlite.exec(BUDGET_ITEM_DDL);

    sqlite.prepare(
        `INSERT INTO assets (tenant_id, log_id, id, name, amount, asset_type, overdraft) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('t1', 'l1', 'a1', 'Checking', 50_000, 'asset', 0);
    sqlite.prepare(
        `INSERT INTO assets (tenant_id, log_id, id, name, amount, asset_type, overdraft) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('t1', 'l1', 'd1', 'Mortgage', -10_000, 'debt', 0);
    // Other log row must remain invisible to scoped session.
    sqlite.prepare(
        `INSERT INTO assets (tenant_id, log_id, id, name, amount, asset_type, overdraft) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run('t1', 'other-log', 'a2', 'Hidden', 999_999, 'asset', 0);

    sqlite.prepare(
        `INSERT INTO transactions (tenant_id, log_id, id, name, amount, due_date, transaction_status, transaction_category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('t1', 'l1', 'tx1', 'Salary', 80_000, '2026-12-01', 'archived', 'income');
    sqlite.prepare(
        `INSERT INTO transactions (tenant_id, log_id, id, name, amount, due_date, transaction_status, transaction_category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('t1', 'l1', 'tx2', 'Overdue bill', -1_500, '2026-12-02', 'active', 'bills');

    sqlite.prepare(
        `INSERT INTO budget_plans (tenant_id, log_id, id, name) VALUES (?, ?, ?, ?)`,
    ).run('t1', 'l1', 'bp1', 'Monthly baseline');
    sqlite.prepare(
        `INSERT INTO budget_items (tenant_id, log_id, id, plan_id, name, amount, item_type, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('t1', 'l1', 'bi1', 'bp1', 'Rent', 25_000, 'expense', 'housing');

    const db = new Kysely<ReadModelDatabase>({
        dialect: new SqliteDialect({
            database: {
                close: () => sqlite.close(),
                prepare: (query: string) => wrap(sqlite.prepare(query), query),
            } as never,
        }),
    });
    databases.push(db);

    const scope = { tenantId: 't1', logId: 'l1' };
    const now = new Date('2026-12-04T12:00:00.000Z');
    const session = createReadModelSession(db, {
        schema: 'main',
        scope,
        view: { effectiveNow: now.toISOString() },
    });
    return { session, scope, view: session.view, now, mode: 'read' as const };
}

describe('finance MCP tools', () => {
    it('returns scoped assets, past-due transactions, and budget plans through Finance repositories', async () => {
        expect(financeMcp.namespace).toBe('finance');
        const byName = new Map(financeMcp.tools.map((tool) => [tool.name, tool]));
        const ctx = createFixture();

        const assets = (await byName.get('assets')!.execute({}, ctx)) as {
            totals: { assets: number; debts: number; net: number };
            assets: Array<{ id: string }>;
        };
        expect(assets.assets.map((row) => row.id)).toEqual(['a1', 'd1']);
        expect(assets.totals).toEqual({ assets: 50_000, debts: -10_000, net: 40_000 });

        const pastDue = (await byName.get('past_due')!.execute({ today: '2026-12-04' }, ctx)) as {
            count: number;
            transactions: Array<{ id: string }>;
        };
        expect(pastDue.count).toBe(1);
        expect(pastDue.transactions[0]!.id).toBe('tx2');

        const budgets = (await byName.get('budgets')!.execute({ planId: 'bp1' }, ctx)) as {
            plans: Array<{ id: string; expense_total: number }>;
            selectedPlan: { expenseItems: Array<{ name: string; amount: number }> };
        };
        expect(budgets.plans).toHaveLength(1);
        expect(budgets.plans[0]!.expense_total).toBe(25_000);
        expect(budgets.selectedPlan.expenseItems[0]!.name).toBe('Rent');
    });

    it("corrects one account's balance through a single undoable event, and refuses an unknown account", async () => {
        const tool = financeMcp.tools.find((entry) => entry.name === 'account_balance')!;
        expect(tool.readOnly).toBe(false);
        const committed: Array<{ events: unknown[]; options: unknown }> = [];
        const ctx = {
            ...createFixture(),
            mode: 'write' as const,
            async commitEvents(events: unknown[], options: unknown) {
                committed.push({ events, options });
                return { dryRun: false, committed: true, logId: 'l1', actionId: 'act', eventCount: events.length, eventIds: [], headVersion: 1 };
            },
            gatewayFetch: async () => new Response(null),
        };
        const result = (await tool.execute({ accountId: 'a1', amount: 38357.164, clearGap: true }, ctx as never)) as { before: { amount: number } };
        expect(result.before.amount).toBe(50_000);
        expect(committed).toHaveLength(1);
        expect(committed[0]!.events).toMatchObject([{
            type: 'ASSET_UPDATED',
            payload: { id: 'a1', amount: 38357.16, balance_type: 'available', sync_issue: '', issue_amount: 0, synced_at: '2026-12-04T12:00:00.000Z' },
        }]);
        await expect(tool.execute({ accountId: 'a2', amount: 1 }, ctx as never)).rejects.toThrow('No Finance account');
        await expect(tool.execute({ accountId: 'a1' }, ctx as never)).rejects.toThrow('Nothing to change');
    });
});

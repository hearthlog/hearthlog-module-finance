import { describe, expect, it } from 'vitest';
import type { Asset, Counterparty, Transaction } from '@hearthlog/sdk/data';
import { createProjectionTestDatabase } from '@hearthlog/sdk/testing';
import { bankDetails, legacyDetails, withDetails } from './bank-details.js';
import { accountKey } from './account-keys.js';
import {
    blankParty,
    buildHistory,
    combineParty,
    directory,
    emptyFilter,
    partyCandidates,
    partyStats,
    search,
    suggestedParties,
    validPair,
} from './history.js';
import { confirmTransfer, unpair } from './review-commands.js';

const today = '2026-12-26';
const assets = [
    { id: 'a', name: 'Current', account_hash: accountKey('123456702/0300') },
    { id: 'b', name: 'Savings', account_hash: accountKey('123456710/3030') },
] as Asset[];
const party = { id: 'p', ...blankParty('ČEZ'), aliases: 'Elektřina, CEZ Sales', merged_into: '' } as Counterparty;
const row = (patch: Partial<Transaction> = {}) =>
    ({
        id: 'debit',
        name: 'Edited title',
        amount: -300,
        due_date: '2021-12-31',
        asset_id: 'a',
        bank_ref: 'mail:1',
        transaction_status: 'archived',
        transaction_category: 'housing',
        category_source: 'manual',
        review: 'reviewed',
        plan_match: 'none',
        transfer_id: '',
        counterparty: '',
        bank_text: '',
        counterparty_id: '',
        note: '',
        tags: '',
        ...patch,
    }) as Transaction;
const credit = row({ id: 'credit', amount: 300, asset_id: 'b', due_date: '2022-01-02' });
const history = (...rows: Transaction[]) => buildHistory(rows, [party], assets, today);

describe('bank details and backfill', () => {
    it('never guesses original dates, amounts, or names from edited fields', () => {
        expect(legacyDetails(row())).toEqual({});
        const old = row({
            counterparty: 'ČEZ · 123456710/3030',
            bank_text: 'Payment · VS 00123 · KS 008 · SS 100',
            specific_symbol: '007',
        });
        expect(legacyDetails(old)).toEqual({
            bank_party: 'ČEZ',
            bank_account: '123456710/3030',
            variable_symbol: '00123',
            constant_symbol: '008',
        });
        expect(legacyDetails(withDetails(old))).toEqual({});
        expect(legacyDetails(row({ counterparty: '123456710/3030' }))).toEqual({ bank_account: '123456710/3030' });
        expect(legacyDetails(row({ bank_text: 'some VS 123 message' }))).toEqual({});
        expect(
            bankDetails({
                message: 'Message',
                bookingDate: '2026-01-02',
                executionDate: '2026-01-01',
                specificSymbol: '001',
                exchangeRate: '25.1',
            }),
        ).toEqual({
            bank_message: 'Message',
            booking_date: '2026-01-02',
            execution_date: '2026-01-01',
            specific_symbol: '001',
            exchange_rate: '25.1',
        });
    });

    it('replays pre-migration adds, enrichment and the new entities through both projection paths', async () => {
        const db = createProjectionTestDatabase({ tables: ['transactions', 'counterparties', 'finance_receipts'] });
        let version = 0;
        function event(entity: string, id: string, type: string, entityVersion: number, payload: Record<string, unknown>) {
            version++;
            db.addEvent({
                id: String(version),
                entityId: entity + ':' + id,
                type,
                timestamp: 1000 * version,
                entityVersion,
                logVersion: version,
                payload: { id, ...payload },
            });
        }
        try {
            event('transaction', 't', 'TRANSACTION_ADDED', 1, {
                name: 'Edited',
                amount: -20,
                counterparty: 'ČEZ · 123456710/3030',
                bank_ref: 'mail:a',
                bank_text: 'VS 00123',
            });
            await db.project('transaction', ['transaction:t']);
            const read = () => db.sqlite.prepare('SELECT * FROM transactions').get() as unknown as Transaction;
            expect(read()).toMatchObject({ counterparty_id: '', bank_party: '', note: '' });
            event('transaction', 't', 'TRANSACTION_UPDATED', 2, legacyDetails(read()));
            event('counterparty', 'p', 'COUNTERPARTY_ADDED', 1, { name: 'ČEZ', aliases: 'CEZ Sales' });
            event('finance_receipt', 'r', 'FINANCE_RECEIPT_ADDED', 1, { name: 'bill.pdf', content: 'data:application/pdf;base64,QQ==' });
            event('transaction', 't', 'TRANSACTION_UPDATED', 3, { counterparty_id: 'p', receipt_id: 'r', note: 'Winter', tags: 'Home' });
            event('transaction', 't', 'TRANSACTION_UPDATED', 4, { bank_text: 'Refreshed bank message' });
            await db.project('transaction', ['transaction:t']);
            const projected = read();
            expect(projected).toMatchObject({
                name: 'Edited',
                amount: -20,
                variable_symbol: '00123',
                counterparty_id: 'p',
                bank_party: 'ČEZ',
                note: 'Winter',
                tags: 'Home',
            });
            db.sqlite.exec('DELETE FROM transactions'); // Bulk replay starts with an empty projection.
            for (const entity of ['counterparty', 'finance_receipt', 'transaction']) await db.rebuild(entity);
            expect(read()).toEqual(projected);
            expect(
                db.sqlite
                    .prepare(
                        'SELECT p.name, f.name as file FROM transactions t JOIN counterparties p ON p.id=t.counterparty_id JOIN finance_receipts f ON f.id=t.receipt_id',
                    )
                    .get(),
            ).toEqual({ name: 'ČEZ', file: 'bill.pdf' });
        } finally {
            await db.destroy();
        }
    });
});

describe('history, counterparties and transfers', () => {
    it('combines all-date text and structured filters without losing leading zeros', () => {
        const t = row({ counterparty_id: 'p', note: 'Vytápění', tags: 'Home', bank_text: 'VS 0022', counterparty: '123456710/3030' });
        const h = history(t, credit);
        for (const q of ['cez sales', 'elektrina', 'vytapeni home', 'VS 0022', accountKey(t.counterparty), '123456710/3030']) {
            expect(
                search(h, {
                    ...emptyFilter(),
                    query: q,
                    party: 'p',
                    from: '2021-12-31',
                    to: '2021-12-31',
                    min: 300,
                    max: 300,
                    status: 'done',
                    direction: 'out',
                    account: 'a',
                    category: 'housing',
                }).map((r) => r.id),
            ).toEqual(['debit']);
        }
        expect(search(h, { ...emptyFilter(), min: 301 })).toHaveLength(0);
        expect(search(h, { ...emptyFilter(), party: '-' }).map((r) => r.id)).toEqual(['credit']);
        expect(partyStats(h, 'p').paid).toBe(300);
    });
    it('resolves merged aliases, blocks cycles, filters own accounts and keeps manual assignments', () => {
        const other = { ...party, id: 'q', name: 'Power', aliases: 'Supplier', accounts: '123456710/0800' };
        const merged = { ...party, ...combineParty(party, other) };
        const redirect = { ...other, merged_into: 'p' };
        expect(directory([merged, redirect]).resolved.get('q')?.aliases).toContain('Supplier');
        expect(directory([{ ...merged, merged_into: 'q' }, redirect]).resolved.size).toBe(0);
        const t = row({ bank_party: 'ČEZ' });
        const own = row({ bank_party: 'ČEZ', bank_account: '123456710/3030' });
        expect(partyCandidates(party, [t, own, row({ bank_party: 'ČEZ', counterparty_id: 'someone' })], assets)).toEqual([t]);
        expect(suggestedParties(buildHistory([own, t], [], assets, today))).toMatchObject([{ form: { name: 'ČEZ' }, count: 1 }]);
    });
    it('shows competing historic pairs and prioritizes evidence from both accounts', () => {
        const debit = row({ counterparty: '123456710/3030' });
        const h = history(debit, { ...credit, counterparty: '123456702/0300' }, { ...credit, id: 'alternative', due_date: debit.due_date });
        expect(h.pairs.map((p) => [p.to.id, p.named])).toEqual([
            ['credit', 2],
            ['alternative', 1],
        ]);
        expect(h.suggested.size).toBe(3);
        expect(history(debit).waiting.has(debit.id)).toBe(true);
        expect(history(debit, { ...credit, due_date: '2022-01-03' }).pairs).toHaveLength(0);
        expect(history(row({ counterparty: '123456710/0800' }), credit).pairs).toHaveLength(0);
    });
    it('respects rejection, plan matches, currency, dates and one-sided transfers', () => {
        for (const patch of [
            { transfer_id: 'none' },
            { plan_match: 'plan' },
            { transaction_status: 'active', due_date: '2027-01-01' },
            { asset_id: 'b' },
            { native_currency: 'EUR', native_amount: -12 },
        ])
            expect(history(row(patch), credit).pairs).toHaveLength(0);
        expect(
            history(row({ transfer_id: 'old', transaction_category: 'transfer', counterparty: '123456710/3030' }), credit).pairs,
        ).toHaveLength(1);
        expect(validPair(history(row(), credit), row(), { ...credit, amount: 275 })).toBe(true);
        expect(validPair(history(row(), credit), row(), { ...credit, asset_id: 'a' })).toBe(false);
    });
    it('can reverse a confirmed transfer even after reloading and does not erase subsequent notes', () => {
        const rows = [row(), credit];
        const events = confirmTransfer(rows, 'pair', undefined, 'FX details').events;
        const paired = rows.map((r, i) => ({ ...r, ...events[i]!.payload, note: 'New note' })) as Transaction[];
        const h = history(...paired);
        expect(h.pairs).toHaveLength(0);
        expect(search(h, { ...emptyFilter(), transfer: 'paired' })).toHaveLength(2);
        expect(unpair(paired)[0]!.payload).toMatchObject({
            transaction_category: 'housing',
            category_source: 'manual',
            review: 'reviewed',
            transfer_id: '',
            transfer_note: '',
        });
        expect(unpair(paired)[0]!.payload).not.toHaveProperty('note');
        expect(() => unpair([paired[0]!, credit])).toThrow();
    });
});

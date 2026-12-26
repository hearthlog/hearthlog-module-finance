import type { Asset, Counterparty, Transaction, AddCounterpartyPayload } from '@hearthlog/sdk/data';
import { accountKey, normalizeAccount } from './account-keys.js';
import { categoryLabel } from './categories.js';
import { bankLabels, withDetails } from './bank-details.js';
import { NO_MATCH, NOT_A_TRANSFER, transferPairs } from './matching.js';
import { toMatchRow } from './matching-pass.js';

export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export const values = (s: string) =>
    s
        .split(/[,;\n]/)
        .map((v) => v.trim())
        .filter(Boolean);
const tokens = (s: string) => fold(s).split(/\s+/).filter(Boolean);
export const linked = (r: Transaction) => !!r.transfer_id && r.transfer_id !== NOT_A_TRANSFER;
export const done = (r: Transaction, today: string) => r.transaction_status === 'archived' || r.due_date.slice(0, 10) < today;
export const blankParty = (name = '', accounts = '') => ({ name, accounts, aliases: '', notes: '', preferred_category: '' });
export type PartyForm = ReturnType<typeof blankParty>;
export function combineParty(a: Counterparty, b: Counterparty): AddCounterpartyPayload {
    const union = (...strings: string[]) => [...new Set(strings.flatMap(values))].join(', ');
    return {
        id: a.id,
        name: a.name,
        accounts: union(a.accounts, b.accounts),
        aliases: union(a.aliases, b.name, b.aliases),
        notes: [a.notes, b.notes].filter(Boolean).join('\n'),
        preferred_category: a.preferred_category || b.preferred_category,
    };
}

// A redirect keeps old, possibly offline, links valid across merges without a large rewrite.
export function directory(people: Counterparty[]) {
    const byId = new Map(people.map((p) => [p.id, p]));
    const active = people.filter((p) => !p.merged_into);
    const resolved = new Map<string, Counterparty>();
    for (const p of people) {
        const seen = new Set<string>();
        let target: Counterparty | undefined = p;
        while (target?.merged_into && !seen.has(target.id)) {
            seen.add(target.id);
            target = byId.get(target.merged_into);
        }
        if (target && !target.merged_into) resolved.set(p.id, target);
    }
    return { active, resolved };
}

/** Show the original names for review. Avoid collapsing unrelated merchants that use the same payment processor. */
export function suggestedParties(h: History) {
    const groups = new Map<string, { form: PartyForm; count: number }>();
    const knownNames = new Set(h.parties.active.flatMap((p) => [p.name, ...values(p.aliases)]).map(fold));
    const knownAccounts = new Set([...h.accounts.values()].map((a) => a.account_hash).filter(Boolean));
    for (const p of h.parties.active) for (const account of values(p.accounts)) knownAccounts.add(accountKey(account));
    for (const row of h.rows) {
        if (row.counterparty_id || linked(row) || row.transaction_category === 'transfer' || h.suggested.has(row.id)) continue;
        const name = row.bank_party?.trim();
        const account = normalizeAccount(row.bank_account);
        const key = account?.valid ? account.key : '';
        if ((!name && !key) || knownAccounts.has(key) || (name && knownNames.has(fold(name)))) continue;
        const group = [fold(name || ''), key].join('|');
        const entry = groups.get(group) ?? { form: blankParty(name || account!.display, key ? account!.display : ''), count: 0 };
        entry.count++;
        groups.set(group, entry);
    }
    return [...groups.values()].sort((a, b) => b.count - a.count || a.form.name.localeCompare(b.form.name));
}

export function partyCandidates(person: PartyForm, rows: Transaction[], assets: Asset[]) {
    const accounts = new Set(values(person.accounts).map(accountKey));
    const names = new Set([person.name, ...values(person.aliases)].map(fold).filter(Boolean));
    const own = new Set(assets.map((a) => a.account_hash).filter(Boolean));
    return rows.filter((r) => {
        if (r.counterparty_id || linked(r) || r.transaction_category === 'transfer') return false;
        const key = accountKey(r.bank_account);
        if (key && own.has(key)) return false;
        if (key && accounts.size && normalizeAccount(r.bank_account)?.valid) return accounts.has(key);
        return names.has(fold(r.bank_party || (!r.bank_ref ? (r.name ?? '') : '')));
    });
}

export function buildHistory(raw: Transaction[], people: Counterparty[], assets: Asset[], today: string) {
    const rows = raw.map(withDetails).sort((a, b) => b.due_date.localeCompare(a.due_date) || a.id.localeCompare(b.id));
    const accounts = new Map(assets.map((a) => [a.id, a]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const parties = directory(people);
    const paused = new Set(rows.map((r) => r.plan_match).filter((id) => id && id !== NO_MATCH));
    const groups = new Map<string, Transaction[]>();
    const text = new Map<string, string>();
    for (const r of rows) {
        if (linked(r)) {
            const group = groups.get(r.transfer_id) ?? [];
            group.push(r);
            groups.set(r.transfer_id, group);
        }
        const p = parties.resolved.get(r.counterparty_id);
        const account = accounts.get(r.asset_id);
        text.set(
            r.id,
            fold(
                [
                    r.name,
                    r.counterparty,
                    r.bank_text,
                    r.bank_ref,
                    r.note,
                    r.tags,
                    r.transfer_note,
                    account?.name,
                    account?.account_hash,
                    categoryLabel(r.transaction_category),
                    r.due_date.slice(0, 10),
                    p?.name,
                    p?.aliases,
                    p?.accounts,
                    ...values(p?.accounts || '').map(accountKey),
                    ...Object.keys(bankLabels).map((k) => r[k as keyof typeof bankLabels]),
                    normalizeAccount(r.bank_account)?.display,
                    accountKey(r.bank_account),
                    r.variable_symbol && 'VS ' + r.variable_symbol,
                    r.constant_symbol && 'KS ' + r.constant_symbol,
                    r.specific_symbol && 'SS ' + r.specific_symbol,
                    r.amount,
                    r.native_amount,
                    r.native_currency,
                ].join(' '),
            ),
        );
    }
    const group = (r: Transaction) => groups.get(r.transfer_id) ?? [];
    const own = new Set(assets.map((a) => a.account_hash).filter(Boolean));
    const eligible = (r: Transaction) =>
        done(r, today) &&
        !!r.amount &&
        accounts.has(r.asset_id) &&
        !paused.has(r.id) &&
        (!r.plan_match || r.plan_match === NO_MATCH) &&
        (!linked(r) || (group(r).length === 1 && own.has(accountKey(r.bank_account)) && r.transaction_category === 'transfer'));
    const candidates = rows.filter((r) => eligible(r) && r.transfer_id !== NOT_A_TRANSFER);
    const pairs = transferPairs(
        candidates.map(toMatchRow),
        assets.map((a) => ({ id: a.id, name: a.name, accountKey: a.account_hash })),
    );
    const suggested = new Set(pairs.flatMap((p) => [p.from.id, p.to.id]));
    const waiting = new Set(
        candidates
            .filter(
                (r) =>
                    !suggested.has(r.id) &&
                    own.has(accountKey(r.bank_account)) &&
                    accounts.get(r.asset_id)?.account_hash !== accountKey(r.bank_account),
            )
            .map((r) => r.id),
    );
    return { rows, byId, accounts, text, parties, eligible, group, pairs, suggested, waiting, paused, today };
}

export type History = ReturnType<typeof buildHistory>;
export function emptyFilter() {
    return {
        query: '',
        from: '',
        to: '',
        min: undefined as number | undefined,
        max: undefined as number | undefined,
        account: '',
        party: '',
        category: '',
        direction: '',
        status: '',
        transfer: '',
    };
}

export function search(h: History, f: ReturnType<typeof emptyFilter>) {
    const queryAccount = normalizeAccount(f.query);
    const terms = queryAccount?.valid ? [fold(queryAccount.key)] : tokens(f.query);
    return h.rows.filter((r) => {
        const date = r.due_date.slice(0, 10);
        if ((f.from && date < f.from) || (f.to && date > f.to)) return false;
        if ((f.min != null && Math.abs(r.amount) < f.min) || (f.max != null && Math.abs(r.amount) > f.max)) return false;
        if ((f.category && f.category !== r.transaction_category) || (f.account && f.account !== (r.asset_id || '-'))) return false;
        if (f.party && f.party !== (h.parties.resolved.get(r.counterparty_id)?.id || '-')) return false;
        if (f.direction && (r.amount < 0 ? 'out' : 'in') !== f.direction) return false;
        if (f.status && (done(r, h.today) ? 'done' : 'planned') !== f.status) return false;
        if (
            (f.transfer === 'paired' && h.group(r).length !== 2) ||
            (f.transfer === 'suggested' && !h.suggested.has(r.id)) ||
            (f.transfer === 'waiting' && !h.waiting.has(r.id)) ||
            (f.transfer === 'unpaired' && !h.eligible(r))
        )
            return false;
        return terms.every((t) => h.text.get(r.id)!.includes(t));
    });
}

export function validPair(h: History, a: Transaction, b: Transaction) {
    return h.eligible(a) && h.eligible(b) && a.asset_id !== b.asset_id && a.amount * b.amount < 0;
}

export function partyStats(h: History, id: string) {
    const months = new Map<string, number>();
    let paid = 0,
        received = 0,
        last = '';
    const repeated = new Map<string, Set<string>>();
    for (const r of h.rows) {
        if (
            h.parties.resolved.get(r.counterparty_id)?.id !== id ||
            !done(r, h.today) ||
            r.transaction_category === 'transfer' ||
            h.paused.has(r.id)
        )
            continue;
        const month = r.due_date.slice(0, 7);
        last ||= r.due_date.slice(0, 10);
        if (r.amount > 0) received += r.amount;
        else {
            paid -= r.amount;
            months.set(month, (months.get(month) ?? 0) - r.amount);
            const key = fold(r.name || '') + '|' + r.amount;
            const days = repeated.get(key) ?? new Set<string>();
            days.add(month);
            repeated.set(key, days);
        }
    }
    return { paid, received, last, months, recurring: [...repeated.values()].filter((s) => s.size >= 3).length };
}

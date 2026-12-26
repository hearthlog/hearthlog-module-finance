import { executeLocalCommand, queryDatabase, type Counterparty, type Transaction } from '@hearthlog/sdk/data';
import { combineParty, linked, validPair, buildHistory, type History, type PartyForm } from './history.js';
import { confirmTransfer, splitTransfer, transferIdFor, unpair, update, run } from './review-commands.js';

export async function readHistory(today: string) {
    const [rows, parties, assets] = await queryDatabase((r) =>
        Promise.all([r.transactions.getAllTransactions(), r.transactions.counterparties(), r.assets.getAssets()]),
    );
    return buildHistory(rows, parties, assets, today);
}

const stamp = () => ({ id: crypto.randomUUID(), timestamp: Date.now() });
export async function saveParty(form: PartyForm, existing?: Counterparty) {
    if (!form.name.trim()) throw new Error('Enter a counterparty name.');
    const payload = { ...form, name: form.name.trim(), id: existing?.id ?? crypto.randomUUID() };
    if (existing) {
        const current = (await queryDatabase((r) => r.transactions.counterparties())).find((p) => p.id === existing.id);
        if (!current || current.merged_into || current.updated_at !== existing.updated_at)
            throw new Error('Counterparty changed. Reopen it before saving.');
    }
    await executeLocalCommand({
        ...stamp(),
        type: existing ? ('COUNTERPARTY_UPDATED' as const) : ('COUNTERPARTY_ADDED' as const),
        payload,
    });
    return payload.id;
}

export async function mergeParties(keep: Counterparty, other: Counterparty) {
    const people = await queryDatabase((r) => r.transactions.counterparties());
    if (
        keep.id === other.id ||
        ![keep, other].every((p) => people.some((c) => c.id === p.id && !c.merged_into && c.updated_at === p.updated_at))
    )
        throw new Error('Refresh the directory before merging.');
    await executeLocalCommand(
        [
            { ...stamp(), type: 'COUNTERPARTY_UPDATED', payload: combineParty(keep, other) },
            { ...stamp(), type: 'COUNTERPARTY_UPDATED', payload: { id: other.id, merged_into: keep.id } },
        ],
        { submissionId: crypto.randomUUID() },
    );
}

// Only the selected, previewed records. Never replace an association or category behind the user's back.
export async function assignParty(party: Counterparty, rows: Transaction[]) {
    for (let i = 0; i < rows.length; i += 128) {
        const batch = rows.slice(i, i + 128);
        const current = await queryDatabase((r) => r.transactions.getByIds(batch.map((row) => row.id)));
        if (
            current.length !== batch.length ||
            current.some(
                (c) =>
                    c.tenant_id !== party.tenant_id ||
                    c.log_id !== party.log_id ||
                    c.counterparty_id ||
                    linked(c) ||
                    !batch.some((r) => r.id === c.id && r.updated_at === c.updated_at),
            )
        )
            throw new Error('Some transactions changed. Check the remaining matches.');
        await run(current.map((row) => update({ id: row.id, counterparty_id: party.id })));
    }
}

export async function decidePair(h: History, ids: string[], action: 'confirm' | 'reject' | 'unlink', note: string) {
    // Recheck both sides after the preview, including new plan matches and delayed bank imports.
    const live = await readHistory(h.today);
    const rows = ids.map((id) => {
        const row = live.byId.get(id);
        const before = h.byId.get(id);
        if (!row || !before || JSON.stringify(row) !== JSON.stringify(before)) throw new Error('A transaction changed. Review it again.');
        return row;
    });
    const [a, b] = rows;
    if (rows.length !== 2 || !a || !b || a.id === b.id) throw new Error('Select two transactions.');
    if (action === 'unlink') {
        if (live.group(a).length !== 2) throw new Error('This pair has changed.');
        await run(unpair(rows));
        return;
    }
    if (action === 'reject' && (linked(a) || linked(b))) throw new Error('Already linked to a transfer.');
    if (!validPair(live, a, b)) throw new Error('Choose a debit and a credit on different accounts. Resolve pending plan matches first.');
    if (
        action === 'confirm' &&
        (Math.abs(a.amount + b.amount) >= 0.005 || (a.native_currency || 'CZK') !== (b.native_currency || 'CZK')) &&
        !note.trim()
    )
        throw new Error('Describe the exchange or fee before pairing.');
    const decision = action === 'confirm' ? confirmTransfer(rows, await transferIdFor(...ids), undefined, note) : splitTransfer(rows);
    await run(decision.events);
}

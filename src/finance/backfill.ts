import { executeLocalCommand, queryDatabase } from '@hearthlog/sdk/data';
import { commandActionsAvailable, requireActiveContext } from '@hearthlog/sdk/runtime';
import { legacyDetails } from './bank-details.js';
import { update } from './review-commands.js';

/** Idempotent, resumable enrichment, deliberately separate from identity and transfer decisions. */
export async function backfillBankDetails(signal: AbortSignal) {
    const scope = await requireActiveContext();
    let after = '';
    let changed = 0;
    while (!signal.aborted && commandActionsAvailable()) {
        const batch = await queryDatabase((r) => r.transactions.legacyPage(after));
        if (!batch.length) break;
        after = batch[batch.length - 1]!.id;
        const changes = batch.flatMap((row) => {
            const fields = legacyDetails(row);
            return Object.keys(fields).length ? [update({ id: row.id, ...fields })] : [];
        });
        if (!changes.length) continue;
        const current = await requireActiveContext();
        if (
            signal.aborted ||
            !commandActionsAvailable() ||
            scope.tenantId !== current.tenantId ||
            scope.logId !== current.logId ||
            batch.some((r) => r.tenant_id !== current.tenantId || r.log_id !== current.logId)
        )
            break;
        await executeLocalCommand(changes, { submissionId: crypto.randomUUID() });
        changed += changes.length;
    }
    return changed;
}

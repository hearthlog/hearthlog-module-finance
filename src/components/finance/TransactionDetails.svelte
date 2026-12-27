<script lang="ts">
    import { queryDatabase, type Asset, type Counterparty, type Transaction } from '@hearthlog/sdk/data';
    import { notify } from '@hearthlog/sdk/runtime';
    import { Select } from '@hearthlog/sdk/ui';
    import { bankLabels } from '../../finance/bank-details.js';
    import { directory, fold, linked, partyCandidates } from '../../finance/history.js';
    import { normalizeAccount } from '../../finance/account-keys.js';
    import type { TransactionDraft } from './transaction-draft.js';

    let {
        form = $bindable(),
        reading = $bindable(false),
        assets,
        choose,
        history,
        navigate,
    }: {
        form: TransactionDraft;
        reading: boolean;
        assets: Asset[];
        choose: (value: string) => void;
        history: (ids: string[], party: string) => void;
        navigate: (id: string) => void;
    } = $props();
    let people = $state.raw<Counterparty[]>([]);
    let choices = $state.raw<Transaction[]>([]);
    let related = $state('');
    let loaded = $state(false);

    let error = $state('');
    const row = $derived(form.bank);
    const parties = $derived(directory(people));
    const selected = $derived(parties.resolved.get(form.counterparty_id || ''));
    const suggestions = $derived(
        row && !form.counterparty_id ? parties.active.filter((p) => partyCandidates(p, [row], assets).length) : [],
    );
    const id = $props.id();
    const unassigned = { value: '', label: 'Unassigned' };
    const partyOptions = $derived([
        unassigned,
        ...parties.active.map((p) => ({ value: p.id, label: [p.name, p.accounts].filter(Boolean).join(' ') })),
        ...(form.newParty && form.counterparty_id ? [{ value: form.counterparty_id, label: form.newParty.name || 'New counterparty' }] : []),
    ]);
    const details = $derived(Object.entries(bankLabels) as [keyof typeof bankLabels, string][]);
    const account = $derived(normalizeAccount(row?.bank_account));
    const transferNote = $derived(row?.transfer_note);
    const url = $derived(form.receipt_url?.trim() || '');
    $effect(() => {
        let alive = true;
        void queryDatabase((r) => r.transactions.counterparties())
            .then((result) => {
                if (alive) people = result;
            })
            .catch(() => {
                if (alive) error = 'Could not load counterparties.';
            });
        return () => {
            alive = false;
        };
    });
    async function findRelated() {
        if (loaded) return;
        try {
            choices = (await queryDatabase((r) => r.transactions.getAllTransactions())).reverse();
            loaded = true;
        } catch {
            error = 'Could not load related transactions.';
        }
    }
    function selectParty(id: string) {
        form.counterparty_id = id;
        form.newParty = undefined;
        const preferred = parties.resolved.get(id)?.preferred_category;
        if (preferred && form.category === 'unknown') choose(preferred);
    }
    async function attach(file?: File) {
        if (!file) return;
        if (file.size > 512 * 1024 || !file.size || !['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            error = 'Choose a PDF, JPEG, PNG or WebP of up to 512 KiB.';
            return;
        }
        reading = true;
        const draft = form;
        const reader = new FileReader();
        reader.onloadend = () => {
            reading = false;
            if (typeof reader.result !== 'string') {
                error = 'The file could not be read.';
                return;
            }
            if (draft !== form) return;
            error = '';
            form.receipt_id = crypto.randomUUID();
            form.attachment = { id: form.receipt_id, name: file.name, content: reader.result };
        };
        reader.readAsDataURL(file);
    }
    async function download() {
        try {
            const receipt = form.attachment || (await queryDatabase((r) => r.transactions.receipt(form.receipt_id!)));
            if (!receipt || !/^data:(application\/pdf|image\/(png|jpeg|webp));base64,/.test(receipt.content)) throw new Error();
            const link = document.createElement('a');
            link.download = receipt.name;
            link.href = receipt.content;
            link.click();
        } catch {
            notify.error('Could not open this receipt.');
        }
    }
</script>

<div class="fh">
    <div class="fh-grid">
        <div>
            <label for="{id}-account">My account</label>
            <Select
                id="{id}-account"
                value={form.asset_id || ''}
                placeholder="Unassigned"
                options={[unassigned, ...assets.map((asset) => ({ value: asset.id, label: asset.name }))]}
                disabled={!!row?.bank_ref || !!(row && linked(row))}
                onValueChange={(value) => (form.asset_id = value)}
            />
        </div>
        <div>
            <label for="{id}-party">Counterparty</label>
            <Select id="{id}-party" value={selected?.id || form.counterparty_id || ''} placeholder="Unassigned" options={partyOptions} onValueChange={selectParty} />
        </div>
        {#if form.newParty}
            <label>New counterparty<input required maxlength="160" bind:value={form.newParty.name} /></label>
            <label>Account or IBAN<input bind:value={form.newParty.accounts} /></label>
            <button type="button" onclick={() => selectParty('')}>Cancel new counterparty</button>
        {:else}
            <div class="fh-wide fh-bar">
                {#if selected}
                    <button type="button" onclick={() => history([], selected!.id)}>All payments with {selected.name}</button>
                {:else}
                    {#each suggestions as p}<button type="button" onclick={() => selectParty(p.id)}>Use {p.name}</button>{/each}
                    <button
                        type="button"
                        onclick={() => {
                            const id = crypto.randomUUID();
                            form.newParty = {
                                id,
                                name: row?.bank_party || form.name,
                                accounts: row?.bank_account || '',
                                aliases: row?.bank_party || '',
                            };
                            form.counterparty_id = id;
                        }}>+ Save new counterparty</button
                    >
                {/if}
                {#if row?.asset_id && row.id}
                    <button type="button" onclick={() => history([row!.id], '')}
                        >{linked(row) ? 'View transfer' : 'Find transfer pair'}</button
                    >
                {/if}
            </div>
        {/if}
        <label class="fh-wide">Note<textarea rows="2" bind:value={form.note} maxlength="4000"></textarea></label>
        <label class="fh-wide">Tags<input bind:value={form.tags} placeholder="Home, travel…" maxlength="500" /></label>
    </div>
    {#if row?.bank_ref || row?.counterparty || row?.bank_text}
        <details class="fh-soft">
            <summary>Bank details · {row.bank_party || row.bank_account || row.bank_ref}</summary>
            {#each details as [key, label]}
                {#if row[key]}<p><small>{label}</small>{row[key]}</p>{/if}
            {/each}
            {#if account?.iban && account.valid && account.kind === 'cz'}<p><small>IBAN</small>{account.iban}</p>{/if}
            {#if row.native_currency}<p><small>Native amount</small>{row.native_amount} {row.native_currency}</p>{/if}
            {#if row.counterparty}<p><small>Original counterparty</small>{row.counterparty}</p>{/if}
            {#if row.bank_text}<p><small>Bank text</small>{row.bank_text}</p>{/if}
            <p><small>Bank reference</small>{row.bank_ref}</p>
        </details>
    {/if}
    {#if transferNote}<p>Transfer details · {transferNote}</p>{/if}
    <details open={!!form.receipt_id || !!form.related_id || !!url}>
        <summary>Receipt, invoice or related transaction</summary>
        {#if form.receipt_id}
            <div class="fh-bar">
                <button type="button" onclick={download}>Download {form.attachment?.name || 'receipt'}</button>
                <button
                    type="button"
                    onclick={() => {
                        form.receipt_id = '';
                        form.attachment = undefined;
                    }}>Detach</button
                >
            </div>
        {/if}
        <label
            >Attach to transaction history (up to 512 KiB)
            <input
                type="file"
                accept="image/png,image/jpeg,image/webp,application/pdf"
                disabled={reading}
                onchange={(e) => attach(e.currentTarget.files?.[0])}
            />
        </label>
        <small>Attachments sync with your log. Detaching removes the link and leaves the original in history.</small>
        <label>Receipt or invoice link<input type="url" pattern="https://.+" placeholder="https://…" bind:value={form.receipt_url} /></label
        >
        {#if /^https:\/\//i.test(url)}<a href={url} target="_blank" rel="noopener noreferrer">Open document</a>{/if}
        {#if form.related_id}
            <div class="fh-bar">
                <button type="button" onclick={() => navigate(form.related_id!)}>Open related transaction</button>
                <button type="button" onclick={() => (form.related_id = '')}>Remove link</button>
            </div>
        {:else}
            <label
                >Find related transaction<input
                    type="search"
                    bind:value={related}
                    onfocus={findRelated}
                    placeholder="Name or date"
                /></label
            >
            {#if related}
                {#each choices.filter((t) => t.id !== form.id && fold(t.name + ' ' + t.due_date).includes(fold(related))).slice(0, 10) as t}
                    <button type="button" class="fh-row" onclick={() => (form.related_id = t.id)}
                        >{t.due_date.slice(0, 10)} · {t.name} · {t.amount} Kč</button
                    >
                {/each}
            {/if}
        {/if}
    </details>
    {#if error}<p role="alert">{error}</p>{/if}
</div>

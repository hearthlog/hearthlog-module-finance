<script lang="ts">
    import type { Transaction } from '@hearthlog/sdk/data';
    import { CommandOnly } from '@hearthlog/sdk/ui';
    import { formatMoney } from '@hearthlog/sdk/format';
    import { notify, commandActionsAvailable } from '@hearthlog/sdk/runtime';
    import { TRANSACTION_CATEGORIES, categoryLabel } from '../../finance/categories.js';
    import { emptyFilter, search, validPair, done, type History } from '../../finance/history.js';
    import { decidePair, readHistory } from '../../finance/history-commands.js';
    import CounterpartyDirectory from './CounterpartyDirectory.svelte';

    let {
        today,
        revision,
        refresh,
        edit,
        initialIds,
        tab = $bindable(),
        initialParty,
        query = $bindable(''),
    }: {
        today: string;
        revision: number;
        refresh: () => Promise<void>;
        edit: (row: Transaction) => void;
        initialIds: string[];
        tab: string;
        initialParty: string;
        query: string;
    } = $props();
    let data = $state.raw<History>();
    let error = $state('');
    let busy = $state(false);
    let generation = 0;

    let filter = $state(emptyFilter());
    let filters = $state(false);
    let ids = $state<string[]>([]);
    let count = $state(60);
    let note = $state('');
    let scroller: HTMLDivElement;
    const matches = $derived(data ? search(data, filter) : []);
    const chosen = $derived(ids.flatMap((id) => data?.byId.get(id) ?? []));
    const a = $derived(chosen[0]);
    const b = $derived(chosen[1]);
    const linked = $derived(a && b && !!a.transfer_id && a.transfer_id === b.transfer_id && data?.group(a).length === 2);
    const valid = $derived(data && a && b && validPair(data, a, b));
    const difference = $derived(a && b ? Math.round((a.amount + b.amount) * 100) / 100 : 0);
    const different = $derived(!!difference || (a?.native_currency || 'CZK') !== (b?.native_currency || 'CZK'));
    const active = $derived(Object.entries(filter).filter(([k, v]) => k !== 'query' && v !== '' && v != null).length);
    const pairList = $derived(data?.pairs.filter((p) => !a || p.from.id === a.id || p.to.id === a.id) ?? []);
    const evidence = $derived(pairList.find((p) => [p.from.id, p.to.id].every((id) => ids.includes(id))));
    const alternatives = $derived(data?.pairs.filter((p) => p !== evidence && ids.some((id) => p.from.id === id || p.to.id === id)) ?? []);
    const name = (r: Transaction) => data?.accounts.get(r.asset_id)?.name || 'Unassigned';
    const title = (r: Transaction) => data?.parties.resolved.get(r.counterparty_id)?.name || r.bank_party || r.name || 'Untitled';
    const status = (r: Transaction) =>
        data?.group(r).length === 2
            ? 'Paired'
            : data?.suggested.has(r.id)
              ? 'Suggested'
              : data?.waiting.has(r.id)
                ? 'Waiting for other side'
                : done(r, today)
                  ? 'Done'
                  : 'Planned';

    async function load(day: string) {
        const current = ++generation;
        try {
            const result = await readHistory(day);
            if (generation === current) {
                data = result;
                if (ids.length === 1) {
                    const chosenRow = result.byId.get(ids[0]!);
                    if (chosenRow && result.group(chosenRow).length === 2) ids = result.group(chosenRow).map((r) => r.id);
                }
            }
        } catch {
            if (generation === current) error = 'Could not load the transaction history. Close search and try again.';
        }
    }
    $effect(() => {
        void revision;
        void load(today);
    });
    $effect(() => {
        ids = [...initialIds];
        filter = { ...emptyFilter(), party: initialParty };
        filters = !!initialParty;
        note = '';
    });
    $effect(() => {
        const value = query;
        const timer = setTimeout(() => {
            filter.query = value;
        }, 120);
        return () => clearTimeout(timer);
    });
    $effect(() => {
        void Object.values(filter);
        void tab;
        count = 60;
        if (scroller) scroller.scrollTop = 0;
    });

    function select(idsToShow: string[]) {
        ids = idsToShow;
        note = '';
        error = '';
        scroller.scrollTop = 0;
    }
    function payments(id: string) {
        filter = { ...emptyFilter(), party: id };
        query = '';
        tab = 'Search';
        filters = true;
        select([]);
    }
    async function change(action: () => Promise<void>, message: string): Promise<boolean> {
        if (busy || !commandActionsAvailable()) return false;
        busy = true;
        error = '';
        try {
            await action();
            await refresh().catch(() => notify.error('Saved. Reopen Finance to refresh the monthly totals.'));
            await load(today);
            notify.success(message);
            return true;
        } catch (e) {
            error = e instanceof Error ? e.message : 'Could not save your changes.';
            await load(today);
            return false;
        } finally {
            busy = false;
        }
    }
    async function pair(action: 'confirm' | 'reject' | 'unlink') {
        if (!data) return;
        const snapshot = data;
        const selected = [...ids];
        const memo = note.trim();
        if (
            await change(
                () => decidePair(snapshot, selected, action, memo),
                action === 'confirm' ? 'Transfer paired' : action === 'reject' ? 'Kept separate' : 'Transfer unpaired',
            )
        )
            select([]);
    }
</script>

{#snippet summary(r: Transaction)}
    <span class="fh-title"
        ><b>{title(r)}</b>
        <small>{r.due_date.slice(0, 10)} · {name(r)} · {categoryLabel(r.transaction_category)}</small>
        {#if title(r) !== r.name || r.variable_symbol || r.note || r.tags}
            <small
                >{[title(r) !== r.name && r.name, r.variable_symbol && 'VS ' + r.variable_symbol, r.note, r.tags]
                    .filter(Boolean)
                    .join(' · ')}</small
            >
        {/if}
    </span>
    <span class="fh-sum"
        >{formatMoney(r.amount, { signed: true })}
        {#if r.native_currency}<small>{r.native_amount} {r.native_currency}</small>{/if}
        <small>{status(r)}</small>
    </span>
{/snippet}

<div class="fh fh-history" bind:this={scroller}>
    <div class="fh-bar">
        {#each ['Search', 'Counterparties', 'Transfers'] as t}
            <button
                aria-pressed={tab === t}
                onclick={() => {
                    tab = t;
                    select([]);
                }}>{t}{t === 'Transfers' && data ? ' (' + data.pairs.length + ')' : ''}</button
            >
        {/each}
    </div>
    {#if error}<p role="alert">{error}</p>{/if}
    {#if !data}
        <p aria-live="polite">Reading transaction history…</p>
    {:else}
        <fieldset disabled={busy}>
            {#if tab === 'Counterparties'}
                <CounterpartyDirectory history={data} view={payments} {change} />
            {:else}
                {#if ids.length}
                    <div class="fh-soft">
                        <div class="fh-bar">
                            <strong>{linked ? 'Paired transfer' : ids.length === 2 ? 'Review transfer' : 'Choose the other side'}</strong>
                            <button onclick={() => select([])}>Clear selection</button>
                        </div>
                        {#each chosen as row (row.id)}
                            <button class="fh-row" onclick={() => edit(row)}>{@render summary(row)}</button>
                        {/each}
                        {#if chosen.length !== ids.length}
                            <p>A selected transaction is no longer available.</p>
                        {:else if linked}
                            <p>Excluded from income and spending. {a?.transfer_note}</p>
                            {#if !a?.transfer_before || !b?.transfer_before}<p>
                                    Older entries without a saved category will become uncategorized.
                                </p>{/if}
                            <CommandOnly><button onclick={() => pair('unlink')}>Unpair transfer</button></CommandOnly>
                        {:else if valid}
                            <p>{evidence?.why || 'Manual match'} · Both entries stay in account history and leave income and spending.</p>
                            {#if alternatives.length}
                                <p>
                                    {alternatives.length} other possible {alternatives.length === 1 ? 'match uses' : 'matches use'} one of these
                                    payments. Check both accounts before confirming.
                                </p>
                            {/if}
                            {#if different}
                                <p>
                                    Difference {formatMoney(difference, { signed: true })}. Record any fee separately so it counts as
                                    spending.
                                </p>
                                <label>Exchange rate or fee details (required)<input bind:value={note} maxlength="300" /></label>
                            {/if}
                            <CommandOnly>
                                <div class="fh-bar">
                                    <button class="fh-main" disabled={different && !note.trim()} onclick={() => pair('confirm')}
                                        >Pair transfer</button
                                    >
                                    {#if !a?.transfer_id && !b?.transfer_id}<button onclick={() => pair('reject')}
                                            >Keep both out of suggestions</button
                                        >{/if}
                                </div>
                            </CommandOnly>
                        {:else if a && !b && !data.eligible(a)}
                            <p>This payment cannot be paired. Check its account, status and any pending plan match.</p>
                        {:else if b}
                            <p>
                                Select completed payments with opposite signs on different accounts. Resolve any pending plan matches first.
                            </p>
                        {:else}
                            <button
                                onclick={() => {
                                    tab = 'Search';
                                    query = '';
                                    filters = true;
                                    filter = { ...emptyFilter(), transfer: 'unpaired', direction: a && a.amount < 0 ? 'in' : 'out' };
                                }}>Find another transaction</button
                            >
                        {/if}
                    </div>
                {/if}
                {#if tab === 'Transfers'}
                    <h3>Suggested pairs · All dates</h3>
                    <small>Each suggestion needs confirmation. Alternatives can share a transaction.</small>
                    {#each (b ? alternatives : pairList).slice(0, count) as p (p.from.id + ':' + p.to.id)}
                        <button class="fh-row" onclick={() => select([p.from.id, p.to.id])}>
                            <span class="fh-title">
                                <b>{name(data.byId.get(p.from.id)!)} → {name(data.byId.get(p.to.id)!)}</b>
                                <small>{p.from.date} · {p.from.name} → {p.to.date} · {p.to.name}</small>
                                <small>{p.why}</small>
                            </span>
                            <span class="fh-sum">{formatMoney(p.amount)}<small>Review pair</small></span>
                        </button>
                    {:else}{#if !b}<p>No matching pairs. Select any two completed payments in Search.</p>{/if}{/each}
                    {#if count < (b ? alternatives : pairList).length}<button onclick={() => (count += 60)}>More pairs</button>{/if}
                    <div class="fh-bar">
                        {#each ['paired', 'waiting', 'unpaired'] as key}
                            <button
                                onclick={() => {
                                    payments('');
                                    filter.transfer = key;
                                }}>{key === 'paired' ? 'Paired' : key === 'waiting' ? 'Waiting for other side' : 'Unpaired'}</button
                            >
                        {/each}
                    </div>
                {:else}
                    <div class="fh-bar">
                        <button aria-expanded={filters} onclick={() => (filters = !filters)}>Filters {active || ''}</button>
                        <small aria-live="polite">{matches.length} results · {filter.from || filter.to ? 'Date range' : 'All dates'}</small>
                        {#if query || active}<button
                                onclick={() => {
                                    query = '';
                                    filter = emptyFilter();
                                    select([]);
                                }}>Clear filters</button
                            >{/if}
                    </div>
                    {#if filters}
                        <div class="fh-grid fh-soft">
                            <label
                                >Counterparty<select bind:value={filter.party}
                                    ><option value="">All</option><option value="-">Unassigned</option>
                                    {#each data.parties.active as p}<option value={p.id}>{p.name} {p.accounts}</option>{/each}
                                </select></label
                            >
                            <label
                                >My account<select bind:value={filter.account}
                                    ><option value="">All</option><option value="-">Unassigned</option>
                                    {#each [...data.accounts.values()] as asset}<option value={asset.id}>{asset.name}</option>{/each}
                                </select></label
                            >
                            <label>From<input type="date" bind:value={filter.from} /></label>
                            <label>Through<input type="date" bind:value={filter.to} /></label>
                            <label>Min. Kč<input type="number" min="0" step="0.01" bind:value={filter.min} /></label>
                            <label>Max. Kč<input type="number" min="0" step="0.01" bind:value={filter.max} /></label>
                            <label
                                >Direction<select bind:value={filter.direction}
                                    ><option value="">Both</option><option value="in">Incoming</option><option value="out">Outgoing</option
                                    ></select
                                ></label
                            >
                            <label
                                >Category<select bind:value={filter.category}
                                    ><option value="">All</option>{#each TRANSACTION_CATEGORIES as c}<option value={c.value}
                                            >{c.label}</option
                                        >{/each}</select
                                ></label
                            >
                            <label
                                >Status<select bind:value={filter.status}
                                    ><option value="">All</option><option value="planned">Planned</option><option value="done">Done</option
                                    ></select
                                ></label
                            >
                            <label
                                >Transfers<select bind:value={filter.transfer}
                                    ><option value="">All</option><option value="paired">Paired</option><option value="suggested"
                                        >Suggested</option
                                    ><option value="waiting">Waiting</option><option value="unpaired">Unpaired</option></select
                                ></label
                            >
                        </div>
                    {/if}
                    {#each matches.slice(0, count) as row (row.id)}
                        <div class="fh-line">
                            <CommandOnly>
                                {#if data.eligible(row)}
                                    <input
                                        type="checkbox"
                                        aria-label={'Select for transfer ' + row.name}
                                        checked={ids.includes(row.id)}
                                        disabled={ids.length === 2 && !ids.includes(row.id)}
                                        onchange={() => select(ids.includes(row.id) ? ids.filter((id) => id !== row.id) : [...ids, row.id])}
                                    />
                                {/if}
                            </CommandOnly>
                            <button class="fh-row" onclick={() => edit(row)}>{@render summary(row)}</button>
                            {#if data.group(row).length === 2}<button onclick={() => select(data!.group(row).map((r) => r.id))}
                                    >View pair</button
                                >
                            {:else if data.suggested.has(row.id)}<button
                                    onclick={() => {
                                        tab = 'Transfers';
                                        select([row.id]);
                                    }}>Review</button
                                >{/if}
                        </div>
                    {:else}<p>No transactions match these filters.</p>{/each}
                    {#if count < matches.length}<button onclick={() => (count += 60)}>Show more</button>{/if}
                {/if}
            {/if}
        </fieldset>
    {/if}
</div>

<script lang="ts">
    import type { Counterparty } from '@hearthlog/sdk/data';
    import { CommandOnly } from '@hearthlog/sdk/ui';
    import { formatMoney } from '@hearthlog/sdk/format';
    import { blankParty, suggestedParties, fold, partyCandidates, partyStats, type History } from '../../finance/history.js';
    import { assignParty, mergeParties, saveParty } from '../../finance/history-commands.js';
    import { TRANSACTION_CATEGORIES } from '../../finance/categories.js';

    let {
        history,
        view,
        change,
    }: {
        history: History;
        view: (id: string) => void;
        change: (action: () => Promise<void>, message: string) => Promise<boolean>;
    } = $props();
    let id = $state('');
    let filter = $state('');
    let form = $state(blankParty());
    let editing = $state(false);
    let mergeId = $state('');
    let preview = $state(false);
    let selected = $state<string[]>([]);
    let count = $state(50);
    const person = $derived(history.parties.resolved.get(id));
    const stats = $derived(person && partyStats(history, person.id));
    const other = $derived(history.parties.resolved.get(mergeId));
    const matches = $derived(person ? partyCandidates(person, history.rows, [...history.accounts.values()]) : []);
    const suggestions = $derived(
        suggestedParties(history).filter((item) => fold(item.form.name + ' ' + item.form.accounts).includes(fold(filter))),
    );
    const visible = $derived(history.parties.active.filter((p) => fold([p.name, p.aliases, p.accounts].join(' ')).includes(fold(filter))));
    function open(p?: Counterparty) {
        id = p?.id || '';
        form = p
            ? { name: p.name, accounts: p.accounts, aliases: p.aliases, notes: p.notes, preferred_category: p.preferred_category }
            : blankParty(filter);
        editing = !p;
        preview = false;
        selected = [];
        mergeId = '';
        count = 50;
    }
    async function save() {
        let saved = '';
        if (
            await change(async () => {
                saved = await saveParty($state.snapshot(form), person);
            }, 'Counterparty saved')
        ) {
            id = saved;
            editing = false;
        }
    }
</script>

{#if editing || person}
    <div class="fh-bar">
        <button
            onclick={() => {
                id = '';
                editing = false;
            }}>← Directory</button
        >
        {#if person}<button onclick={() => view(person!.id)}>All payments</button>{/if}
    </div>
    {#if editing}
        <form
            class="fh-grid"
            onsubmit={(e) => {
                e.preventDefault();
                void save();
            }}
        >
            <label>Name<input required maxlength="160" bind:value={form.name} /></label>
            <label
                >Preferred category<select bind:value={form.preferred_category}
                    ><option value="">No preference</option>
                    {#each TRANSACTION_CATEGORIES.filter((c) => !['unknown', 'transfer'].includes(c.value)) as c}<option value={c.value}
                            >{c.label}</option
                        >{/each}
                </select></label
            >
            <label class="fh-wide"
                >Bank names and aliases<textarea placeholder="Separate with commas or new lines" bind:value={form.aliases}
                ></textarea></label
            >
            <label class="fh-wide"
                >Accounts and IBANs<textarea placeholder="Separate with commas or new lines" bind:value={form.accounts}></textarea></label
            >
            <label class="fh-wide">Notes<textarea bind:value={form.notes}></textarea></label>
            <CommandOnly><button class="fh-main" type="submit">Save counterparty</button></CommandOnly>
        </form>
    {:else if person && stats}
        <div class="fh-bar">
            <strong>{person.name}</strong>
            <CommandOnly
                ><button
                    onclick={() => {
                        open(person);
                        editing = true;
                    }}>Edit</button
                ></CommandOnly
            >
        </div>
        <p>{[person.aliases, person.accounts, person.notes].filter(Boolean).join(' · ')}</p>
        <div class="fh-soft">
            <div class="fh-bar">
                <span>Paid <b>{formatMoney(stats.paid)}</b></span><span>Received <b>{formatMoney(stats.received)}</b></span>
            </div>
            <small>Last payment {stats.last || '—'} · {stats.recurring} payments repeated in at least three months</small>
            {#if stats.months.size}<details>
                    <summary>Monthly spending</summary>
                    {#each [...stats.months] as [month, amount]}<div class="fh-bar"><span>{month}</span>{formatMoney(amount)}</div>{/each}
                </details>{/if}
        </div>
        <CommandOnly>
            {#if matches.length}
                <button
                    onclick={() => {
                        preview = !preview;
                        selected = matches.map((r) => r.id);
                    }}>Review {matches.length} possible past payments</button
                >
                {#if preview}
                    <div class="fh-bar">
                        <button onclick={() => (selected = selected.length ? [] : matches.map((r) => r.id))}
                            >{selected.length ? 'Clear selection' : 'Select all'}</button
                        >
                        <button
                            class="fh-main"
                            disabled={!selected.length}
                            onclick={async () => {
                                const rows = matches.filter((r) => selected.includes(r.id));
                                if (await change(() => assignParty(person!, rows), 'Payments linked')) preview = false;
                            }}>Link {selected.length} payments</button
                        >
                    </div>
                    {#each matches as r (r.id)}
                        <label class="fh-check"
                            ><input type="checkbox" value={r.id} bind:group={selected} />{r.due_date.slice(0, 10)} · {r.name} · {r.bank_account}
                            · {formatMoney(r.amount)}</label
                        >
                    {/each}
                {/if}
            {/if}
            {#if history.parties.active.length > 1}
                <details>
                    <summary>Merge a duplicate</summary>
                    <label
                        >Merge into {person.name}<select bind:value={mergeId}
                            ><option value="">Choose duplicate</option>
                            {#each history.parties.active.filter((p) => p.id !== person?.id) as p}<option value={p.id}
                                    >{p.name} {p.accounts}</option
                                >{/each}
                        </select></label
                    >
                    {#if other}
                        <p>{other.name} · {other.aliases} · {other.accounts}</p>
                        <p>
                            Move its aliases, accounts, notes and {history.rows.filter(
                                (r) => history.parties.resolved.get(r.counterparty_id)?.id === other?.id,
                            ).length} payments to {person.name}. This cannot be undone.
                        </p>
                        <button
                            onclick={async () => {
                                if (await change(() => mergeParties(person!, other!), 'Counterparties merged'))
                                    open(history.parties.resolved.get(id));
                            }}>Confirm merge</button
                        >
                    {/if}
                </details>
            {/if}
        </CommandOnly>
    {/if}
{:else}
    <div class="fh-bar">
        <input type="search" aria-label="Find counterparty" placeholder="Name, alias or account" bind:value={filter} />
        <CommandOnly><button class="fh-main" onclick={() => open()}>New counterparty</button></CommandOnly>
    </div>
    {#each visible.slice(0, count) as p (p.id)}
        <button class="fh-row" onclick={() => open(p)}
            ><span><b>{p.name}</b><small>{[p.aliases, p.accounts].filter(Boolean).join(' · ')}</small></span>›</button
        >
    {:else}
        <p>Save a counterparty here or from a transaction, then review earlier payments with matching names or accounts.</p>
    {/each}
    <CommandOnly>
        {#if suggestions.length}
            <h3>From payment history · {suggestions.length}</h3>
            {#each suggestions.slice(0, count) as item}
                <button
                    class="fh-row"
                    onclick={() => {
                        open();
                        form = { ...item.form, aliases: item.form.name };
                    }}
                >
                    <span><b>{item.form.name}</b><small>{item.form.accounts}</small></span><span>{item.count} × · Review</span>
                </button>
            {/each}
        {/if}
    </CommandOnly>
    {#if visible.length > count || suggestions.length > count}<button onclick={() => (count += 50)}>Show more</button>{/if}
{/if}

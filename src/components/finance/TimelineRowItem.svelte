<script module lang="ts">
    import type { TimelineKind } from "../../finance/timeline.js";

    export type RowLike = {
        id: string;
        name: string;
        amount: number;
        date: string;
        category: string;
        kind: TimelineKind;
        /** A plan a bank row looks like it paid: dimmed, out of the forecast until the user decides. */
        paused?: boolean;
        /** The account a bank row belongs to. */
        assetId?: string;
        /** `new` for a bank row nobody has looked at yet. */
        review?: string;
    };
    /** This row's stretch of the balance line, as shares of its width: entering from above, at the row, leaving below. */
    export type BalanceThread = { from: number; at: number; to: number; floor: number | null };
    export type BalanceTone = "default" | "low" | "below";
</script>

<script lang="ts">
    import { DropdownMenu } from "bits-ui";
    import { format, parseISO } from "date-fns";
    import { categoryLabel } from "../../finance/categories.js";
    import { categoryIcon } from "../../finance/category-icons.js";
    import { planActions, rowAccounts } from "../../finance/account-context.js";
    import { formatMoney } from "@hearthlog/sdk/format";
    import IconClock from "~icons/mdi/clock-outline";
    import IconDone from "~icons/mdi/check-all";
    import { CommandOnly } from "@hearthlog/sdk/ui";
    import { CommandConfirmDialog } from "@hearthlog/sdk/ui";
    import { SyncStateBadge } from "@hearthlog/sdk/ui";
    import IconCheck from "~icons/mdi/check";
    import IconDots from "~icons/mdi/dots-horizontal";

    let {
        row,
        today,
        firstOfDay = false,
        divider = false,
        balance = null,
        balanceTone = "default",
        thread = null,
        selected = false,
        busy = false,
        highlighted = false,
        flash = false,
        onSelect,
        onEdit,
        onMarkDone,
        onRestore,
        onDelete,
        onHover,
    }: {
        row: RowLike;
        today: string;
        firstOfDay?: boolean;
        /** A hairline above the first row of a day that follows another day. */
        divider?: boolean;
        /** The running balance after this row, for plans. */
        balance?: number | null;
        balanceTone?: BalanceTone;
        /** Drawn beside the balance when the ledger has room for its columns. */
        thread?: BalanceThread | null;
        selected?: boolean;
        busy?: boolean;
        highlighted?: boolean;
        flash?: boolean;
        onSelect?: (row: RowLike, selected: boolean) => void;
        onEdit?: (row: RowLike) => void;
        onMarkDone?: (row: RowLike) => void | Promise<void>;
        onRestore?: (row: RowLike) => void | Promise<void>;
        onDelete?: (row: RowLike) => void | Promise<void>;
        onHover?: (row: RowLike | null) => void;
    } = $props();

    let confirmDelete = $state(false);
    const day = $derived(parseISO(row.date));
    const planned = $derived(row.kind === "planned");
    /** Today's plan can leave the outlook early; tomorrow it is done anyway. */
    const markable = $derived(planned && row.date === today);
    /** Only a row done ahead of its day can go back to plans; earlier days are done by date. */
    const restorable = $derived(row.kind === "done" && row.date >= today);
    const name = $derived(row.name || "Untitled");
    const Icon = $derived(categoryIcon(row.category));
    const accounts = rowAccounts();
    const account = $derived(row.assetId ? accounts().get(row.assetId) ?? null : null);
    const metadata = $derived([categoryLabel(row.category), account?.name].filter(Boolean).join(" · "));
    const unreviewed = $derived(row.review === "new");
    const plans = planActions();
    let deciding = $state(false);
    async function decide(confirm: boolean): Promise<void> {
        if (!plans || deciding) return;
        deciding = true;
        try {
            await (confirm ? plans.confirm(row.id) : plans.decline(row.id));
        } finally {
            deciding = false;
        }
    }
    const balanceTitle = $derived(
        balanceTone === "low" || balanceTone === "below" ? "Lowest balance ahead"
            : "Balance after this plan",
    );
</script>

<div
    class="timeline-row"
    class:divider
    class:planned
    class:paused={row.paused}
    class:selected
    class:highlighted
    class:flash
    class:markable
    class:is-today={row.date === today}
    data-row-id={row.id}
    data-kind={row.kind}
    data-date={row.date}
    role="group"
    aria-label={name}
    onmouseenter={() => onHover?.(row)}
    onmouseleave={() => onHover?.(null)}
>
    <div class="cell-check" data-row-check>
        <label class="check-hit">
            <input
                type="checkbox"
                class="h-4 w-4 rounded border-[var(--stor-field-border)] accent-[var(--stor-action)]"
                checked={selected}
                aria-label={`Select ${name}`}
                onchange={(event) => onSelect?.(row, event.currentTarget.checked)}
            />
        </label>
    </div>
    <div class="cell-date" aria-hidden="true">
        {#if firstOfDay}<b class="daynum">{format(day, "d")}</b><span>{format(day, "EEE")}</span>{/if}
    </div>
    <span class="tile" data-category={row.category} aria-hidden="true"><Icon class="h-[18px] w-[18px]" /></span>
    <button type="button" class="cell-main" onclick={() => onEdit?.(row)}>
        <span class="sr-only">{format(day, "EEE d MMM yyyy")}</span>
        <span class="name-line">
            {#if unreviewed}<span class="new-dot" title="From the bank, not reviewed yet"></span>{/if}
            <span class="name">{name}</span>
            <SyncStateBadge entityId={`transaction:${row.id}`} />
        </span>
        {#if row.paused}
            <span class="category paid-note"><IconCheck class="h-3.5 w-3.5 shrink-0" /><span class="paid-text">Looks paid · not counted until you decide</span></span>
        {:else}
            <span class="category">
                {#if planned}
                    <IconClock class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span class="plan-label">Planned · </span>
                {:else}
                    <IconDone class="h-3.5 w-3.5 shrink-0 text-[var(--stor-positive)]" aria-hidden="true" />
                    <span class="sr-only">Done</span>
                {/if}
                <span class="metadata" title={metadata}>{metadata}</span>
            </span>
        {/if}
    </button>
    <div class="cell-amount">
        <span class="amount" class:income={row.amount > 0}>{formatMoney(row.amount, { signed: true })}</span>
        {#if balance !== null}
            <span class="balance {balanceTone}" title={balanceTitle} data-balance>
                <span class="sr-only">{balanceTitle}</span>
                {balanceTone === "default" ? formatMoney(balance) : `Low · ${formatMoney(balance)}`}
            </span>
        {/if}
    </div>
    {#if thread}
        <span class="thread" aria-hidden="true">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                {#if thread.floor !== null}<path class="floor" d="M{thread.floor} 0V100" />{/if}
                <path d="M{thread.from} 0Q{thread.at} 12.5 {thread.at} 50T{thread.to} 100" />
            </svg>
            {#if balance !== null}<i class={balanceTone} style:left="{thread.at}%"></i>{/if}
        </span>
    {/if}
    <div class="cell-end">
        {#if row.paused && plans}
            <CommandOnly>
                <span class="paid-actions">
                    <button type="button" class="paid-button primary" disabled={deciding} onclick={() => void decide(true)}>Confirm</button>
                    <button type="button" class="paid-button" disabled={deciding} onclick={() => void decide(false)}>Not this one</button>
                </span>
            </CommandOnly>
        {:else if markable}
            <CommandOnly>
                <button type="button" class="done-button" disabled={busy} aria-label={`Mark ${name} done`} onclick={() => void onMarkDone?.(row)}>
                    <IconCheck class="h-3.5 w-3.5" />Done
                </button>
            </CommandOnly>
        {/if}
    </div>
    <div class="cell-menu">
        <CommandOnly>
            <DropdownMenu.Root>
                <DropdownMenu.Trigger
                    class="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--stor-muted-text)] hover:bg-[var(--stor-surface-muted)] hover:text-[var(--stor-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stor-focus)] disabled:opacity-40"
                    aria-label={`Actions for ${name}`}
                    disabled={busy}
                >
                    <IconDots class="h-4.5 w-4.5" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                    <DropdownMenu.Content side="bottom" align="end" sideOffset={4} loop class="stor-menu z-[var(--stor-layer-menu)] w-44 overflow-hidden py-1">
                        <DropdownMenu.Item class="cursor-default px-3 py-1.5 text-sm text-[var(--stor-ink)] outline-none data-[highlighted]:bg-[var(--stor-surface-muted)]" onSelect={() => onEdit?.(row)}>
                            Edit details
                        </DropdownMenu.Item>
                        {#if row.kind === "planned" || restorable}
                            <DropdownMenu.Item
                                class="cursor-default px-3 py-1.5 text-sm text-[var(--stor-ink)] outline-none data-[highlighted]:bg-[var(--stor-surface-muted)]"
                                onSelect={() => void (restorable ? onRestore?.(row) : onMarkDone?.(row))}
                            >
                                {restorable ? "Restore to plans" : "Mark done"}
                            </DropdownMenu.Item>
                        {/if}
                        <DropdownMenu.Item class="cursor-default px-3 py-1.5 text-sm text-[var(--stor-negative)] outline-none data-[highlighted]:bg-[var(--stor-negative-soft)]" onSelect={() => (confirmDelete = true)}>
                            Delete
                        </DropdownMenu.Item>
                    </DropdownMenu.Content>
                </DropdownMenu.Portal>
            </DropdownMenu.Root>
        </CommandOnly>
    </div>
</div>

<CommandConfirmDialog
    show={confirmDelete}
    title="Delete transaction"
    message={`Delete “${name}”?`}
    onConfirm={async () => {
        confirmDelete = false;
        await onDelete?.(row);
    }}
    onCancel={() => (confirmDelete = false)}
/>

<style>
    .timeline-row {
        display: grid;
        /* Fixed space for figures keeps the balance line continuous across different amounts. */
        grid-template-columns: 2rem 3.25rem 2.125rem minmax(0, 1fr) auto clamp(5rem, 10cqi, 8rem) 10rem 2.25rem;
        grid-template-areas: "check date tile main actions graph amount menu";
        align-items: center;
        column-gap: 0.625rem;
        position: relative;
        min-height: 3rem;
        padding-inline: 0.25rem;
        transition: background-color 120ms ease;
    }
    .timeline-row.divider { box-shadow: inset 0 1px color-mix(in srgb, var(--stor-border) 70%, transparent); }
    .timeline-row:hover,
    .timeline-row.highlighted { background: var(--stor-surface-hover); }
    .timeline-row.selected { background: var(--stor-selected); }
    .timeline-row.flash { animation: row-flash 1.8s ease-out; }
    @keyframes row-flash {
        from { background-color: var(--stor-selected); }
        to { background-color: transparent; }
    }
    /* The checkbox keeps its column but only shows on hover, focus, a selected row or while selecting. */
    .cell-check { grid-area: check; align-self: stretch; opacity: 0; transition: opacity 120ms ease; }
    .cell-check:focus-within, .selected .cell-check, :global([data-selecting="true"]) .cell-check { opacity: 1; }
    @media (hover: hover) {
        /* The shell hides selection until a long press on phones. A narrow mouse window still needs a target. */
        .timeline-row .cell-check { display: block; }
        .timeline-row:hover .cell-check { opacity: 1; }
    }
    .check-hit { display: flex; height: 100%; min-height: 2.75rem; align-items: center; justify-content: center; cursor: pointer; }
    .cell-date {
        grid-area: date;
        display: flex;
        flex-direction: column;
        font-size: 11.5px;
        line-height: 14px;
        color: var(--stor-muted-text);
    }
    .daynum { font-size: 20px; line-height: 22px; font-weight: 600; letter-spacing: -0.035em; color: var(--stor-ink); }
    .is-today .cell-date, .is-today .daynum { color: var(--stor-accent-text); }
    .tile {
        grid-area: tile;
        display: grid;
        place-items: center;
        width: 100%;
        aspect-ratio: 1;
        border-radius: 34%;
        color: white;
        background: #666976;
    }
    .tile[data-category="income"] { background: #178566; }
    .tile[data-category="housing"] { background: #b85b25; }
    .tile[data-category="food"] { background: #398457; }
    .tile[data-category="transport"] { background: #3372b3; }
    .tile[data-category="subscriptions"] { background: #6554b5; }
    .tile[data-category="health"] { background: #ad4560; }
    .tile[data-category="shopping"] { background: #a5653d; }
    .tile[data-category="leisure"] { background: #8754b5; }
    .tile[data-category="kids"] { background: #257681; }
    .tile[data-category="gifts"] { background: #a14681; }
    .tile[data-category="transfer"] { background: #486288; }
    .cell-main {
        grid-area: main;
        display: flex;
        min-width: 0;
        flex-direction: column;
        justify-content: center;
        align-self: stretch;
        padding: 0.375rem 0;
        border: 0;
        background: transparent;
        text-align: left;
        border-radius: 8px;
    }
    button.cell-main:focus-visible { outline: 2px solid var(--stor-focus); outline-offset: -2px; }
    button.cell-main:hover .name { text-decoration: underline; text-decoration-color: var(--stor-border-strong); text-underline-offset: 3px; }
    .name-line { display: inline-flex; min-width: 0; align-items: center; gap: 0.375rem; }
    .name { overflow: hidden; min-width: 0; font-size: 14px; line-height: 20px; font-weight: 600; color: var(--stor-ink); text-overflow: ellipsis; white-space: nowrap; }
    /* The existing edit button covers the entire payment except for its independent controls. */
    .cell-main::after { content: ""; position: absolute; inset: 0; }
    .cell-check, .cell-end, .cell-menu { z-index: 1; }
    .category { display: flex; align-items: center; gap: 0.25rem; font-size: 12px; line-height: 16px; color: var(--stor-muted-text); white-space: nowrap; }
    .new-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--stor-action); }
    .metadata { overflow: hidden; min-width: 0; text-overflow: ellipsis; }
    .paid-note { min-width: 0; font-weight: 600; color: var(--stor-accent-text); }
    .paid-text { overflow: hidden; min-width: 0; text-overflow: ellipsis; }
    .paused { background: color-mix(in srgb, var(--stor-accent-soft, var(--stor-selected)) 45%, transparent); }
    .paused .amount { color: var(--stor-faint-text); text-decoration: line-through; text-decoration-color: var(--stor-border-strong); }
    .paid-actions { display: inline-flex; gap: 6px; }
    .paid-button { height: 1.75rem; padding: 0 0.625rem; border: 0; border-radius: 999px; background: var(--stor-surface-raised); box-shadow: var(--stor-elevation-2); font-size: 12px; font-weight: 600; color: var(--stor-ink); white-space: nowrap; }
    .paid-button.primary { background: var(--stor-action); box-shadow: none; color: var(--stor-action-text, #fff); }
    .paid-button:disabled { opacity: 0.45; }
    .cell-amount { grid-area: amount; display: flex; flex-direction: column; align-items: flex-end; font-variant-numeric: tabular-nums; }
    .amount { font-size: 14px; line-height: 20px; font-weight: 600; white-space: nowrap; color: var(--stor-ink); }
    .amount.income { color: var(--stor-positive); }
    .balance { font-size: 12px; line-height: 16px; color: var(--stor-muted-text); white-space: nowrap; }
    .balance.low { color: var(--stor-accent-text); font-weight: 600; }
    .balance.below { color: var(--stor-warning); font-weight: 600; }
    .cell-end { grid-area: actions; display: flex; align-items: center; justify-content: flex-end; }
    .cell-menu { grid-area: menu; display: flex; justify-content: flex-end; }
    .done-button {
        display: inline-flex;
        height: 1.75rem;
        align-items: center;
        gap: 0.25rem;
        padding: 0 0.625rem;
        border: 0;
        border-radius: 999px;
        background: var(--stor-surface-raised);
        box-shadow: var(--stor-elevation-2);
        font-size: 12px;
        font-weight: 600;
        color: var(--stor-ink);
    }
    .done-button:hover { box-shadow: var(--stor-control-shadow-hover); }
    .done-button:disabled { opacity: 0.45; }
    .thread { grid-area: graph; position: relative; align-self: stretch; pointer-events: none; }
    .thread svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .thread path { fill: none; stroke: var(--stor-action); stroke-opacity: 0.75; stroke-width: 1.5; vector-effect: non-scaling-stroke; }
    .thread .floor { stroke: var(--stor-border-strong); stroke-opacity: 1; stroke-width: 1; stroke-dasharray: 2 4; }
    .thread i {
        position: absolute;
        top: 50%;
        width: 7px;
        height: 7px;
        border: 1.5px solid var(--stor-action);
        border-radius: 50%;
        background: var(--stor-surface);
        transform: translate(-50%, -50%);
    }
    .thread i:is(.low, .below) { width: 9px; height: 9px; background: var(--stor-action); }
    .thread i.below { border-color: var(--stor-warning); background: var(--stor-warning); }

    @container finance-ledger (max-width: 850px) {
        .timeline-row {
            grid-template-columns: 2rem 2.5rem 2rem minmax(0, 1fr) auto auto 2.25rem;
            grid-template-areas: "check date tile main actions amount menu";
            column-gap: 0.5rem;
        }
        .thread { display: none; }
        .paused {
            grid-template-areas: "check date tile main main amount menu" "check date tile actions actions actions menu";
        }
        .paused .cell-end { justify-content: start; padding-bottom: 0.375rem; }
    }
    @media (max-width: 639px) {
        .timeline-row {
            grid-template-columns: 2rem 1.875rem minmax(0, 1fr) auto;
            grid-template-areas: "date tile main amount";
            padding-inline: 0.625rem;
            column-gap: 0.5rem;
        }
        .paused, .markable {
            grid-template-areas: "date tile main amount" "date tile actions actions";
        }
        .cell-end { justify-content: start; padding-bottom: 0.375rem; }
        .cell-end:not(:has(button)), .cell-menu { display: none; }
        /* Long press starts selection. Keep the date and replace the icon with a checkbox. */
        .cell-check { grid-area: tile; pointer-events: none; }
        .cell-check:focus-within, .selected .cell-check, :global([data-selecting="true"]) .cell-check { pointer-events: auto; }
        .cell-check:focus-within ~ .tile, .selected .tile, :global([data-selecting="true"]) .tile { visibility: hidden; }
        @media (hover: hover) {
            .timeline-row:hover .cell-check { pointer-events: auto; }
            .timeline-row:hover .tile { visibility: hidden; }
        }
        .daynum { font-size: 17px; }
        .amount { font-size: 13px; }
        .balance { font-size: 11px; }
        .plan-label { position: absolute; clip-path: inset(50%); }
        .paid-text { white-space: normal; }
        .paid-button, .done-button { min-height: 2.25rem; }
        .name-line { flex-wrap: wrap; row-gap: 0; }
        .new-dot + .name { max-width: calc(100% - 1rem); }
    }
</style>

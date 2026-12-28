<script lang="ts">
    import { format, parseISO } from "date-fns";
    import type { BalanceRange, MonthFlow, TimelineRow } from "../../data/finance-timeline.js";
    import type { TimelineShow } from "../../finance/timeline.js";
    import { monthKeyOf } from "@hearthlog/sdk/axis";
    import { formatAmount } from "@hearthlog/sdk/format";
    import { balancePath, balanceScale } from "../../finance/balance-line.js";
    import TimelineRowItem, { type BalanceTone, type RowLike } from "./TimelineRowItem.svelte";
    import type { DraftRow } from "./transaction-draft.js";
    import type { MonthData } from "./timeline-months.svelte.js";

    type RowEntry = { type: "row"; key: string; row: TimelineRow; divider: boolean; balance: number | null; tone: BalanceTone; draft?: boolean };
    type Entry = RowEntry | { type: "today"; key: string };

    let {
        monthKey,
        data,
        today,
        show,
        floor,
        available,
        range,
        pastRange,
        flow = null,
        selectedIds,
        busyId = null,
        flashId = null,
        hoveredId = null,
        hoveredDate = null,
        draft = null,
        adding = false,
        onSelect,
        onEdit,
        onMarkDone,
        onRestore,
        onDelete,
        onHover,
    }: {
        monthKey: string;
        data: MonthData | undefined;
        today: string;
        show: TimelineShow;
        floor: number;
        available: number;
        range: BalanceRange;
        pastRange: BalanceRange;
        flow?: MonthFlow | null;
        selectedIds: Set<string>;
        busyId?: string | null;
        flashId?: string | null;
        hoveredId?: string | null;
        hoveredDate?: string | null;
        draft?: DraftRow | null;
        adding?: boolean;
        onSelect: (row: RowLike, selected: boolean) => void;
        onEdit: (row: RowLike) => void;
        onMarkDone: (row: RowLike) => void | Promise<void>;
        onRestore: (row: RowLike) => void | Promise<void>;
        onDelete: (row: RowLike) => void | Promise<void>;
        onHover?: (row: RowLike | null) => void;
    } = $props();

    /**
     * Balances follow the Today line through the plans; done rows never show
     * one as a figure. Months from today's on show balances; earlier months and done
     * history show their flows.
     */
    const tracked = $derived(show !== "done");
    const isTodayMonth = $derived(monthKey === monthKeyOf(today));
    const afterToday = $derived(monthKey > monthKeyOf(today));
    const balances = $derived(tracked && (isTodayMonth || afterToday));
    const title = $derived(format(parseISO(`${monthKey}-01`), "MMMM yyyy"));

    /** Lays out the SQL-ordered rows and places the Today line between them. */
    const layout = $derived.by<{ entries: Entry[] }>(() => {
        if (!data) return { entries: [] };
        const result: Entry[] = [];
        let todayPlaced = false;
        let lastDate: string | null = null;
        const placeToday = () => {
            if (todayPlaced || !isTodayMonth) return;
            todayPlaced = true;
            result.push({ type: "today", key: "today" });
            lastDate = null;
        };
        // The new transaction goes last on its day, where the saved row will be; once that row is here, it is the one.
        const drafted = draft && !data.rows.some((row) => row.id === draft.id) ? draftRow(draft) : null;
        const before = drafted ? data.rows.findIndex((row) => row.section > drafted.section || (row.section === drafted.section && row.date > drafted.date)) : -1;
        const rows = drafted ? data.rows.toSpliced(before < 0 ? data.rows.length : before, 0, drafted) : data.rows;
        for (const row of rows) {
            // Below Today: plans, and rows marked done ahead of their day.
            if (row.section === 1) placeToday();
            const entry: RowEntry = {
                type: "row",
                key: row.id,
                row,
                divider: row.firstOfDay && lastDate !== null,
                balance: row.balanceAfter,
                draft: row === drafted,
                tone: row.isLow && row.balanceAfter !== null ? (row.balanceAfter < floor ? "below" : "low") : "default",
            };
            lastDate = row.date;
            result.push(entry);
        }
        placeToday();
        return { entries: result };
    });
    const entries = $derived(layout.entries);

    /** The new transaction as a row of this month, with the balance it would leave. */
    function draftRow(item: DraftRow): TimelineRow {
        const section = item.status === "archived" && item.date <= today ? 0 : 1;
        const sameSection = (data?.rows ?? []).filter((row) => row.section === section && row.date <= item.date);
        const last = sameSection.findLast((row) => row.balanceAfter !== null)?.balanceAfter;
        const start = last ?? (isTodayMonth ? available : data?.stats.start ?? available);
        return {
            ...item,
            kind: item.status === "archived" || item.date < today ? "done" : "planned",
            section,
            balanceAfter: section === 1 && item.status === "active" && balances ? start + item.amount : null,
            pastBalance: null,
            paused: false,
            assetId: "",
            review: "",
            firstOfDay: !sameSection.some((row) => row.date === item.date),
            isLow: false,
        };
    }

    const empty = $derived(!!data && data.rows.length === 0 && !isTodayMonth);
    const count = $derived(data?.rows.length ?? 0);
    const change = $derived(data ? data.stats.end - data.stats.start : 0);
    /** Today's month counts what is done and what is planned; other months are all one or the other. */
    const totals = $derived(isTodayMonth && flow ? flow : data?.stats ?? { income: 0, expense: 0 });
    const net = $derived(totals.income + totals.expense);
    /** A month after the current one holds plans only. */
    const planned = $derived(afterToday);

    // The balance line runs through every month: solid from Today through the plans, dotted above it, where the
    // balance is worked back from today's. Rows differ in height, so the points are read from the page whenever
    // the rows or the space change.
    const hasPast = $derived(show !== "planned" && !afterToday);
    let section = $state<HTMLElement>();
    let lineWidth = $state(0);
    let lineHeight = $state(0);
    type Mark = { amount: number; tone: BalanceTone | "now" | "past"; y: number };
    let marks = $state.raw<Mark[]>([]);
    $effect(() => {
        const rows = new Map<string, Omit<Mark, "y">>();
        for (const entry of entries) {
            // The line runs through saved rows only.
            if (entry.type !== "row" || entry.draft) continue;
            if (entry.balance !== null) rows.set(entry.key, { amount: entry.balance, tone: entry.tone });
            else if (entry.row.pastBalance !== null) rows.set(entry.key, { amount: entry.row.pastBalance, tone: "past" });
        }
        if (!section || lineWidth === 0 || lineHeight === 0) {
            marks = [];
            return;
        }
        marks = [...section.querySelectorAll<HTMLElement>("[data-row-id], [data-today-line]")].flatMap((element) => {
            const mark = element.dataset.rowId ? rows.get(element.dataset.rowId) : { amount: available, tone: "now" as const };
            return mark ? [{ ...mark, y: element.offsetTop + element.offsetHeight / 2 }] : [];
        });
    });
    const line = $derived.by(() => {
        if (!data || lineWidth === 0) return null;
        // The limit is on the scale only when the balance ahead goes under it; otherwise it would flatten the line.
        const crossed = tracked && range.min < floor;
        const ranges = [...(tracked ? [range] : []), ...(show !== "planned" ? [pastRange] : [])];
        const low = Math.min(available, ...ranges.map(({ min }) => min));
        const high = Math.max(available, crossed ? floor : available, ...ranges.map(({ max }) => max));
        const scale = balanceScale(low, high, lineWidth, lineWidth < 40 ? 6 : 12);
        const points = marks.map((mark) => ({ ...mark, x: scale(mark.amount) }));
        const now = points.find((point) => point.tone === "now");
        const past = points.filter((point) => point.tone === "past");
        const opening = data.stats.opening === null ? null : scale(data.stats.opening);
        return {
            points: points.filter((point) => point.tone !== "past"),
            past: hasPast ? balancePath(now ? [...past, now] : past, opening, isTodayMonth ? null : lineHeight) : "",
            ahead: balances ? balancePath(points.filter((point) => point.tone !== "past"), isTodayMonth ? null : scale(data.stats.start), lineHeight) : "",
            floor: crossed && balances ? scale(floor) : null,
            floorTop: now?.y ?? 0,
        };
    });
</script>

{#snippet rowView(entry: RowEntry)}
    <TimelineRowItem
        row={entry.row}
        {today}
        firstOfDay={entry.row.firstOfDay}
        divider={entry.divider}
        balance={entry.balance}
        balanceTone={entry.tone}
        selected={selectedIds.has(entry.row.id)}
        busy={busyId === entry.row.id}
        highlighted={hoveredDate === entry.row.date || hoveredId === entry.row.id}
        flash={flashId === entry.row.id}
        draft={entry.draft}
        panelDraft={adding && entry.row.id === draft?.id}
        {onSelect}
        {onEdit}
        {onMarkDone}
        {onRestore}
        {onDelete}
        {onHover}
    />
{/snippet}

<section class="month" class:empty bind:this={section} aria-label={title}>
    <header class="month-head" data-month-head>
        <h3 class="stor-title-2 month-title">{title}</h3>
        {#if !data}
            <span class="month-stats" data-balance>Loading…</span>
        {:else if empty}
            <span class="month-stats" data-balance>No transactions{#if balances}{" · "}<b>{formatAmount(data.stats.end)}</b>{/if}</span>
        {:else}
            <span
                data-balance
                class="month-stats"
                title={balances
                    ? `Starts ${formatAmount(data.stats.start)} · In ${formatAmount(totals.income, { signed: true })} · Out ${formatAmount(totals.expense)} · Ends ${formatAmount(data.stats.end)}`
                    : `In ${formatAmount(totals.income, { signed: true })} · Out ${formatAmount(totals.expense)} · Net ${formatAmount(net, { signed: true })}`}
            >
                <span class="in-out">In {formatAmount(totals.income)} · Out {formatAmount(Math.abs(totals.expense))} ·</span>{" "}<b class:income={net > 0}>{formatAmount(net, { signed: true })} Kč</b>{" "}{planned ? "planned" : "net"}<span class="count">{" · "}{count} {count === 1 ? "transaction" : "transactions"}</span>
            </span>
        {/if}
    </header>

    {#if !data}
        <div class="placeholder" role="status" aria-label={`Loading ${title}`}>
            {#each [0, 1, 2] as line (line)}<span class="motion-safe:animate-pulse"></span>{/each}
        </div>
    {:else}
        {#each entries as entry (entry.key)}
            {#if entry.type === "row"}
                {@render rowView(entry)}
            {:else}
                <div class="today-line" data-today-line>
                    <b>Today</b>
                    <span>{format(parseISO(today), "EEE d MMM")}</span>
                    <span class="today-available" data-balance><b>{formatAmount(available)} Kč</b> available</span>
                </div>
            {/if}
        {/each}
    {/if}
    {#if balances || hasPast}
        <div class="line" data-balance aria-hidden="true" bind:clientWidth={lineWidth} bind:clientHeight={lineHeight}>
            {#if line}
                <svg width={lineWidth} height={lineHeight}>
                    {#if line.floor !== null}<path class="floor" d="M{line.floor} {line.floorTop}V{lineHeight}" />{/if}
                    {#if line.past}<path class="run past" d={line.past} />{/if}
                    {#if line.ahead}<path class="run" class:quiet={empty} d={line.ahead} />{/if}
                    {#each line.points as point (point.y)}
                        <circle class={point.tone} cx={point.x} cy={point.y} r={point.tone === "default" ? 3.2 : 4.6} />
                    {/each}
                </svg>
            {/if}
        </div>
    {/if}
</section>

<style>
    /* The line's place, shared with the rows, which leave a column free for it. */
    .month {
        --month-inset: 0.5rem;
        --line-width: clamp(5rem, 10cqi, 8rem);
        --line-right: 13.75rem;
        --line-space: 0rem;
        position: relative;
        padding: 0 var(--month-inset) 0.5rem;
    }
    /* Above the sticky heading, so the line runs through it; heading text keeps to the left. */
    .line { position: absolute; z-index: 3; top: 0; right: calc(var(--month-inset) + var(--line-right)); bottom: 0; width: var(--line-width); pointer-events: none; }
    .line svg { position: absolute; inset: 0; overflow: visible; }
    .line path { fill: none; stroke-linecap: round; }
    .run { stroke: var(--stor-action); stroke-width: 1.7; }
    /* Worked back from today, not recorded. */
    .run.past { stroke-width: 2.2; stroke-dasharray: 0.1 5; opacity: 0.8; }
    /* Nothing is planned here, so the balance is only carried over. */
    .run.quiet { stroke-width: 1.5; stroke-dasharray: 2 5; opacity: 0.75; }
    .floor { stroke: var(--stor-border-strong); stroke-width: 1; stroke-dasharray: 2 4; }
    .line circle { fill: var(--stor-surface); stroke: var(--stor-action); stroke-width: 1.7; }
    .line circle:is(.low, .below, .now) { stroke: var(--stor-surface); stroke-width: 2; }
    .line circle.low { fill: var(--stor-action); }
    .line circle.below { fill: var(--stor-warning); }
    .line circle.now { fill: var(--stor-now); }
    .month-head {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: baseline;
        gap: 0.875rem;
        margin: 0;
        padding: 0.625rem 0;
        background: var(--stor-surface);
    }
    .empty .month-head { position: relative; padding-top: 0.75rem; opacity: 0.7; }
    .month-title { margin: 0; color: var(--stor-ink); white-space: nowrap; }
    .month-stats { overflow: hidden; min-width: 0; text-overflow: ellipsis; font-size: var(--stor-text-small); line-height: var(--stor-text-small-line); color: var(--stor-muted-text); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .month-stats b { font-weight: 600; color: var(--stor-ink); }
    .month-stats b.income { color: var(--stor-positive); }
    .in-out { display: none; }
    @container finance-ledger (min-width: 900px) {
        .in-out { display: inline; }
        .count { display: none; }
    }
    .placeholder { display: flex; min-height: 21rem; flex-direction: column; gap: 0.625rem; padding: 0.75rem 0 1rem; }
    .placeholder span { height: 1.5rem; border-radius: 8px; background: var(--stor-surface-muted); }
    .today-line {
        position: relative;
        display: flex;
        align-items: center;
        gap: 0.625rem;
        min-height: 1.875rem;
        padding: 0.25rem 0.75rem;
        background: linear-gradient(90deg, var(--stor-accent-soft), color-mix(in srgb, var(--stor-accent-soft) 45%, transparent));
        color: var(--stor-accent-text);
        font-size: var(--stor-text-small);
        flex-wrap: wrap;
        row-gap: 0;
    }
    .today-line b { font-weight: 600; }
    .today-available { margin-left: auto; font-variant-numeric: tabular-nums; }
    @container finance-ledger (max-width: 850px) {
        .month { --line-width: 4.5rem; --line-right: 11.5rem; }
    }
    /* The narrowest list has the line at its right edge, past the amounts. */
    @media (max-width: 639px) {
        .month { --line-width: 1.875rem; --line-right: 0.375rem; }
        .month { --line-space: 1.75rem; }
        :global([data-phone-balance="off"]) .month { --line-space: 0rem; }
        .today-line { padding-inline: 0.625rem calc(0.625rem + var(--line-space)); }
    }
    /* Phones name the month in the toolbar above the list, so headers here only divide months. */
    @media (max-width: 767px) {
        .month { --month-inset: 0rem; }
        .month-head { position: relative; padding: 0.875rem calc(0.625rem + var(--line-space)) 0.5rem 0.625rem; }
        .count { display: none; }
        .month-title { font-size: var(--stor-text-title-3); line-height: var(--stor-text-title-3-line); }
    }
</style>

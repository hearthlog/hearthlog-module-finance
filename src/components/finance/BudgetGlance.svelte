<script lang="ts">
    import type { BudgetPlanSummary } from "../../data/budgets.js";
    import { formatAmount, formatMoney, formatNumber } from "@hearthlog/sdk/format";
    import { CommandOnly, DataValue, HeaderGlance } from "@hearthlog/sdk/ui";
    import IconCheck from "~icons/mdi/check-circle-outline";
    import IconPencil from "~icons/mdi/pencil-outline";
    import IconContentCopy from "~icons/mdi/content-copy";
    import IconPlus from "~icons/mdi/plus";
    import IconDelete from "~icons/mdi/delete-outline";

    let {
        plan,
        incomeCount,
        expenseCount,
        autoScheduledCount,
        isTimelineActive,
        onSetActive,
        onRename,
        onDuplicate,
        onCreate,
        onDelete,
    }: {
        plan: BudgetPlanSummary;
        incomeCount: number;
        expenseCount: number;
        autoScheduledCount: number;
        isTimelineActive: boolean;
        onSetActive: () => void;
        onRename: () => void;
        onDuplicate: () => void;
        onCreate: () => void;
        onDelete: () => void;
    } = $props();

    let open = $state(false);

    const remaining = $derived(plan.income_total - plan.expense_total);
    const totalCount = $derived(incomeCount + expenseCount);
    const savingsRate = $derived(
        plan.income_total > 0
            ? Math.round((remaining / plan.income_total) * 1000) / 10
            : 0,
    );
    const tone = $derived<"positive" | "negative" | "default">(
        remaining > 0 ? "positive" : remaining < 0 ? "negative" : "default",
    );

    function leave(action: () => void): void {
        open = false;
        action();
    }
</script>

<HeaderGlance
    bind:open
    testId="budget-glance"
    title={plan.name}
    label="Monthly surplus"
    value={formatMoney(remaining, { signed: remaining !== 0 })}
    phoneLabel="Monthly surplus"
    phoneValue={formatAmount(remaining, { signed: remaining !== 0 })}
    phoneUnit="Kč"
    {tone}
    width="376px"
>
    <div class="glance-body">
        <div class="glance-head">
            <span class="plan-name max-md:hidden">{plan.name}</span>
            {#if isTimelineActive}
                <span class="active-pill">
                    <span class="active-dot" aria-hidden="true"></span>
                    Active on timeline
                </span>
            {/if}
        </div>

        <div class="metrics" aria-label="Budget summary">
            <div class="metric-cell">
                <span class="metric-label">Planned income</span>
                <strong class="metric-value positive">
                    <DataValue>{formatMoney(plan.income_total, { signed: plan.income_total > 0 })}</DataValue>
                </strong>
                <span class="metric-sub">{incomeCount} {incomeCount === 1 ? "source" : "sources"}</span>
            </div>

            <div class="metric-cell">
                <span class="metric-label">Planned expenses</span>
                <strong class="metric-value">
                    <DataValue>{plan.expense_total > 0 ? formatMoney(-plan.expense_total) : formatMoney(0)}</DataValue>
                </strong>
                <span class="metric-sub">{expenseCount} {expenseCount === 1 ? "item" : "items"}</span>
            </div>

            <div class="metric-cell">
                <span class="metric-label">Monthly surplus</span>
                <strong class="metric-value" class:positive={remaining > 0} class:negative={remaining < 0}>
                    <DataValue>{formatMoney(remaining, { signed: remaining !== 0 })}</DataValue>
                </strong>
                <span class="metric-sub">{formatNumber(savingsRate, 1)}% savings rate</span>
            </div>

            <div class="metric-cell">
                <span class="metric-label">Auto-scheduled</span>
                <strong class="metric-value">
                    <DataValue>{autoScheduledCount} / {totalCount}</DataValue>
                </strong>
                <span class="metric-sub">Recurring rules → Cash Flow</span>
            </div>
        </div>

        <CommandOnly>
            <div class="actions">
                {#if !isTimelineActive}
                    <button type="button" class="foot-btn accent" onclick={() => leave(onSetActive)}>
                        <IconCheck class="h-4 w-4" aria-hidden="true" />
                        <span>Set active on timeline</span>
                    </button>
                {/if}
                <button type="button" class="foot-btn" onclick={() => leave(onRename)}>
                    <IconPencil class="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Rename</span>
                </button>
                <button type="button" class="foot-btn" onclick={() => leave(onDuplicate)}>
                    <IconContentCopy class="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Duplicate</span>
                </button>
                <button type="button" class="foot-btn" onclick={() => leave(onCreate)}>
                    <IconPlus class="h-4 w-4" aria-hidden="true" />
                    <span>New scenario</span>
                </button>
                <button type="button" class="foot-btn danger" onclick={() => leave(onDelete)}>
                    <IconDelete class="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete plan</span>
                </button>
            </div>
        </CommandOnly>
    </div>
</HeaderGlance>

<style>
    .glance-body {
        display: flex;
        flex-direction: column;
        gap: 14px;
    }
    .glance-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }
    .glance-head:empty {
        display: none;
    }
    .plan-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 14px;
        font-weight: 600;
        color: var(--stor-ink);
    }
    .active-pill {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: none;
        padding: 3px 9px;
        border-radius: 999px;
        background: var(--stor-positive-soft);
        color: var(--stor-positive);
        font-size: 11.5px;
        font-weight: 600;
    }
    .active-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: currentColor;
    }
    .metrics {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
    }
    .metric-cell {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 2px;
        padding: 10px 12px;
        border-radius: 12px;
        background: var(--stor-surface-muted);
    }
    .metric-label {
        font-size: 11.5px;
        font-weight: 500;
        color: var(--stor-muted-text);
    }
    .metric-value {
        font-size: 16px;
        line-height: 22px;
        font-weight: 650;
        letter-spacing: -0.015em;
        font-variant-numeric: tabular-nums;
        color: var(--stor-ink);
    }
    .metric-value.positive {
        color: var(--stor-positive);
    }
    .metric-value.negative {
        color: var(--stor-negative);
    }
    .metric-sub {
        font-size: 11px;
        line-height: 15px;
        color: var(--stor-faint-text);
    }
    .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding-top: 12px;
        box-shadow: inset 0 1px 0 var(--stor-border);
    }
    .foot-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 32px;
        padding: 0 11px;
        border-radius: 9px;
        background: var(--stor-surface-raised);
        box-shadow: var(--stor-elevation-2);
        font-size: 12.5px;
        font-weight: 600;
        color: var(--stor-ink);
        white-space: nowrap;
    }
    .foot-btn:hover {
        background: var(--stor-surface-hover);
    }
    .foot-btn:focus-visible {
        outline: 2px solid var(--stor-focus);
        outline-offset: 2px;
    }
    .foot-btn.accent {
        background: var(--stor-accent-soft);
        box-shadow: none;
        color: var(--stor-accent-strong);
    }
    .foot-btn.accent:hover {
        background: color-mix(in srgb, var(--stor-accent) 16%, var(--stor-accent-soft));
    }
    .foot-btn.danger {
        background: transparent;
        box-shadow: none;
        color: var(--stor-negative);
    }
    .foot-btn.danger:hover {
        background: var(--stor-negative-soft);
    }
    @media (max-width: 767px) {
        .metric-cell {
            padding: 12px 14px;
        }
        .metric-value {
            font-size: 17px;
        }
        .foot-btn {
            height: 40px;
            padding: 0 14px;
            font-size: 13.5px;
        }
    }
</style>

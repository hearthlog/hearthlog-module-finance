<script lang="ts">
    import { format, parseISO } from "date-fns";
    import { MediaQuery } from "svelte/reactivity";
    import { formatAmount, formatMoney } from "@hearthlog/sdk/format";
    import { goto } from "$app/navigation";
    import { page } from "$app/state";
    import { DropdownMenu } from "bits-ui";
    import type { AppEvent, BudgetItem, RemoveTransactionEvent } from "@hearthlog/sdk/data";
    import type { BudgetItemSelectionSummary, BudgetItemSort, BudgetPlanSummary } from "../../data/budgets.js";
    import type { CategoryActuals } from "../../data/finance-timeline.js";
    import { budgetItemCommands, budgetPlanCommands, executeLocalCommand, queryDatabase } from "@hearthlog/sdk/data";
    import { contextualHref, longPress, notify, phoneHeader, refreshPageData } from "@hearthlog/sdk/runtime";
    import {
        Button,
        CommandConfirmDialog,
        CommandOnly,
        DataPlaceholder,
        MobilePageAction,
        PageSheet,
        SegmentedControl,
        SelectionDock,
        Switch,
        type SegmentedOption,
    } from "@hearthlog/sdk/ui";
    import BudgetPlanDrawer from "./BudgetPlanDrawer.svelte";
    import BudgetItemDrawer, { type BudgetItemDraft } from "./BudgetItemDrawer.svelte";
    import RecurringRuleDrawer from "./RecurringRuleDrawer.svelte";
    import { categoryLabel } from "../../finance/categories.js";
    import { categoryIcon } from "../../finance/category-icons.js";
    import {
        buildRecurringEvents,
        formatRecurringRule,
        loadActiveBudgetPlanId,
        loadRecurringRules,
        occurrenceKey,
        saveActiveBudgetPlanId,
        saveRecurringRules,
        type RecurringRule,
        type RecurringRuleMap,
    } from "../../finance/recurring.js";
    import IconPlus from "~icons/mdi/plus";
    import IconDots from "~icons/mdi/dots-horizontal";
    import IconPencil from "~icons/mdi/pencil-outline";
    import IconDelete from "~icons/mdi/delete-outline";
    import IconRepeat from "~icons/mdi/repeat";

    type PlanDrawerMode = "create" | "rename" | "duplicate";

    let {
        plans,
        incomeItems,
        expenseItems,
        selectedPlanId,
        incomeSort,
        expenseSort,
        today = "",
        categoryActuals = {},
        loading = false,
        recurringRules = $bindable<RecurringRuleMap>({}),
        activeTimelinePlanId = $bindable<string | null>(null),
    }: {
        plans: BudgetPlanSummary[];
        incomeItems: BudgetItem[];
        expenseItems: BudgetItem[];
        selectedPlanId: string | null;
        incomeSort: BudgetItemSort | null;
        expenseSort: BudgetItemSort | null;
        today?: string;
        categoryActuals?: CategoryActuals;
        loading?: boolean;
        recurringRules?: RecurringRuleMap;
        activeTimelinePlanId?: string | null;
    } = $props();

    const phone = new MediaQuery("max-width: 767px");
    const selectedPlan = $derived(plans.find((plan: BudgetPlanSummary) => plan.id === selectedPlanId) ?? plans[0] ?? null);
    const moneyFormatter = { format: (value: number) => formatMoney(value) };
    const currentMonthShort = $derived(today ? format(parseISO(today), "MMM") : "This month");

    // --- Recurring rules & active timeline plan ---
    let ruleDrawerItem = $state<BudgetItem | null>(null);

    $effect(() => {
        void loadRecurringRules().then((loaded) => { recurringRules = loaded; });
        void loadActiveBudgetPlanId().then((id) => { activeTimelinePlanId = id; });
    });

    const effectiveActivePlanId = $derived(activeTimelinePlanId ?? plans[0]?.id ?? null);
    const allItems = $derived([...incomeItems, ...expenseItems]);

    const planSegmentedOptions = $derived<SegmentedOption<string>[]>(
        plans.map((plan) => ({
            value: plan.id,
            label: plan.name,
            count: plan.item_count,
            href: budgetHref(plan.id),
        })),
    );

    async function setAsActivePlan(planId: string): Promise<void> {
        activeTimelinePlanId = planId;
        await saveActiveBudgetPlanId(planId).catch(() => undefined);
        notify.success("Set as active timeline scenario");
    }

    async function syncItemToTimeline(item: BudgetItem, rule: RecurringRule): Promise<number> {
        if (!rule.enabled || !today) return 0;
        const endDate = `${Number(today.slice(0, 4)) + 1}-12-31`;
        const existingRows = await queryDatabase((repositories) =>
            repositories.timeline.getRows({ today, start: today, end: endDate, show: "planned" }),
        );
        const existingKeys = new Set(existingRows.map((row) => occurrenceKey(row.name, row.date)));
        const events = buildRecurringEvents(item, rule, today, existingKeys, 3);
        if (events.length === 0) return 0;
        await executeLocalCommand(events, { submissionId: crypto.randomUUID() });
        await refreshPageData("app:transactions");
        const createdIds = events.map((event) => event.payload.id);
        notify.success(`Scheduled ${events.length} upcoming "${item.name}" ${events.length === 1 ? "row" : "rows"} on Cash Flow`, {
            label: "Undo",
            run: async () => {
                await executeLocalCommand(
                    createdIds.map((id) => ({
                        id: crypto.randomUUID(),
                        type: "TRANSACTION_REMOVED" as const,
                        timestamp: Date.now(),
                        payload: { id },
                    } satisfies RemoveTransactionEvent)),
                    { submissionId: crypto.randomUUID() },
                );
                await refreshPageData("app:transactions");
            },
        });
        return events.length;
    }

    async function saveRule(item: BudgetItem, nextRule: RecurringRule): Promise<void> {
        const nextMap: RecurringRuleMap = { ...recurringRules, [item.id]: nextRule };
        recurringRules = nextMap;
        await saveRecurringRules(nextMap).catch(() => notify.error("Could not save recurring rule on this device"));
        if (nextRule.enabled) {
            const added = await syncItemToTimeline(item, nextRule);
            if (added === 0) notify.success(`Recurring rule saved for "${item.name}"`);
        } else {
            notify.success(`"${item.name}" set to plan only`);
        }
    }

    async function toggleAutoSchedule(item: BudgetItem): Promise<void> {
        const current = recurringRules[item.id];
        const nextRule: RecurringRule = current
            ? { ...current, enabled: !current.enabled }
            : { enabled: true, cadence: "monthly", dayOfMonth: today ? Number(today.slice(8, 10)) || 1 : 1 };
        await saveRule(item, nextRule);
    }

    // --- Plan & item drawers ---
    let planDrawerMode = $state<PlanDrawerMode | null>(null);
    let itemDrawerOpen = $state(false);
    let itemDrawerType = $state<"income" | "expense">("expense");
    let editingItem = $state<BudgetItem | null>(null);
    let pendingDeletePlan = $state(false);
    let pendingDeleteItem = $state<BudgetItem | null>(null);

    export function openAddItem(type: "income" | "expense" = "expense"): void {
        openItem(type);
    }

    export function openPlanDrawer(mode: PlanDrawerMode): void {
        planDrawerMode = mode;
    }

    export function requestDeletePlan(): void {
        pendingDeletePlan = true;
    }

    export function setActivePlan(planId: string): Promise<void> {
        return setAsActivePlan(planId);
    }

    // --- Selection ---
    let selectedIds = $state(new Set<string>());
    let selecting = $state(false);
    let pressEnding = false;
    let batchBusy = $state(false);
    let confirmDeleteSelectedOpen = $state(false);
    const emptySelectionSummary: BudgetItemSelectionSummary = { count: 0, incomeTotal: 0, expenseTotal: 0, netTotal: 0 };
    let selectionSummary = $state<BudgetItemSelectionSummary>({ ...emptySelectionSummary });
    let selectionSummaryLoading = $state(false);

    const itemById = $derived(new Map(allItems.map((item) => [item.id, item])));
    const selectedItems = $derived(
        [...selectedIds].flatMap((id) => {
            const row = itemById.get(id);
            return row ? [row] : [];
        }),
    );
    const selectionCount = $derived(selectedItems.length);
    const selectingNow = $derived(selecting || selectionCount > 0);
    const allVisibleSelected = $derived(allItems.length > 0 && allItems.every((item) => selectedIds.has(item.id)));
    const deleteSelectedTitle = $derived(selectionCount === 1 ? "Delete planned item?" : `Delete ${selectionCount} planned items?`);
    const deleteSelectedMessage = $derived.by(() => {
        const names = selectedItems.map((item) => item.name);
        if (names.length === 1) return `Removes ${names[0]} from ${selectedPlan?.name ?? "this plan"}.`;
        return `Removes ${names.slice(0, 8).join(", ")}${names.length > 8 ? ", …" : ""}.`;
    });
    const deleteConfirm = $derived(
        confirmDeleteSelectedOpen
            ? {
                  title: deleteSelectedTitle,
                  detail: deleteSelectedMessage,
                  action: selectionCount === 1 ? "Delete item" : `Delete ${selectionCount}`,
                  onConfirm: () => void deleteSelected(),
              }
            : null,
    );
    const activePlanId = $derived(selectedPlan?.id ?? "");

    $effect(() => {
        void activePlanId;
        selectedIds = new Set();
        selecting = false;
        confirmDeleteSelectedOpen = false;
    });

    $effect(() => {
        const ids = selectedItems.map((item) => item.id);
        if (ids.length === 0) {
            selectionSummary = { ...emptySelectionSummary };
            selectionSummaryLoading = false;
            return;
        }
        let cancelled = false;
        selectionSummaryLoading = true;
        queryDatabase((repositories) => repositories.budgets.getSelectionSummary(ids))
            .then((result) => { if (!cancelled) selectionSummary = result; })
            .catch(() => { if (!cancelled) selectionSummary = { ...emptySelectionSummary }; })
            .finally(() => { if (!cancelled) selectionSummaryLoading = false; });
        return () => { cancelled = true; };
    });

    $effect(() => {
        if (!phone.current || !selectingNow) return;
        const count = selectionCount;
        phoneHeader.selection = {
            label: count === 0 ? "Select" : `${count} selected`,
            onSelectAll: allVisibleSelected ? undefined : selectAllVisible,
            onCancel: clearSelection,
        };
        return () => { phoneHeader.selection = null; };
    });

    function setSelected(items: BudgetItem[], selected: boolean): void {
        const next = new Set(selectedIds);
        for (const item of items) {
            if (selected) next.add(item.id);
            else next.delete(item.id);
        }
        selectedIds = next;
    }

    function clearSelection(): void {
        selectedIds = new Set();
        selecting = false;
        confirmDeleteSelectedOpen = false;
    }

    function selectAllVisible(): void {
        setSelected(allItems, true);
    }

    function requestDeleteSelected(): void {
        if (selectionCount > 0) confirmDeleteSelectedOpen = true;
    }

    function startSelecting(element: HTMLElement): void {
        pressEnding = true;
        setTimeout(() => { pressEnding = false; }, 800);
        selecting = true;
        const id = element.dataset.rowId;
        const item = id ? itemById.get(id) : undefined;
        if (item) setSelected([item], true);
    }

    function selectingClick(event: MouseEvent): void {
        if (pressEnding) { pressEnding = false; return; }
        if (!phone.current || !selectingNow) return;
        const target = event.target as HTMLElement;
        const element = target.closest<HTMLElement>("[data-row-id]");
        if (!element || target.closest("[data-row-check]")) return;
        event.preventDefault();
        event.stopPropagation();
        const id = element.dataset.rowId;
        const item = id ? itemById.get(id) : undefined;
        if (item) setSelected([item], !selectedIds.has(item.id));
    }

    function handleKeydown(event: KeyboardEvent): void {
        if (event.key !== "Escape" || !selectingNow) return;
        if (itemDrawerOpen || planDrawerMode !== null || pendingDeletePlan || pendingDeleteItem !== null || ruleDrawerItem !== null) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("[role='dialog'], [role='menu']")) return;
        if (confirmDeleteSelectedOpen) {
            confirmDeleteSelectedOpen = false;
            return;
        }
        clearSelection();
    }

    async function deleteSelected(): Promise<void> {
        confirmDeleteSelectedOpen = false;
        const targets = selectedItems;
        if (batchBusy || targets.length === 0) return;
        batchBusy = true;
        try {
            const count = targets.length;
            await executeLocalCommand(
                targets.map((item) => ({
                    id: crypto.randomUUID(),
                    type: "BUDGET_ITEM_REMOVED" as const,
                    timestamp: Date.now(),
                    payload: { id: item.id },
                })),
                { submissionId: crypto.randomUUID() },
            );
            await refreshPageData("app:budgets");
            notify.success(`${count} planned item${count === 1 ? "" : "s"} deleted`);
            clearSelection();
        } catch (error) {
            console.error("[Finance] Failed to delete budget items:", error);
            notify.error("Could not delete the selected items");
        } finally {
            batchBusy = false;
        }
    }

    const planDrawerCopy = $derived.by(() => {
        if (planDrawerMode === "rename") return { title: "Rename plan", description: "Update the name of this plan.", action: "Save name", name: selectedPlan?.name ?? "" };
        if (planDrawerMode === "duplicate") return { title: "Duplicate plan", description: "Copy every planned item into an independent scenario.", action: "Duplicate plan", name: selectedPlan ? `${selectedPlan.name} copy` : "" };
        return { title: "New budget plan", description: "Create an independent planning scenario.", action: "Create plan", name: plans.length === 0 ? "Baseline" : "" };
    });

    function budgetHref(planId: string | null, sorts: { incomeSort?: BudgetItemSort | null; expenseSort?: BudgetItemSort | null } = {}): string {
        const params = new URLSearchParams({ tab: "budget" });
        if (planId) params.set("plan", planId);
        const nextIncomeSort = sorts.incomeSort !== undefined ? sorts.incomeSort : incomeSort;
        const nextExpenseSort = sorts.expenseSort !== undefined ? sorts.expenseSort : expenseSort;
        if (nextIncomeSort) params.set("incomeSort", nextIncomeSort);
        if (nextExpenseSort) params.set("expenseSort", nextExpenseSort);
        return contextualHref(`${page.url.pathname}?${params.toString()}`);
    }

    function openItem(type: "income" | "expense", item: BudgetItem | null = null): void {
        itemDrawerType = type;
        editingItem = item;
        itemDrawerOpen = true;
    }

    function nextPlanName(name: string): string {
        const match = name.match(/^(.*?)(\d{4})$/);
        return match ? `${match[1]}${Number(match[2]) + 1}` : `${name} copy`;
    }

    async function savePlan(name: string, copy = false): Promise<void> {
        if (planDrawerMode === "rename" && selectedPlan) {
            await budgetPlanCommands.update({ id: selectedPlan.id, name });
            await refreshPageData("app:budgets");
            notify.success("Plan renamed");
            planDrawerMode = null;
            return;
        }
        const mode = copy ? "duplicate" : planDrawerMode;
        const planId = crypto.randomUUID();
        const events: AppEvent[] = [{
            id: crypto.randomUUID(), type: "BUDGET_PLAN_ADDED", timestamp: Date.now(),
            payload: { id: planId, name },
        }];
        if (mode === "duplicate" && selectedPlan) {
            for (const item of [...incomeItems, ...expenseItems]) {
                events.push({
                    id: crypto.randomUUID(), type: "BUDGET_ITEM_ADDED", timestamp: Date.now(),
                    payload: { id: crypto.randomUUID(), planId, name: item.name, amount: item.amount, itemType: item.item_type, category: item.category },
                });
            }
        }
        await executeLocalCommand(events, { submissionId: crypto.randomUUID() });
        planDrawerMode = null;
        notify.success(mode === "duplicate" ? "Plan duplicated" : "Plan created");
        await goto(budgetHref(planId));
    }

    async function saveItem(draft: BudgetItemDraft, addAnother: boolean): Promise<void> {
        if (!selectedPlan) return;
        if (draft.id) {
            await budgetItemCommands.update({ id: draft.id, name: draft.name, amount: draft.amount, itemType: draft.itemType, category: draft.category });
            notify.success("Planned item updated");
        } else {
            await budgetItemCommands.create({ id: crypto.randomUUID(), planId: selectedPlan.id, name: draft.name, amount: draft.amount, itemType: draft.itemType, category: draft.category });
            notify.success(draft.itemType === "income" ? "Planned income added" : "Planned expense added");
        }
        await refreshPageData("app:budgets");
        if (!addAnother) itemDrawerOpen = false;
    }

    async function deleteItem(): Promise<void> {
        const item = pendingDeleteItem;
        if (!item) return;
        pendingDeleteItem = null;
        await budgetItemCommands.remove({ id: item.id });
        await refreshPageData("app:budgets");
        notify.success("Planned item deleted");
    }

    async function deletePlan(): Promise<void> {
        if (!selectedPlan) return;
        const events: AppEvent[] = [
            ...[...incomeItems, ...expenseItems].map((item) => ({ id: crypto.randomUUID(), type: "BUDGET_ITEM_REMOVED" as const, timestamp: Date.now(), payload: { id: item.id } })),
            { id: crypto.randomUUID(), type: "BUDGET_PLAN_REMOVED", timestamp: Date.now(), payload: { id: selectedPlan.id } },
        ];
        pendingDeletePlan = false;
        await executeLocalCommand(events, { submissionId: crypto.randomUUID() });
        notify.success("Plan deleted");
        await goto(budgetHref(null));
    }

    function actualFor(item: BudgetItem): number {
        const bucket = categoryActuals[item.category || "other"];
        if (!bucket) return 0;
        return item.item_type === "income" ? bucket.income : bucket.expense;
    }

    function categoryText(value: string | null | undefined): string {
        return value === "savings" ? "Savings" : categoryLabel(value);
    }

    const menuItemClass = "flex min-h-10 w-full cursor-default items-center gap-2 px-3 py-1.5 text-sm text-[var(--stor-ink)] outline-none data-[highlighted]:bg-[var(--stor-surface-muted)]";
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet budgetSection(type: "income" | "expense", label: string, total: number, items: BudgetItem[])}
    <section class="budget-section" data-testid={`budget-group-${type}`} aria-label={label}>
        <header class="section-head">
            <h3 class="stor-title-2 section-title">{label}</h3>
            <div class="section-right">
                <span class="section-total">
                    <b class:income={type === "income"}>
                        {type === "income"
                            ? formatMoney(total, { signed: total > 0 })
                            : total > 0
                                ? formatMoney(-total)
                                : formatMoney(0)}
                    </b>{" / mo"}
                </span>
                <CommandOnly>
                    <button type="button" class="section-add" onclick={() => openItem(type)}>
                        <IconPlus class="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Add {type}</span>
                    </button>
                </CommandOnly>
            </div>
        </header>

        {#if items.length === 0}
            <CommandOnly>
                <button type="button" class="empty-row" onclick={() => openItem(type)}>
                    Add your first planned {type}.
                </button>
            </CommandOnly>
        {:else}
            {#each items as item, index (item.id)}
                {@const Icon = categoryIcon(item.category)}
                {@const rule = recurringRules[item.id] ?? null}
                {@const actual = actualFor(item)}
                {@const plannedAmt = Math.max(1, Number(item.amount))}
                {@const pct = Math.min(100, Math.round((actual / plannedAmt) * 100))}
                {@const over = type === "expense" && actual > plannedAmt}
                {@const settled = actual >= plannedAmt && !over}
                {@const isSelected = selectedIds.has(item.id)}
                <div
                    class="budget-row"
                    class:divider={index > 0}
                    class:selected={isSelected}
                    data-row-id={item.id}
                    role="group"
                    aria-label={item.name}
                >
                    <div class="cell-check" data-row-check>
                        <label class="check-hit">
                            <input
                                type="checkbox"
                                class="h-4 w-4 rounded border-[var(--stor-field-border)] accent-[var(--stor-action)]"
                                checked={isSelected}
                                aria-label={`Select ${item.name}`}
                                onchange={(event) => setSelected([item], event.currentTarget.checked)}
                            />
                        </label>
                    </div>

                    <span class="tile" data-category={item.category || "other"} aria-hidden="true">
                        <Icon class="h-[18px] w-[18px]" />
                    </span>

                    <button type="button" class="cell-main" onclick={() => openItem(type, item)}>
                        <span class="name">{item.name}</span>
                        <span class="subtitle">
                            <span class="cat-name">{categoryText(item.category)}</span>
                            {#if rule?.enabled}
                                <span class="inline-rule">
                                    <span aria-hidden="true">·</span>
                                    <IconRepeat class="h-3 w-3 shrink-0" aria-hidden="true" />
                                    <span>{formatRecurringRule(rule)}</span>
                                </span>
                            {/if}
                        </span>
                    </button>

                    <div class="cell-rule">
                        <CommandOnly>
                            <button
                                type="button"
                                class="rule-pill"
                                class:off={!rule?.enabled}
                                onclick={() => (ruleDrawerItem = item)}
                            >
                                <IconRepeat class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>{formatRecurringRule(rule)}</span>
                            </button>
                        </CommandOnly>
                    </div>

                    <div class="cell-actual">
                        <div class="actual-head">
                            <span>{currentMonthShort}</span>
                            <strong class="tabular-nums" class:over>
                                {formatAmount(actual)} / {formatAmount(Number(item.amount))}
                            </strong>
                        </div>
                        <div class="actual-track" aria-hidden="true">
                            <div
                                class="actual-fill"
                                class:over
                                class:settled
                                style:width={`${pct}%`}
                            ></div>
                        </div>
                    </div>

                    <div class="cell-amount">
                        <span class="amount" class:income={type === "income"}>
                            {type === "income"
                                ? formatMoney(Number(item.amount), { signed: true })
                                : formatMoney(-Math.abs(Number(item.amount)))}
                        </span>
                    </div>

                    <div class="cell-toggle">
                        <CommandOnly>
                            <Switch
                                label=""
                                checked={!!rule?.enabled}
                                ariaLabel={`Auto-schedule ${item.name} on Cash Flow`}
                                class="min-h-9 w-auto justify-center px-0.5"
                                onCheckedChange={() => void toggleAutoSchedule(item)}
                            />
                        </CommandOnly>
                    </div>

                    <div class="cell-menu">
                        <CommandOnly>
                            <DropdownMenu.Root>
                                <DropdownMenu.Trigger
                                    class="flex h-9 w-9 items-center justify-center rounded-lg text-[var(--stor-muted-text)] hover:bg-[var(--stor-surface-muted)] hover:text-[var(--stor-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stor-focus)]"
                                    aria-label={`Actions for ${item.name}`}
                                >
                                    <IconDots class="h-[18px] w-[18px]" />
                                </DropdownMenu.Trigger>
                                <DropdownMenu.Portal>
                                    <DropdownMenu.Content side="bottom" align="end" sideOffset={4} loop class="stor-menu z-[var(--stor-layer-menu)] min-w-44 overflow-hidden py-1">
                                        <DropdownMenu.Item class={menuItemClass} onSelect={() => (ruleDrawerItem = item)}>
                                            <IconRepeat class="h-4 w-4" /> Recurring schedule
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Item class={menuItemClass} onSelect={() => openItem(type, item)}>
                                            <IconPencil class="h-4 w-4" /> Edit item
                                        </DropdownMenu.Item>
                                        <DropdownMenu.Item
                                            class={`${menuItemClass} text-[var(--stor-negative)] data-[highlighted]:bg-[var(--stor-negative-soft)] data-[highlighted]:text-[var(--stor-negative)]`}
                                            onSelect={() => (pendingDeleteItem = item)}
                                        >
                                            <IconDelete class="h-4 w-4" /> Delete
                                        </DropdownMenu.Item>
                                    </DropdownMenu.Content>
                                </DropdownMenu.Portal>
                            </DropdownMenu.Root>
                        </CommandOnly>
                    </div>
                </div>
            {/each}
        {/if}
    </section>
{/snippet}

{#if loading}
    <PageSheet fullHeight underAction label="Budget plan">
        <div class="p-4 sm:p-5">
            <DataPlaceholder rows={8} label="Loading budget plan" />
        </div>
    </PageSheet>
{:else if plans.length === 0}
    <PageSheet fullHeight underAction label="Budget plan">
        <div class="flex min-h-80 flex-1 flex-col items-center justify-center px-6 py-12 text-center">
            <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--stor-accent-soft)] text-2xl font-semibold text-[var(--stor-accent-strong)]">+</div>
            <h2 class="stor-title-2 mt-4 text-[var(--stor-ink)]">Plan your budget &amp; recurring bills</h2>
            <p class="mt-2 max-w-md text-sm leading-6 text-[var(--stor-muted-text)]">Create a baseline scenario for expected income and expenses. Toggle recurring rules to auto-populate upcoming rows onto your Cash Flow timeline.</p>
            <CommandOnly>
                <Button class="mt-5" onclick={() => (planDrawerMode = "create")}>
                    <IconPlus class="h-4 w-4" /> Create first plan
                </Button>
            </CommandOnly>
        </div>
    </PageSheet>

    <MobilePageAction hideWhenModalOpen isModalOpen={planDrawerMode !== null}>
        <Button class="text-[15px]" onclick={() => (planDrawerMode = "create")} data-testid="create-budget-plan-mobile">
            <IconPlus class="h-5 w-5" /> <span class="stor-action-label">Create plan</span>
        </Button>
    </MobilePageAction>
{:else if selectedPlan}
    <PageSheet
        fullHeight
        underAction
        label="Budget plan"
        data-selecting={selectingNow ? "true" : "false"}
    >
        <!-- Compact scenario switcher strip at top of the single calm sheet -->
        <div class="tools">
            <div class="mobile-scroll min-w-0 max-w-full overflow-x-auto">
                <SegmentedControl
                    label="Budget scenarios"
                    size="sm"
                    value={selectedPlan.id}
                    options={planSegmentedOptions}
                />
            </div>
            <div class="tools-end">
                {#if selectedPlan.id === effectiveActivePlanId}
                    <span class="active-indicator">
                        <span class="active-dot" aria-hidden="true"></span>
                        <span class="hidden sm:inline">Active on timeline</span>
                        <span class="sm:hidden">Active</span>
                    </span>
                {:else}
                    <CommandOnly>
                        <button type="button" class="tools-link" onclick={() => void setAsActivePlan(selectedPlan.id)}>
                            Set active
                        </button>
                    </CommandOnly>
                {/if}
            </div>
        </div>

        <!-- Internal scrolling ledger matching Cash Flow's rhythm -->
        <div
            class="budget-ledger min-h-0 flex-1 overflow-y-auto"
            data-timeline-scroll
            use:longPress={{ selector: "[data-row-id]", onLongPress: startSelecting }}
            onclickcapture={selectingClick}
        >
            {@render budgetSection("income", "Income", selectedPlan.income_total, incomeItems)}
            {@render budgetSection("expense", "Expenses", selectedPlan.expense_total, expenseItems)}

            {#if selectionCount > 0}
                <SelectionDock
                    count={selectionCount}
                    label={`${selectionCount} ${selectionCount === 1 ? "item" : "items"} selected`}
                    allSelected={allVisibleSelected}
                    confirm={deleteConfirm}
                    onCancelConfirm={() => (confirmDeleteSelectedOpen = false)}
                    onClear={clearSelection}
                >
                    {#snippet scope()}
                        {allVisibleSelected
                            ? "Every planned item in this scenario"
                            : `of ${allItems.length} planned ${allItems.length === 1 ? "item" : "items"}`}
                    {/snippet}
                    {#snippet controls()}
                        {#if !allVisibleSelected}
                            <button type="button" class="stor-dock-action" onclick={selectAllVisible}>
                                Select all {allItems.length}
                            </button>
                        {/if}
                    {/snippet}
                    {#snippet summary()}
                        {#if selectionSummaryLoading}
                            <span class="text-xs text-[var(--stor-muted-text)]">Calculating totals…</span>
                        {:else}
                            <div class="stor-dock-figure">
                                <span>Income</span>
                                <strong class="!text-[var(--stor-positive)]">
                                    {formatMoney(selectionSummary.incomeTotal, { signed: selectionSummary.incomeTotal > 0 })}
                                </strong>
                            </div>
                            <div class="stor-dock-figure">
                                <span>Expenses</span>
                                <strong>
                                    {selectionSummary.expenseTotal > 0 ? formatMoney(-selectionSummary.expenseTotal) : formatMoney(0)}
                                </strong>
                            </div>
                            <div class="stor-dock-figure">
                                <span>Net</span>
                                <strong class={selectionSummary.netTotal > 0 ? "!text-[var(--stor-positive)]" : selectionSummary.netTotal < 0 ? "!text-[var(--stor-negative)]" : ""}>
                                    {formatMoney(selectionSummary.netTotal, { signed: selectionSummary.netTotal !== 0 })}
                                </strong>
                            </div>
                        {/if}
                    {/snippet}
                    {#snippet actions()}
                        <CommandOnly>
                            <button
                                type="button"
                                class="stor-dock-action stor-dock-action-danger"
                                disabled={batchBusy}
                                onclick={requestDeleteSelected}
                            >
                                <IconDelete class="h-4 w-4" /> Delete
                            </button>
                        </CommandOnly>
                    {/snippet}
                </SelectionDock>
            {/if}
        </div>
    </PageSheet>

    <MobilePageAction
        hideWhenModalOpen
        hidden={selectionCount > 0 || selecting}
        isModalOpen={itemDrawerOpen || planDrawerMode !== null || pendingDeletePlan || pendingDeleteItem !== null || confirmDeleteSelectedOpen || ruleDrawerItem !== null}
    >
        <Button class="text-[15px]" onclick={() => openItem("expense")} data-testid="open-budget-item-mobile">
            <IconPlus class="h-5 w-5" /> <span class="stor-action-label">Add item</span>
        </Button>
    </MobilePageAction>
{/if}

<CommandOnly onUnavailable={() => { planDrawerMode = null; itemDrawerOpen = false; ruleDrawerItem = null; confirmDeleteSelectedOpen = false; }}>
    <BudgetPlanDrawer
        show={planDrawerMode !== null}
        title={planDrawerCopy.title}
        description={planDrawerCopy.description}
        actionLabel={planDrawerCopy.action}
        initialName={planDrawerMode === "create" && phone.current && selectedPlan ? nextPlanName(selectedPlan.name) : planDrawerCopy.name}
        onClose={() => (planDrawerMode = null)}
        onSave={savePlan}
        startFrom={planDrawerMode === "create" && phone.current && selectedPlan
            ? {
                  label: selectedPlan.name,
                  detail: `Copies ${selectedPlan.item_count} ${selectedPlan.item_count === 1 ? "item" : "items"} · ${moneyFormatter.format(selectedPlan.income_total)} in, ${moneyFormatter.format(selectedPlan.expense_total)} out`,
              }
            : undefined}
    />
    {#if selectedPlan}
        <BudgetItemDrawer
            show={itemDrawerOpen}
            planName={selectedPlan.name}
            initialItem={editingItem}
            initialType={itemDrawerType}
            onClose={() => (itemDrawerOpen = false)}
            onSave={saveItem}
        />
    {/if}
    <RecurringRuleDrawer
        show={ruleDrawerItem !== null}
        item={ruleDrawerItem}
        rule={ruleDrawerItem ? (recurringRules[ruleDrawerItem.id] ?? null) : null}
        {today}
        onClose={() => (ruleDrawerItem = null)}
        onSave={saveRule}
    />
</CommandOnly>

<CommandConfirmDialog
    show={pendingDeletePlan}
    title={`Delete ${selectedPlan?.name ?? "this plan"}?`}
    message={`This removes the plan and its ${selectedPlan?.item_count ?? 0} planned items.`}
    confirmLabel="Delete plan"
    onConfirm={deletePlan}
    onCancel={() => (pendingDeletePlan = false)}
/>
<CommandConfirmDialog
    show={pendingDeleteItem !== null}
    title="Delete planned item?"
    message={`This removes ${pendingDeleteItem?.name ?? "the item"} from the plan.`}
    confirmLabel="Delete item"
    onConfirm={deleteItem}
    onCancel={() => (pendingDeleteItem = null)}
/>

<style>
    .tools {
        display: flex;
        flex: none;
        align-items: center;
        gap: 10px;
        min-height: 3rem;
        padding: 8px 12px;
        box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--stor-border) 75%, transparent);
    }
    .tools-end {
        display: flex;
        flex: none;
        align-items: center;
        gap: 8px;
        margin-left: auto;
    }
    .active-indicator {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 999px;
        background: var(--stor-positive-soft);
        color: var(--stor-positive);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
    }
    .active-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: currentColor;
    }
    .tools-link {
        display: inline-flex;
        height: 32px;
        align-items: center;
        padding: 0 10px;
        border-radius: 9px;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--stor-accent-strong);
        white-space: nowrap;
    }
    .tools-link:hover {
        background: var(--stor-accent-soft);
    }

    .budget-ledger {
        container: budget-ledger / inline-size;
        overscroll-behavior: contain;
    }

    .budget-section {
        padding: 0 0.5rem 0.75rem;
    }
    .section-head {
        position: sticky;
        top: 0;
        z-index: 2;
        display: flex;
        align-items: baseline;
        gap: 0.875rem;
        padding: 0.75rem 0.25rem 0.5rem;
        background: var(--stor-surface);
    }
    .section-title {
        margin: 0;
        color: var(--stor-ink);
        white-space: nowrap;
    }
    .section-right {
        display: flex;
        min-width: 0;
        align-items: baseline;
        gap: 0.75rem;
        margin-left: auto;
    }
    .section-total {
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: var(--stor-text-small);
        line-height: var(--stor-text-small-line);
        color: var(--stor-muted-text);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
    .section-total b {
        font-weight: 600;
        color: var(--stor-ink);
    }
    .section-total b.income {
        color: var(--stor-positive);
    }
    .section-add {
        display: inline-flex;
        flex: none;
        min-height: 2rem;
        align-items: center;
        gap: 0.25rem;
        padding: 0 0.5rem;
        border-radius: 8px;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--stor-accent-strong);
        white-space: nowrap;
    }
    .section-add:hover {
        background: var(--stor-accent-soft);
    }

    .empty-row {
        display: block;
        width: 100%;
        padding: 1.75rem 1rem;
        border-radius: 12px;
        font-size: 13.5px;
        color: var(--stor-muted-text);
        text-align: center;
    }
    .empty-row:hover {
        background: var(--stor-surface-hover);
        color: var(--stor-ink);
    }

    .budget-row {
        display: grid;
        grid-template-columns: 2rem 2.125rem minmax(0, 1.25fr) 9.5rem 9.75rem 7.5rem 2.75rem 2.25rem;
        grid-template-areas: "check tile main rule actual amount toggle menu";
        align-items: center;
        column-gap: 0.625rem;
        position: relative;
        min-height: 3.25rem;
        padding-inline: 0.25rem;
        transition: background-color 120ms ease;
    }
    .budget-row.divider {
        box-shadow: inset 0 1px color-mix(in srgb, var(--stor-border) 70%, transparent);
    }
    .budget-row:hover {
        background: var(--stor-surface-hover);
    }
    .budget-row.selected {
        background: var(--stor-selected);
    }

    .cell-check {
        grid-area: check;
        align-self: stretch;
        opacity: 0;
        transition: opacity 120ms ease;
    }
    .cell-check:focus-within,
    .selected .cell-check,
    :global([data-selecting="true"]) .cell-check {
        opacity: 1;
    }
    @media (hover: hover) {
        .budget-row .cell-check { display: block; }
        .budget-row:hover .cell-check { opacity: 1; }
    }
    .check-hit {
        display: flex;
        height: 100%;
        min-height: 2.75rem;
        align-items: center;
        justify-content: center;
        cursor: pointer;
    }

    .tile {
        grid-area: tile;
        display: grid;
        place-items: center;
        width: 100%;
        aspect-ratio: 1;
        border-radius: 34%;
        color: #fff;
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
    .tile[data-category="savings"] { background: #2a7b6f; }
    .tile[data-category="transfer"] { background: #486288; }

    .cell-main {
        grid-area: main;
        display: flex;
        min-width: 0;
        flex-direction: column;
        justify-content: center;
        align-self: stretch;
        padding: 0.4375rem 0;
        border: 0;
        background: transparent;
        text-align: left;
        border-radius: 8px;
    }
    button.cell-main:focus-visible {
        outline: 2px solid var(--stor-focus);
        outline-offset: -2px;
    }
    button.cell-main:hover .name {
        text-decoration: underline;
        text-decoration-color: var(--stor-border-strong);
        text-underline-offset: 3px;
    }
    .cell-main::after {
        content: "";
        position: absolute;
        inset: 0;
    }
    .cell-check,
    .cell-rule,
    .cell-toggle,
    .cell-menu {
        z-index: 1;
    }

    .name {
        overflow: hidden;
        min-width: 0;
        font-size: 14px;
        line-height: 20px;
        font-weight: 600;
        color: var(--stor-ink);
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .subtitle {
        display: flex;
        min-width: 0;
        align-items: center;
        gap: 0.3rem;
        font-size: 12px;
        line-height: 16px;
        color: var(--stor-muted-text);
        white-space: nowrap;
    }
    .cat-name {
        overflow: hidden;
        min-width: 0;
        text-overflow: ellipsis;
    }
    .inline-rule {
        display: none;
        flex: none;
        align-items: center;
        gap: 0.2rem;
        color: var(--stor-accent-text);
        font-weight: 500;
    }

    .cell-rule {
        grid-area: rule;
        display: flex;
        align-items: center;
        min-width: 0;
    }
    .rule-pill {
        display: inline-flex;
        max-width: 100%;
        align-items: center;
        gap: 5px;
        height: 28px;
        padding: 0 9px;
        border-radius: 8px;
        background: var(--stor-surface-muted);
        font-size: 12px;
        font-weight: 550;
        color: var(--stor-ink);
        white-space: nowrap;
    }
    .rule-pill > span {
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .rule-pill:hover {
        background: var(--stor-surface-well);
    }
    .rule-pill.off {
        background: transparent;
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--stor-border) 85%, transparent);
        color: var(--stor-faint-text);
        font-weight: 500;
    }
    .rule-pill.off:hover {
        background: var(--stor-surface-muted);
        color: var(--stor-ink);
    }

    .cell-actual {
        grid-area: actual;
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 5px;
    }
    .actual-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 6px;
        font-size: 11px;
        line-height: 14px;
        color: var(--stor-muted-text);
        white-space: nowrap;
    }
    .actual-head strong {
        font-weight: 600;
        color: var(--stor-ink);
    }
    .actual-head strong.over {
        color: var(--stor-negative);
    }
    .actual-track {
        height: 4px;
        overflow: hidden;
        border-radius: 999px;
        background: var(--stor-surface-well);
    }
    .actual-fill {
        height: 100%;
        border-radius: 999px;
        background: var(--stor-action);
        transition: width var(--stor-dur-2) ease;
    }
    .actual-fill.settled {
        background: var(--stor-positive);
    }
    .actual-fill.over {
        background: var(--stor-negative);
    }

    .cell-amount {
        grid-area: amount;
        display: flex;
        justify-content: flex-end;
        font-variant-numeric: tabular-nums;
    }
    .amount {
        font-size: 14px;
        line-height: 20px;
        font-weight: 600;
        white-space: nowrap;
        color: var(--stor-ink);
    }
    .amount.income {
        color: var(--stor-positive);
    }

    .cell-toggle {
        grid-area: toggle;
        display: flex;
        align-items: center;
        justify-content: flex-end;
    }
    .cell-menu {
        grid-area: menu;
        display: flex;
        justify-content: flex-end;
    }

    @container budget-ledger (max-width: 959px) {
        .budget-row {
            grid-template-columns: 2rem 2.125rem minmax(0, 1fr) 9rem 7rem 2.75rem 2.25rem;
            grid-template-areas: "check tile main rule amount toggle menu";
        }
        .cell-actual {
            display: none;
        }
    }
    @container budget-ledger (max-width: 679px) {
        .budget-row {
            grid-template-columns: 2rem 2rem minmax(0, 1fr) auto 2.75rem 2.25rem;
            grid-template-areas: "check tile main amount toggle menu";
            column-gap: 0.5rem;
        }
        .cell-rule {
            display: none;
        }
        .inline-rule {
            display: inline-flex;
        }
    }

    @media (max-width: 767px) {
        .tools {
            padding: 6px 10px;
        }
        .budget-section {
            padding: 0 0 0.5rem;
        }
        .section-head {
            padding: 0.875rem 0.625rem 0.5rem;
        }
        .section-title {
            font-size: var(--stor-text-title-3);
            line-height: var(--stor-text-title-3-line);
        }
        .section-right {
            gap: 0.5rem;
        }
        .budget-row {
            grid-template-columns: 1.875rem minmax(0, 1fr) auto 2.75rem 2.25rem;
            grid-template-areas: "tile main amount toggle menu";
            padding-inline: 0.625rem 0.375rem;
            column-gap: 0.5rem;
        }
        .cell-rule,
        .cell-actual {
            display: none;
        }
        .inline-rule {
            display: inline-flex;
        }
        /* Long press starts selection: swap the tile for the checkbox, matching Cash Flow. */
        .cell-check {
            grid-area: tile;
            pointer-events: none;
        }
        .cell-check:focus-within,
        .selected .cell-check,
        :global([data-selecting="true"]) .cell-check {
            pointer-events: auto;
        }
        .cell-check:focus-within ~ .tile,
        .selected .tile,
        :global([data-selecting="true"]) .tile {
            visibility: hidden;
        }
        @media (hover: hover) {
            .budget-row:hover .cell-check { pointer-events: auto; }
            .budget-row:hover .tile { visibility: hidden; }
        }
        .amount {
            font-size: 13px;
        }
    }
</style>

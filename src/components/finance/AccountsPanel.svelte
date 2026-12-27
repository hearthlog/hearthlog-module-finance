<script lang="ts">
    import { format, parseISO } from "date-fns";
    import type { Asset, BankConnection, BankMail } from "../../data/assets.js";
    import type { RunwayPoint, TimelineOutlook } from "../../data/finance-timeline.js";
    import { parseFloor } from "../../finance/floor.js";
    import { Popover } from "bits-ui";
    import { orderAccounts, overviewOf, summarizeAccount, withUnreadMail, type AccountSummary } from "../../finance/accounts.js";
    import { removeAsset, saveHandKeptAsset } from "../../finance/account-commands.js";
    import { appClock, notify } from "@hearthlog/sdk/runtime";
    import { formatAmount } from "@hearthlog/sdk/format";
    import { CommandOnly, DataValue } from "@hearthlog/sdk/ui";
    import BankMark from "./BankMark.svelte";
    import AccountDrawer from "./AccountDrawer.svelte";
    import AssetDrawer from "./AssetDrawer.svelte";
    import LinkBankDrawer from "./LinkBankDrawer.svelte";
    import RunwaySparkline from "./RunwaySparkline.svelte";
    import IconChevronDown from "~icons/mdi/chevron-down";
    import IconPlus from "~icons/mdi/plus";

    let {
        assets,
        assetsSum,
        connections = [],
        mails = [],
        today,
        outlook,
        runway = [],
        floor,
        onFloorChange,
        onJump,
        onUpdateAssets,
        sheet = false,
    }: {
        assets: Asset[];
        assetsSum: number;
        connections?: BankConnection[];
        mails?: BankMail[];
        today: string;
        outlook: TimelineOutlook;
        runway?: RunwayPoint[];
        floor: number;
        onFloorChange: (value: number) => void;
        /** Scrolls the list to a day named in the panel. Not in the phone sheet, which stays over the list. */
        onJump?: (date: string) => void;
        /** Opens every hand-kept balance in one sheet. */
        onUpdateAssets?: () => void;
        /** The panel's content on its own, for the sheet the phone's top bar opens. */
        sheet?: boolean;
    } = $props();

    let open = $state(false);
    const now = $derived.by(() => { void assets; void connections; return appClock.now(); });
    const accountAssets = $derived(withUnreadMail(assets, mails));
    const accounts = $derived.by<AccountSummary[]>(() => orderAccounts(accountAssets.map((asset) =>
        summarizeAccount(asset, connections.find((connection) => connection.id === asset.connection_id) ?? null, now))));
    const overview = $derived(overviewOf(accounts, accountAssets, now));
    const handKept = $derived(accounts.filter((account) => !account.linked).length);

    let linking = $state(false);
    let openAccountId = $state<string | null>(null);
    let editingAssetId = $state<string | null>(null);
    let addingAsset = $state(false);

    const openAccount = $derived(accounts.find((account) => account.id === openAccountId) ?? null);
    const openAsset = $derived(accountAssets.find((asset) => asset.id === openAccountId) ?? null);
    const editingAsset = $derived(assets.find((asset) => asset.id === editingAssetId) ?? null);

    function openAccountItem(account: AccountSummary): void {
        open = false;
        if (account.linked) openAccountId = account.id;
        else editingAssetId = account.id;
    }

    async function saveAsset(draft: { name: string; amount: number }): Promise<void> {
        await saveHandKeptAsset(editingAsset, draft);
        notify.success(editingAsset ? "Asset updated" : "Asset added");
        editingAssetId = null;
        addingAsset = false;
    }

    async function deleteAsset(): Promise<void> {
        if (!editingAsset) return;
        await removeAsset(editingAsset);
        notify.success("Asset deleted");
        editingAssetId = null;
    }

    /** The panel is closed most of the time, so the header figure itself warns about a balance ahead under the floor. */
    const below = $derived(!!outlook.low.date && outlook.low.amount < floor);
    const stale = $derived(overview.linked > 0 && (overview.tone === "stale" || overview.tone === "dead"));
    const shortDay = (date: string) => date === today ? "today" : format(parseISO(date), date.slice(0, 4) === today.slice(0, 4) ? "d MMM" : "d MMM yyyy");

    /** Drawers and jumps leave the panel behind. */
    function leave(action: () => void): void {
        open = false;
        action();
    }

    function commitFloor(input: HTMLInputElement): void {
        const value = parseFloor(input.value);
        input.value = formatAmount(value ?? floor);
        if (value !== null && value !== floor) onFloorChange(value);
    }
</script>

{#snippet content()}
    <div class="acct-list">
    {#each accounts as account (account.id)}
        <button
            type="button"
            class="acct-row"
            class:frozen={account.frozen}
            onclick={() => openAccountItem(account)}
        >
            <BankMark mark={account.bank?.mark ?? ""} />
            <span class="acct-info">
                <span class="acct-name">{account.name}</span>
                <span class="acct-sub {account.tone}">
                    {#if account.tone === "stale" || account.tone === "dead"}
                        <span class="dot"></span>{account.stamp}
                    {:else}
                        {account.detail}
                    {/if}
                </span>
            </span>
            <span class="acct-bal" class:neg={account.available < 0}>
                <DataValue>{formatAmount(account.available)}</DataValue><small>Kč</small>
            </span>
        </button>
    {:else}
        <p class="empty-copy">No accounts or assets yet.</p>
    {/each}
    </div>

    <CommandOnly>
        <div class="actions">
            <button type="button" class="foot-btn" onclick={() => leave(() => (linking = true))}>Link bank</button>
            <button type="button" class="foot-btn" onclick={() => leave(() => (addingAsset = true))}>Add asset</button>
            {#if onUpdateAssets && handKept > 1}
                <button type="button" class="foot-btn quiet" onclick={() => leave(onUpdateAssets)}>Edit all</button>
            {/if}
            {#if import.meta.env.DEV}
                {#await import("../../dev/DevBankPanel.svelte") then dev}
                    <dev.default />
                {/await}
            {/if}
        </div>
    </CommandOnly>

    <RunwaySparkline points={runway} {outlook} {today} {floor} compact />
    <div class="ahead">
        <button type="button" class="line" disabled={!onJump || !outlook.low.date || outlook.low.date === today} onclick={() => leave(() => onJump?.(outlook.low.date))}>
            <span>Lowest{outlook.low.date ? `, ${shortDay(outlook.low.date)}` : ""}</span><b class:below>{formatAmount(outlook.low.amount)} Kč</b>
        </button>
        {#if outlook.endDate}
            {@const endDate = outlook.endDate}
            <button type="button" class="line" disabled={!onJump} onclick={() => leave(() => onJump?.(endDate))}>
                <span>After last plan, {shortDay(endDate)}</span><b>{formatAmount(outlook.end)} Kč</b>
            </button>
        {/if}
        <label class="line">
            <span>Warn me below</span>
            <input
                inputmode="numeric"
                autocomplete="off"
                value={formatAmount(floor)}
                onchange={(event) => commitFloor(event.currentTarget)}
                onkeydown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
            />
        </label>
    </div>
{/snippet}

{#if sheet}
    <div class="sheet">
        <p class="total"><span>Available now</span><b><DataValue>{formatAmount(outlook.available)}</DataValue> Kč</b></p>
        {@render content()}
    </div>
{:else}
    <Popover.Root bind:open>
        <Popover.Trigger class="finance-accounts-trigger" data-testid="finance-accounts">
            {#if below}
                <span class="warn">Lowest {formatAmount(outlook.low.amount)}, {shortDay(outlook.low.date)}</span>
            {:else if stale}
                <span class="stale-dot {overview.tone}" title={overview.stamp}></span>
            {/if}
            <span>{accounts.length} {accounts.length === 1 ? "account" : "accounts"}</span>
            <b><DataValue>{formatAmount(outlook.available)}</DataValue> Kč</b>
            <IconChevronDown class="h-4 w-4" />
        </Popover.Trigger>
        <Popover.Portal>
            <Popover.Content side="bottom" align="end" sideOffset={6} collisionPadding={12} class="finance-accounts-panel" aria-label="Accounts">
                {@render content()}
            </Popover.Content>
        </Popover.Portal>
    </Popover.Root>
{/if}

<LinkBankDrawer show={linking} {assets} {connections} {mails} {today} {assetsSum} onClose={() => (linking = false)} />

<AccountDrawer
    show={!!openAccount}
    account={openAccount}
    asset={openAsset}
    connection={connections.find((connection) => connection.id === openAsset?.connection_id) ?? null}
    mails={mails.filter((mail) => (mail.mail_kind === "unread" || mail.mail_kind === "alert") && !!openAsset && mail.connection_id === openAsset.connection_id)}
    {assets}
    {today}
    {now}
    onClose={() => (openAccountId = null)}
/>

<AssetDrawer
    show={addingAsset || !!editingAsset}
    asset={editingAsset}
    onClose={() => { addingAsset = false; editingAssetId = null; }}
    onSave={saveAsset}
    onDelete={deleteAsset}
/>

<style>
    :global(.finance-accounts-trigger) {
        display: inline-flex;
        height: 36px;
        align-items: center;
        gap: 8px;
        padding: 0 8px 0 12px;
        border-radius: 999px;
        font-size: 13px;
        color: var(--stor-muted-text);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
    :global(.finance-accounts-trigger:is(:hover, [data-state="open"])) { background: var(--stor-surface-well); }
    :global(.finance-accounts-trigger:focus-visible) { outline: 2px solid var(--stor-focus); outline-offset: 2px; }
    :global(.finance-accounts-trigger) b { font-weight: 600; color: var(--stor-ink); }
    :global(.finance-accounts-panel) {
        z-index: var(--stor-layer-menu);
        width: 340px;
        max-width: calc(100vw - 24px);
        max-height: var(--bits-popover-content-available-height);
        overflow-y: auto;
        padding: 10px 16px;
        border-radius: 18px;
        background: var(--stor-surface-overlay, var(--stor-surface));
        box-shadow: var(--stor-elevation-3, var(--stor-elevation-2));
        color: var(--stor-ink);
    }
    .warn { font-weight: 600; color: var(--stor-warning); }
    .stale-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--stor-warning); }
    .stale-dot.dead { background: var(--stor-negative); }
    .dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: currentColor; }
    .acct-list {
        display: flex;
        flex-direction: column;
        margin: 0 -8px;
    }
    .acct-row {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 8px;
        border: 0;
        border-radius: 10px;
        background: transparent;
        text-align: left;
    }
    .acct-row:hover { background: var(--stor-surface-hover); }
    .acct-info {
        min-width: 0;
        flex: 1;
        display: flex;
        flex-direction: column;
    }
    .acct-name {
        font-size: 13px;
        font-weight: 550;
        color: var(--stor-ink);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .acct-sub {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        color: var(--stor-faint-text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .acct-sub.stale { color: var(--stor-warning); font-weight: 500; }
    .acct-sub.dead { color: var(--stor-negative); font-weight: 500; }
    .acct-bal {
        font-size: 13px;
        font-weight: 600;
        color: var(--stor-ink);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
    .acct-bal small {
        margin-left: 2px;
        font-size: 10.5px;
        font-weight: 500;
        color: var(--stor-muted-text);
    }
    .acct-bal.neg { color: var(--stor-negative); }
    .frozen .acct-bal { color: var(--stor-faint-text); }
    .empty-copy {
        padding: 8px;
        font-size: 12.5px;
        color: var(--stor-muted-text);
    }

    .total { display: flex; min-height: 44px; align-items: center; justify-content: space-between; font-size: 15px; color: var(--stor-muted-text); font-variant-numeric: tabular-nums; }
    .total b { font-weight: 650; color: var(--stor-ink); }
    .sheet :is(.acct-name, .acct-bal) { font-size: 15px; }
    .sheet .acct-sub { font-size: 12.5px; }
    .sheet .acct-row { min-height: 56px; }
    .sheet .foot-btn { height: 40px; padding: 0 14px; font-size: 14px; }
    .sheet .line { min-height: 44px; font-size: 15px; }
    .sheet .line input { min-height: 36px; font-size: 16px; }

    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 8px 0 14px; }
    .foot-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 30px;
        padding: 0 10px;
        border-radius: 9px;
        box-shadow: var(--stor-elevation-2);
        background: var(--stor-surface-raised);
        font-size: 12px;
        font-weight: 600;
        color: var(--stor-ink);
    }
    .foot-btn.quiet {
        border-color: transparent;
        background: transparent;
        color: var(--stor-accent-text);
    }
    .foot-btn:hover { background: var(--stor-surface-hover); }

    .ahead { margin-top: 6px; font-size: 13px; font-variant-numeric: tabular-nums; }
    .line { display: flex; width: 100%; min-height: 34px; align-items: center; justify-content: space-between; gap: 12px; text-align: left; }
    button.line:not(:disabled):hover span { text-decoration: underline; text-decoration-color: var(--stor-border-strong); text-underline-offset: 3px; }
    .line:focus-visible, .acct-row:focus-visible, .foot-btn:focus-visible { outline: 2px solid var(--stor-focus); outline-offset: 2px; border-radius: 8px; }
    .line b { font-weight: 600; white-space: nowrap; }
    .line b.below { color: var(--stor-warning); }
    .line input { width: 9ch; border: 0; border-bottom: 1.5px dashed var(--stor-border-strong); background: transparent; text-align: right; font-weight: 600; outline: none; }
    .line input:focus { border-bottom-color: var(--stor-focus); }
</style>

import type { Component } from 'svelte';
import IconTag from '~icons/mdi/tag-outline';
import IconIncome from '~icons/mdi/wallet-outline';
import IconHousing from '~icons/mdi/home-outline';
import IconFood from '~icons/mdi/cart-outline';
import IconTransport from '~icons/mdi/car-outline';
import IconSubscriptions from '~icons/mdi/autorenew';
import IconHealth from '~icons/mdi/heart-pulse';
import IconShopping from '~icons/mdi/shopping-outline';
import IconLeisure from '~icons/mdi/ticket-outline';
import IconKids from '~icons/mdi/baby-face-outline';
import IconGifts from '~icons/mdi/gift-outline';
import IconOther from '~icons/mdi/dots-horizontal-circle-outline';
import IconTransfer from '~icons/mdi/swap-horizontal';

const ICONS: Record<string, Component> = {
    income: IconIncome,
    housing: IconHousing,
    food: IconFood,
    transport: IconTransport,
    subscriptions: IconSubscriptions,
    health: IconHealth,
    shopping: IconShopping,
    leisure: IconLeisure,
    kids: IconKids,
    gifts: IconGifts,
    other: IconOther,
    transfer: IconTransfer,
};

/** The line icon a category draws in its row's tile; uncategorized rows get a plain tag. */
export function categoryIcon(value: string | null | undefined): Component {
    return ICONS[value ?? ''] ?? IconTag;
}

const colors: Record<string, string> = {
    income: '#178566', housing: '#b85b25', food: '#398457', transport: '#3372b3',
    subscriptions: '#6554b5', health: '#ad4560', shopping: '#a5653d', leisure: '#8754b5',
    kids: '#257681', gifts: '#a14681', transfer: '#486288',
};

export function categoryColor(value: string): string {
    return colors[value] ?? '#666976';
}

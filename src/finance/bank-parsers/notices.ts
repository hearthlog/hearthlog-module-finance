/**
 * Bank mails that are not about one payment: daily balance notices, overdraft and debt warnings, and mail Finance has
 * no use for (newsletters, payment order receipts, statements sent as locked PDFs). Read from the mail's visible text
 * only, so the same readers also sort mails that were set aside before they existed (their kept text is that same
 * text). They are tried before the payment parsers: a ČSOB balance notice is a "Moje info" mail too.
 *
 * Written from the banks' real notices of Nov–Dec 2026:
 * - ČSOB "Moje info - Zůstatek na účtu": one block per account, booked ("Aktuální", followed) and available
 *   ("Disponibilní", shown; it already includes any arranged overdraft or credit limit).
 * - Česká spořitelna "Váš zůstatek na účtu N": one sentence, the available balance, the number without its bank code.
 * - Air Bank "Váš dostupný zůstatek na účtu …": one sentence, the available balance without the overdraft.
 */

import { decodeEntities, normalizeLabel, parseAmount, parseCzDate } from './html.js';

/** One account's balance as the bank states it at a moment. */
export interface BalanceCheck {
    account: string;
    balance: number;
    currency: string;
    /** Which balance it is, in the words the payment parsers use: 'after booking' (ČSOB) or 'available'. */
    balanceKind: string;
    /**
     * The available balance, when the notice states it apart from `balance` (ČSOB "Disponibilní"): the one the account
     * shows. `balance` stays the one the bank's payment mails state, so a gap compares like with like.
     */
    available?: number;
    /** Local time the bank names, "YYYY-MM-DDTHH:MM", as the payment parsers record it. */
    at: string;
}

export type BankNotice =
    | { kind: 'balance'; reader: string; bank: string; checks: BalanceCheck[] }
    /** A warning about money owed or an overdraft: kept open for the user, never a row. */
    | { kind: 'alert'; bank: string; reason: string }
    /** Not about the user's money: kept, already dismissed, so nothing waits on it. */
    | { kind: 'skip'; bank: string; reason: string };

export interface NoticeInput {
    subject: string;
    from: string;
    text: string;
}

interface NoticeReader {
    bank: string;
    domains: string[];
    read(input: NoticeInput): BankNotice | null;
}

/** The text with invisible fillers dropped and runs of spaces as one, lines kept. */
function flat(text: string): string {
    return text
        .replace(/[­͏​-‍⁠﻿]/g, '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t  ]+/g, ' ');
}

function senderHost(from: string): string {
    const address = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
    return address.split('@')[1] ?? '';
}

/** "Kč" written out or not: "-50 555,38 CZK", "2 502,27 Kč" → amount and currency. */
function money(text: string): { amount: number; currency: string } | null {
    const parsed = parseAmount(text.trim().replace(/\s*Kč$/, ' CZK').replace(/\s+([A-Z]{3})$/, '$1'));
    return parsed ? { amount: parsed.amount, currency: parsed.currency ?? 'CZK' } : null;
}

function localAt(date: string, time: string | undefined): string | null {
    const day = parseCzDate(date);
    if (!day) return null;
    const [h = '0', m = '00'] = (time ?? '00:00').split(':');
    return `${day}T${h.padStart(2, '0')}:${m.padStart(2, '0')}`;
}

const AMOUNT = '([+\\-−]?\\d[\\d .,]*?)\\s*(Kč|[A-Z]{3})';

/** Newsletters: the "(OS)" (obchodní sdělení) every Czech bank must put on marketing, or a marketing subdomain. */
function newsletter(bank: string, input: NoticeInput): BankNotice | null {
    const host = senderHost(input.from);
    if (/\(OS\)\s*$/.test(input.subject) || /^(novinky|info|news|marketing)\./.test(host)) {
        return { kind: 'skip', bank, reason: `A newsletter from ${bank}, not about your accounts` };
    }
    return null;
}

const csob: NoticeReader = {
    bank: 'ČSOB',
    domains: ['csob.cz'],
    read(input) {
        const news = newsletter(this.bank, input);
        if (news) return news;
        const subject = normalizeLabel(input.subject);
        if (/nepovolen\w* debet/.test(subject)) {
            return { kind: 'alert', bank: this.bank, reason: 'ČSOB says an account went into an unauthorised overdraft' };
        }
        if (/potvrzeni prijeti platebniho prikazu/.test(subject)) {
            return { kind: 'skip', bank: this.bank, reason: 'ČSOB confirming a payment order it accepted; the payment comes in its own email or the statement' };
        }
        if (!/zustatek na uctu/.test(subject)) return null;

        const text = flat(input.text);
        const checks: BalanceCheck[] = [];
        const blocks = text.split(/(?=dne \d{1,2}\.\d{1,2}\.\d{4} \d{1,2}:\d{2}(?::\d{2})? je na Vašem účtu)/);
        for (const block of blocks) {
            const head = block.match(/^dne (\d{1,2}\.\d{1,2}\.\d{4}) (\d{1,2}:\d{2})(?::\d{2})? je na Vašem účtu číslo (\S+)/);
            if (!head) continue;
            const account = block.match(/Účet\s+(\d[\d-]*\/\d{4})/)?.[1] ?? head[3];
            // Booked is followed, as ČSOB's payment mails state it; available is what the account shows.
            const bookedMatch = block.match(new RegExp(`Aktuální zůstatek\\s*${AMOUNT}`));
            const availableMatch = block.match(new RegExp(`Disponibilní zůstatek\\s*${AMOUNT}`));
            const booked = bookedMatch ? money(`${bookedMatch[1]} ${bookedMatch[2]}`) : null;
            const available = availableMatch ? money(`${availableMatch[1]} ${availableMatch[2]}`) : null;
            const at = localAt(head[1], head[2]);
            if (!at || (!booked && !available)) continue;
            if (booked) {
                checks.push({ account, balance: booked.amount, currency: booked.currency, balanceKind: 'available', at, ...(available ? { available: available.amount } : {}) });
            } else if (available) {
                // No booked figure to follow: the available one is shown, and followed, alone.
                checks.push({ account, balance: available.amount, currency: available.currency, balanceKind: 'available', at });
            }
        }
        return { kind: 'balance', reader: 'csob-balance@2', bank: this.bank, checks };
    },
};

const csas: NoticeReader = {
    bank: 'Česká spořitelna',
    domains: ['csas.cz'],
    read(input) {
        const news = newsletter(this.bank, input);
        if (news) return news;
        if (!/zůstatek na účtu/i.test(input.subject)) return null;
        const text = flat(input.text);
        const checks: BalanceCheck[] = [];
        for (const match of text.matchAll(new RegExp(`zůstatek na Vašem účtu (\\S+) k (\\d{1,2}\\.\\d{1,2}\\.\\d{4})(?: (\\d{1,2}:\\d{2}))? je ${AMOUNT}`, 'g'))) {
            const value = money(`${match[4]} ${match[5]}`);
            const at = localAt(match[2], match[3]);
            if (!value || !at) continue;
            // The notice names the number alone; every account it covers is Česká spořitelna's (0800).
            const account = match[1].includes('/') ? match[1] : `${match[1]}/0800`;
            checks.push({ account, balance: value.amount, currency: value.currency, balanceKind: 'available', at });
        }
        return { kind: 'balance', reader: 'csas-balance@1', bank: this.bank, checks };
    },
};

const airbank: NoticeReader = {
    bank: 'Air Bank',
    domains: ['airbank.cz'],
    read(input) {
        const news = newsletter(this.bank, input);
        if (news) return news;
        const text = flat(input.text);
        const subject = normalizeLabel(input.subject);
        const collections = /^pohledavky@/i.test((input.from.match(/<([^>]+)>/)?.[1] ?? input.from).trim());
        if (collections || /dluh|dluzite/.test(subject)) {
            const owed = text.match(new RegExp(`Celkový dluh\\s*${AMOUNT}`));
            return { kind: 'alert', bank: this.bank, reason: owed ? `Air Bank says you owe ${owed[1].trim()} ${owed[2]}: ${input.subject}` : `Air Bank about money owed: ${input.subject}` };
        }
        if (/vypis/.test(subject)) {
            return { kind: 'skip', bank: this.bank, reason: 'A statement from Air Bank; its locked PDF stays in your mailbox, to import under Statements' };
        }
        if (!/dostupny zustatek na uctu/.test(subject)) return null;
        const checks: BalanceCheck[] = [];
        for (const match of text.matchAll(new RegExp(`dostupný zůstatek ke dni (\\d{1,2}\\.\\d{1,2}\\.\\d{4})(?: v (\\d{1,2}:\\d{2}))? na účtu s názvem .+?, číslo (\\S+) je ${AMOUNT}`, 'g'))) {
            const value = money(`${match[4]} ${match[5]}`);
            const at = localAt(match[1], match[2]);
            if (!value || !at) continue;
            // Without the overdraft, as Air Bank's payment notices state it; the figure with the overdraft is not used.
            checks.push({ account: match[3], balance: value.amount, currency: value.currency, balanceKind: 'available', at });
        }
        return { kind: 'balance', reader: 'airbank-balance@1', bank: this.bank, checks };
    },
};

export const NOTICE_READERS: readonly NoticeReader[] = [csob, csas, airbank];

/** What a mail from a bank's signed domain is, when it is not a payment; null for anything else. */
export function readNotice(domain: string, input: NoticeInput): BankNotice | null {
    const d = domain.toLowerCase();
    const reader = NOTICE_READERS.find((candidate) => candidate.domains.some((c) => d === c || d.endsWith(`.${c}`)));
    return reader?.read(input) ?? null;
}

/**
 * A mail set aside before these readers existed, sorted by them now: the stored record has the sender, subject and
 * kept text. Only mails that were signed by their bank reach a reason like "does not know yet" or "was missing", so
 * only those are sorted; a mail set aside as untrusted stays as it is.
 */
export function noticeOfStoredMail(mail: { from_address?: string | null; subject?: string | null; body_text?: string | null; reason?: string | null }): BankNotice | null {
    const reason = mail.reason ?? '';
    if (!/does not know yet|was missing/.test(reason)) return null;
    const from = mail.from_address ?? '';
    // Text kept before entities were decoded in plain-text parts may still carry them.
    return readNotice(senderHost(from), { subject: mail.subject ?? '', from, text: decodeEntities(mail.body_text ?? '') });
}

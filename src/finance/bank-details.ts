import { normalizeAccount } from './account-keys.js';

export const bankLabels = {
    bank_party: 'Bank counterparty',
    bank_account: 'Counterparty account',
    bank_kind: 'Payment type',
    bank_message: 'Message',
    variable_symbol: 'Variable symbol',
    constant_symbol: 'Constant symbol',
    specific_symbol: 'Specific symbol',
    booking_date: 'Booking date',
    execution_date: 'Execution date',
    original_amount: 'Original amount',
    exchange_rate: 'Exchange rate',
} as const;
type BankDetails = Partial<Record<keyof typeof bankLabels, string>>;

/**
 * The transaction fields read here. The server modules import this file, so it must not name the SDK's `Transaction`:
 * even a type import from `@hearthlog/sdk/data` brings the browser's code into the Worker's type check.
 */
type BankRow = { [key in keyof BankDetails]?: string | null } & {
    counterparty?: string | null;
    bank_ref?: string | null;
    bank_text?: string | null;
};

interface Source {
    counterpartyName?: string | null;
    counterpartyAccount?: string | null;
    message?: string | null;
    details?: string | null;
    kind?: string | null;
    variableSymbol?: string | null;
    constantSymbol?: string | null;
    specificSymbol?: string | null;
    bookingDate?: string | null;
    executionDate?: string | null;
    sentAmount?: string | null;
    exchangeRate?: string | null;
}

// Absent fields must stay absent on refresh: another source may have supplied them.
export function bankDetails(source: Source): BankDetails {
    const fields = {
        bank_party: source.counterpartyName,
        bank_account: source.counterpartyAccount,
        bank_message: source.message ?? source.details,
        bank_kind: source.kind,
        variable_symbol: source.variableSymbol,
        constant_symbol: source.constantSymbol,
        specific_symbol: source.specificSymbol,
        booking_date: source.bookingDate,
        execution_date: source.executionDate,
        original_amount: source.sentAmount,
        exchange_rate: source.exchangeRate,
    };
    return Object.fromEntries(
        Object.entries(fields).flatMap(([key, value]) => (value?.trim() ? [[key, value.trim().slice(0, 2000)]] : [])),
    );
}

export function missingDetails(row: BankRow, details: BankDetails): BankDetails {
    return Object.fromEntries(Object.entries(details).filter(([key]) => !row[key as keyof BankDetails]));
}

/** Recover only parts actually preserved by the legacy importers. due_date and name are user-editable. */
export function legacyDetails(row: BankRow): BankDetails {
    const parts = (row.counterparty || '').split(' · ');
    const last = parts.at(-1);
    const account = normalizeAccount(last);
    const counterpartyAccount = account && (account.kind !== 'unknown' || /^\d{4,6}•{4}\d{4}$/.test(last || '')) ? parts.pop() : undefined;
    const details = bankDetails({ counterpartyAccount, counterpartyName: parts.join(' · ') });
    if (row.bank_ref && row.bank_text) {
        const text = row.bank_text.split(' · ');
        const symbols = { VS: 'variable_symbol', SS: 'specific_symbol', KS: 'constant_symbol' } as const;
        for (const part of text) {
            const match = /^(VS|SS|KS)\s*[:=]?\s*(\d+)$/i.exec(part.trim());
            if (match) details[symbols[match[1]!.toUpperCase() as keyof typeof symbols]] = match[2]!;
        }
        if (row.bank_ref.startsWith('eb:')) details.bank_message = row.bank_text;
    }
    return missingDetails(row, details);
}

export function withDetails<Row extends BankRow>(row: Row): Row {
    return { ...row, ...legacyDetails(row) };
}

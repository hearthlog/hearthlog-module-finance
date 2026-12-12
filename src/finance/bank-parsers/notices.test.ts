import { describe, expect, it } from 'vitest';
import { noticeOfStoredMail, readNotice } from './notices.js';

/** Texts shaped like the banks' notices (Nov–Dec 2026), with made-up numbers. */

describe('ČSOB notices', () => {
    it('read every account of a balance notice: booked to follow, available to show', () => {
        const text = [
            'Dobrý den,',
            'dne 7.12.2026 10:00:10 je na Vašem účtu číslo 111111111 následující zůstatek.',
            'Detail', 'Účet', '111111111/0300', 'Aktuální zůstatek', '-99 999,43 CZK', 'Disponibilní zůstatek', '+0,57 CZK',
            'dne 7.12.2026 10:00:22 je na Vašem účtu číslo 222222222 následující zůstatek.',
            'Detail', 'Účet 222222222/0300', 'Aktuální zůstatek', '+1 500,00 CZK', 'Disponibilní zůstatek', '+1 500,00 CZK',
            'Přejeme příjemný den.',
        ].join('\n');
        expect(readNotice('csob.cz', { subject: 'Moje info - Zůstatek na účtu', from: 'ČSOB <noreply@csob.cz>', text })).toEqual({
            kind: 'balance', reader: 'csob-balance@2', bank: 'ČSOB', checks: [
                { account: '111111111/0300', balance: -99999.43, available: 0.57, currency: 'CZK', balanceKind: 'available', at: '2026-12-07T10:00' },
                { account: '222222222/0300', balance: 1500, available: 1500, currency: 'CZK', balanceKind: 'available', at: '2026-12-07T10:00' },
            ],
        });
    });

    it('sort warnings, order receipts and newsletters, and leave payment notices to the parser', () => {
        const from = 'ČSOB <info@servis.csob.cz>';
        expect(readNotice('csob.cz', { subject: 'Dostali jste se do nepovoleného debetu', from, text: '' })).toMatchObject({ kind: 'alert' });
        expect(readNotice('csob.cz', { subject: 'Moje info - Potvrzení přijetí platebního příkazu', from, text: '' })).toMatchObject({ kind: 'skip' });
        expect(readNotice('csob.cz', { subject: 'Měsíčník Ekonomika a trhy (OS)', from: 'ČSOB Premium <premium@novinky.csob.cz>', text: '' })).toMatchObject({ kind: 'skip' });
        expect(readNotice('csob.cz', { subject: 'Moje info - Avízo', from, text: 'dne 13.11.2026 byla na účtu …' })).toBeNull();
    });
});

describe('Česká spořitelna notices', () => {
    it('read the available balance and add the bank code to the number', () => {
        const text = 'Dobrý den,\ndostupný zůstatek na Vašem účtu 1111111111 k 04.12.2026 00:49 je 2 502,27 Kč.\nVaše Česká spořitelna';
        expect(readNotice('csas.cz', { subject: 'Váš zůstatek na účtu 1111111111', from: 'Česká spořitelna <ceskasporitelna@csas.cz>', text })).toEqual({
            kind: 'balance', reader: 'csas-balance@1', bank: 'Česká spořitelna',
            checks: [{ account: '1111111111/0800', balance: 2502.27, currency: 'CZK', balanceKind: 'available', at: '2026-12-04T00:49' }],
        });
    });

    it('take mail from the marketing sender as a newsletter, "(OS)" or not', () => {
        expect(readNotice('info.csas.cz', { subject: 'Co se mění a co může využít Vaše firma', from: 'Česká spořitelna <ceskasporitelna@info.csas.cz>', text: '' })).toMatchObject({ kind: 'skip' });
    });
});

describe('Air Bank notices', () => {
    it('read the available balance without the overdraft', () => {
        const text = 'Dobrý den,\r\n\r\ndostupný zůstatek ke dni 06.12.2026 v 23:59 na účtu s názvem Hlavní běžný účet, číslo 1111111111/3030 je -50 555,38 CZK.\r\nDostupný zůstatek včetně kontokorentu je -555,38 CZK.';
        const notice = readNotice('airbank.cz', { subject: 'Váš dostupný zůstatek na účtu Hlavní běžný účet', from: 'Air Bank<info@airbank.cz>', text });
        expect(notice).toEqual({
            kind: 'balance', reader: 'airbank-balance@1', bank: 'Air Bank',
            checks: [{ account: '1111111111/3030', balance: -50555.38, currency: 'CZK', balanceKind: 'available', at: '2026-12-06T23:59' }],
        });
    });

    it('keep a euro balance in euros', () => {
        const text = 'dostupný zůstatek ke dni 29.11.2026 v 23:59 na účtu s názvem Běžný účet v eurech, číslo 1111111111/3030 je 0,00 EUR.';
        const notice = readNotice('airbank.cz', { subject: 'Váš dostupný zůstatek na účtu Běžný účet v eurech', from: 'Air Bank<info@airbank.cz>', text });
        expect(notice?.kind === 'balance' && notice.checks[0]?.currency).toBe('EUR');
    });

    it('sort a statement as nothing to do', () => {
        expect(readNotice('airbank.cz', { subject: 'Mimořádný výpis je tu', from: 'Air Bank<info@airbank.cz>', text: '' })).toMatchObject({ kind: 'skip' });
    });
});

describe('mails set aside before', () => {
    it('are sorted from their kept text, entities and all', () => {
        const mail = {
            from_address: 'pohledavky@airbank.cz',
            subject: 'Dlužíte nám na svém kontokorentu',
            body_text: 'V tuto chv&iacute;li n&aacute;m dluž&iacute;te:\nKontokorent\n555,38 Kč\nCelkov&yacute; dluh\n555,38 Kč',
            reason: 'A Air Bank message Finance does not know yet',
        };
        expect(noticeOfStoredMail(mail)).toEqual({ kind: 'alert', bank: 'Air Bank', reason: 'Air Bank says you owe 555,38 Kč: Dlužíte nám na svém kontokorentu' });
    });

    it('are left alone when they were not trusted', () => {
        expect(noticeOfStoredMail({ from_address: 'ČSOB <noreply@csob.cz>', subject: 'Moje info - Zůstatek na účtu', body_text: '', reason: 'Not signed by ČSOB, so it was not trusted.' })).toBeNull();
    });
});

# Finance

## Status

It installs against `@hearthlog/sdk` >=0.1.0 <0.2.0.

```bash
pnpm install
pnpm test   # generates a site that enables this module, installs it, builds it, then runs the unit tests
```

Release: set `version` in `package.json`, commit, and push the tag `v<version>`; the release workflow publishes with provenance after approval.

## Transaction history

Search on Cash Flow opens the local history across all dates. Filters affect only the results. Closing search returns to the same point in the timeline. History reads transactions, accounts and counterparties when opened. Receipt contents load separately on demand.

- Use **Counterparties** to review identities found in bank history, edit aliases and accounts, and link selected past payments. A merge keeps the original ID as a redirect so older events still resolve. The survivor keeps its preferred category if it has one.
- Use **Transfers** to compare suggestions or select two completed payments on different accounts. Equal and opposite amounts within two calendar days are candidates. Matching account numbers rank first. A pending plan match must be resolved first. Different amounts or currencies require manual review and an explanation. Record actual fees separately if they should count as expenses.
- Confirming keeps both rows, sets their shared transfer ID and excludes them from income, spending and forecasts. Unpair restores the saved classification. Pairs confirmed before this version have no saved category and revert to uncategorized.
- A transaction can reference another payment, an HTTPS document, and a PDF or image up to 512 KiB. Attachments are part of the synced log. Detaching a receipt clears the transaction's reference and leaves the original in event history.

### Existing workspaces

Projection version 3 adds optional transaction fields and the counterparty and receipt tables. After Finance finishes loading in a writable workspace, the browser recovers missing bank metadata in batches of up to 128 transactions. It uses ordinary local commands and can resume after interruption. It leaves balances, existing classifications, notes, plan matches and transfer decisions untouched. No separate SQL migration is required.

Only information preserved in the original import can be recovered. An exact statement reimport can fill missing fields on an existing transaction. An overlap inferred solely from amount and date does not qualify. Saving a suggested counterparty, linking past payments and confirming a transfer all require a user decision.

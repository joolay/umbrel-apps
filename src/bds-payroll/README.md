# BDS Payroll (Payroll & Leave)

Payroll and leave for Berea Dental Studio. Store app `joolay-bds-payroll`, port 3937 (host 3938). Signs in with JoolzApp Biz accounts (JAB's data folder at `/jab`; `accounts.js` is the same file as `src/jab/accounts.js`, keep them equal). Data: `<data>/payroll.json` (mode 600).

- **Payroll** (`store.js`, `tax.js`): monthly, SARS averaging method; bonuses taxed at the margin; medical scheme fees tax credits; employer medical/pension as fringe benefits; retirement deduction capped at 27.5% / R430 000. UIF 1% + 1% up to R17 712. SDL 1% when the yearly payroll is over R500 000 (or forced on/off in Settings). Finalising a month freezes the payslips and shows them to staff.
- **New tax year:** add the year to `YEARS` in `tax.js` when SARS publishes the tables (February). Until then the page warns that last year's tables were used.
- **Leave** (`leave.js`): BCEA minimums by default (15 / 30 per 3 years / 3 / 4 months / 10), scaled to the person's work week; public holidays never count. The admin can change them; below the minimum shows a warning (server and page).
- **Dentist away:** Settings > "When the dentist is away": his approved leave gives the chosen staff the same days from annual leave (or unpaid for the shortfall, if chosen). Cancelling his leave cancels theirs.
- Roles: admin runs everything; everyone else sees their own balances, asks for leave and opens their own finalised payslips.
- On start it adds a "Payroll & Leave" tile to the JAB dashboard once (no address: the admin links it there).
- Tests: `node test-server.js`.

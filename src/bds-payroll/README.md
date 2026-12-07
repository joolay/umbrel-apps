# BDS Payroll (Payroll & Leave)

Payroll and leave for Berea Dental Studio. Store app `joolay-bds-payroll`, port 3937 (host 3938). Signs in with JoolzApp Biz accounts (JAB's data folder at `/jab`; `accounts.js` is the same file as `src/jab/accounts.js`, keep them equal). Data: `<data>/payroll.json` (mode 600).

- **Payroll** (`store.js`, `tax.js`): monthly, SARS averaging method; bonuses taxed at the margin; medical scheme fees tax credits; employer medical/pension as fringe benefits; retirement deduction capped at 27.5% / R430 000. UIF 1% + 1% up to R17 712. SDL 1% when the yearly payroll is over R500 000 (or forced on/off in Settings). Finalising a month freezes the payslips and shows them to staff.
- **New tax year:** add the year to `YEARS` in `tax.js` when SARS publishes the tables (February). Until then the page warns that last year's tables were used.
- **Leave** (`leave.js`): BCEA minimums by default (15 / 30 per 3 years / 3 / 4 months / 10), scaled to the person's work week; public holidays never count. The admin can change them; below the minimum shows a warning (server and page).
- **Dentist away:** Settings > "When the dentist is away": his approved leave gives the chosen staff the same days from annual leave (or unpaid for the shortfall, if chosen). Cancelling his leave cancels theirs.
- Roles: admin runs everything; everyone else sees their own balances, asks for leave and opens their own finalised payslips.
- On start it adds a "Payroll & Leave" tile to the JAB dashboard once (no address: the admin links it there).
- Tests: `node test-server.js`.
- **Loans:** Staff > person > Loans. Repaid from pay each month from the chosen month (skip or change a month in that month's payslip). Optional interest. Loans over R3 000 at less than SARS's official rate (`OFFICIAL_RATE` in `tax.js`, or the override in Settings) add a taxable benefit to the payslip. Reopening a month undoes its repayments.
- **13th cheque:** switch on in Settings; Payroll > 13th cheque calculator (% of basic, pro rata for the year) shows the extra PAYE and net and adds it as a once-off line.
- **Paid by:** EFT, cash or both (cash part) per person, changeable per month; Payroll shows EFT and cash totals.
- **SARS:** Payroll > Pay SARS: UIF (employee and employer halves), PAYE, SDL, due date (7th, or the last business day before), references, SARS-PAYE beneficiary; record the 19-character PRN when paid. Admins get a reminder banner from 7 days before until it is recorded.
- **Casual workers:** Staff > + Add a casual worker (no JoolzApp Biz login; kept in `payroll.json` `extra`), or set any person to Casual. Paid rate x hours or days entered on each month's payslip; no UIF under 24 hours in a month (UIF Act); PAYE as usual; annual leave 1 day per 17 days worked and sick leave 1 per 26 (from finalised months). No hours = no payslip that month. Removing one keeps their payslips.
- **Shared staff** (`shared.js`, tab Shared, admins only): people employed and paid by another practice who sometimes work here. Supplier records only (work logged at the agreed rate, the practice's invoices, payments by cash or EFT with receipt number, who received it, where the cash came from and a photo in `<data>/shared-files/`). Never on payslips, PAYE, UIF or the EMP201. Shows what is still owed and flags cash paid without a receipt.

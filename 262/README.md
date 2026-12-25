# Ledgerly Billing

A lightweight invoice and customer billing app backed by SQLite. It runs locally with Python's standard library and does not require third-party packages.

## Run

1. Install Python 3.10 or later.
2. From this folder, run `python app.py`.
3. Open <http://127.0.0.1:8000>.

The SQLite database (`billing.db`) is created in this folder the first time the app starts. Stop the server with Ctrl+C.

## Features

- Billing dashboard with paid, outstanding, overdue, and customer totals.
- Customer records with email, phone, and billing address.
- Invoices with multiple line items, tax, due dates, notes, and automatic invoice numbers.
- Invoice search and status filtering.
- Mark invoices paid, void them, or reopen void invoices.
- Print-friendly invoice details.

This starter app is intended for local use. It does not include user accounts, online payment processing, email delivery, or multi-currency support.

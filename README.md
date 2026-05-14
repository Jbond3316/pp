# PayPal Payout Automation

A small web app that lets you send money from your PayPal business
account to **many email addresses at once** and **cancel** any
payment the recipient hasn't claimed yet.

It uses PayPal's official [Payouts REST API](https://developer.paypal.com/docs/api/payments.payouts-batch/v1/).

> Recipients receive an email from PayPal with a link to claim the
> money. A payment can only be cancelled while it is still in
> `UNCLAIMED` status — once the recipient accepts it, PayPal does
> not allow cancellation.

## Features

- Batch payouts to multiple recipient emails in a single API call
- Per-recipient amount, currency, and note
- Bulk paste mode (`email,amount[,currency]` per line)
- Live status table for every payout item
- One-click cancel for any item that is still `UNCLAIMED`
- Sandbox and Live environment support
- Local file-based history of every batch you've created

## Requirements

- Node.js 18 or newer (uses the built-in `fetch`)
- A PayPal Business account
- PayPal REST API credentials (Client ID + Secret) with the
  **Payouts** feature enabled on the app
  ([Developer Dashboard](https://developer.paypal.com/dashboard/applications))

> For testing, create credentials under the **Sandbox** tab and use
> sandbox business / personal accounts from the
> [sandbox accounts page](https://developer.paypal.com/dashboard/accounts).

## Setup

```bash
git clone <this-repo>
cd pp
npm install
cp .env.example .env
# then edit .env and put in your PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET
npm start
```

Open <http://localhost:3000> in your browser.

### Environment variables (`.env`)

| Variable               | Description                                    |
| ---------------------- | ---------------------------------------------- |
| `PAYPAL_CLIENT_ID`     | Client ID from your PayPal REST app            |
| `PAYPAL_CLIENT_SECRET` | Secret from your PayPal REST app               |
| `PAYPAL_ENV`           | `sandbox` (default) or `live`                  |
| `PORT`                 | Local port for the UI (default `3000`)         |

## How it works

### Sending

The UI collects a list of recipients and POSTs them to `/api/payouts`,
which calls PayPal's `POST /v1/payments/payouts`. PayPal then emails
every recipient a link to claim the funds.

A unique `sender_batch_id` is generated on every submit, so re-clicking
the button will not double-send the same batch (PayPal de-duplicates
by that id).

### Cancelling

Each item gets a `payout_item_id` from PayPal. When the item status is
`UNCLAIMED`, the UI shows a **Cancel** button. Clicking it calls
`POST /v1/payments/payouts-item/{payout_item_id}/cancel`, which
returns the money to your PayPal balance.

If you try to cancel an item whose status is already `SUCCESS`,
`FAILED`, etc., PayPal will reject the request and the UI will show
the error message.

### Refreshing status

Click **Refresh** on a batch (or **Refresh all**) to pull the latest
item statuses from PayPal. The UI re-renders pills and shows the
Cancel button only for items still in `UNCLAIMED`.

## API endpoints

| Method | Path                              | Purpose                                |
| ------ | --------------------------------- | -------------------------------------- |
| GET    | `/api/config`                     | Reports current env + credential state |
| GET    | `/api/batches`                    | Local history of created batches       |
| POST   | `/api/payouts`                    | Create a new payout batch              |
| GET    | `/api/batches/:payoutBatchId`     | Get fresh status from PayPal           |
| POST   | `/api/items/:payoutItemId/cancel` | Cancel an unclaimed item               |

## Project layout

```
src/
  server.js   Express server + REST endpoints
  paypal.js   PayPal API client (OAuth, payouts, cancel)
  storage.js  Local JSON history of batches
public/
  index.html  UI
  app.js      Frontend logic
  styles.css  Styles
data/
  batches.json  (created at runtime, gitignored)
```

## Safety notes

- Always test against **sandbox** first. Real money cannot be undone.
- Cancellation only works while a payout is `UNCLAIMED`. There is
  no way to claw back a successfully completed payout via the API —
  you would have to ask the recipient for a refund.
- Don't commit `.env`. The `.gitignore` already excludes it.

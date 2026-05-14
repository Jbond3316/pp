# PayPal bulk payout automation

This repo provides a Python CLI to:

1. Send money from PayPal to multiple recipient email IDs (bulk payout).
2. Cancel payout items when they are still cancellable in PayPal (typically `UNCLAIMED`).

## What this uses

- PayPal Payouts API:
  - `POST /v1/payments/payouts` (create payout batch)
  - `POST /v1/payments/payouts-item/{payout_item_id}/cancel` (cancel a payout item)

## Prerequisites

1. A PayPal REST app (sandbox or live) with payouts permission.
2. Python 3.9+.
3. PayPal credentials:
   - `PAYPAL_CLIENT_ID`
   - `PAYPAL_CLIENT_SECRET`
   - optional `PAYPAL_MODE` (`sandbox` or `live`, defaults to `sandbox`)

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Set credentials:

```bash
export PAYPAL_CLIENT_ID="YOUR_CLIENT_ID"
export PAYPAL_CLIENT_SECRET="YOUR_CLIENT_SECRET"
export PAYPAL_MODE="sandbox"
```

## Recipients input format

Use JSON or CSV.

### JSON example

```json
[
  { "email": "alice@example.com", "amount": "10.50", "note": "Referral reward" },
  { "email": "bob@example.com", "amount": "5.00", "note": "Contest prize" }
]
```

See: `recipients.example.json`

### CSV example

```csv
email,amount,note,sender_item_id
alice@example.com,10.50,Referral reward,reward-alice-001
bob@example.com,5.00,Contest prize,reward-bob-001
```

## Send money to multiple email IDs

Dry-run first (validates input without API call):

```bash
python3 paypal_automation.py send \
  --recipients-file recipients.example.json \
  --currency USD \
  --dry-run
```

Actual payout call:

```bash
python3 paypal_automation.py send \
  --recipients-file recipients.example.json \
  --currency USD \
  --subject "Payout from My Business" \
  --message "Thanks! Your payout is ready." \
  --output-file payout_response.json
```

This prints and/or saves:

- `payout_batch_id`
- each `payout_item_id` (needed for cancel attempts)
- transaction status per recipient

## Cancel money (payout items)

PayPal cancellation only works in eligible states (usually `UNCLAIMED`).
If money is already claimed/processed, cancellation will fail.

Cancel specific payout item IDs:

```bash
python3 paypal_automation.py cancel \
  --payout-item-id PAYOUT_ITEM_ID_1 \
  --payout-item-id PAYOUT_ITEM_ID_2 \
  --output-file cancel_results.json
```

Or cancel all item IDs found in a saved payout response:

```bash
python3 paypal_automation.py cancel \
  --response-file payout_response.json \
  --output-file cancel_results.json
```

## Common options

Global options available for both commands:

- `--mode sandbox|live`
- `--client-id ...`
- `--client-secret ...`

If not passed, environment variables are used.

## Notes

- Use `sandbox` first for testing.
- Keep `sender_batch_id` unique per payout request (script auto-generates one).
- Do not commit secrets into git.

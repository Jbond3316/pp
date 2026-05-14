#!/usr/bin/env python3
"""Automate PayPal payouts to multiple emails and cancellation of payout items."""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import time
import uuid
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import quote

import requests
from requests.auth import HTTPBasicAuth

EMAIL_PATTERN = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
API_BASE_BY_MODE = {
    "sandbox": "https://api-m.sandbox.paypal.com",
    "live": "https://api-m.paypal.com",
}


class PayPalAPIError(RuntimeError):
    """Raised when PayPal API returns a non-2xx response."""


@dataclass
class Recipient:
    """Represents one payout recipient."""

    email: str
    amount: Decimal
    note: str | None = None
    sender_item_id: str | None = None

    def to_paypal_item(self, currency: str) -> dict[str, Any]:
        item: dict[str, Any] = {
            "recipient_type": "EMAIL",
            "amount": {
                "value": format_money(self.amount),
                "currency": currency,
            },
            "receiver": self.email,
            "sender_item_id": self.sender_item_id or uuid.uuid4().hex,
        }
        if self.note:
            item["note"] = self.note
        return item


def format_money(amount: Decimal) -> str:
    """Format amount to 2 decimal places and ensure positive."""
    if amount <= 0:
        raise ValueError("Amount must be greater than zero.")
    quantized = amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return f"{quantized:.2f}"


def parse_amount(value: str, source: str) -> Decimal:
    try:
        amount = Decimal(value.strip())
    except (InvalidOperation, AttributeError) as exc:
        raise ValueError(f"Invalid amount '{value}' in {source}.") from exc
    if amount <= 0:
        raise ValueError(f"Amount must be > 0 in {source}.")
    return amount


def validate_email(email: str, source: str) -> str:
    cleaned = email.strip().lower()
    if not EMAIL_PATTERN.match(cleaned):
        raise ValueError(f"Invalid recipient email '{email}' in {source}.")
    return cleaned


def load_recipients(path: Path) -> list[Recipient]:
    if not path.exists():
        raise FileNotFoundError(f"Recipients file not found: {path}")
    if path.suffix.lower() == ".json":
        return _load_recipients_from_json(path)
    if path.suffix.lower() == ".csv":
        return _load_recipients_from_csv(path)
    raise ValueError("Recipients file must be .json or .csv")


def _load_recipients_from_json(path: Path) -> list[Recipient]:
    with path.open("r", encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, list):
        raise ValueError("JSON recipients file must be an array of objects.")
    recipients: list[Recipient] = []
    for index, row in enumerate(payload, start=1):
        if not isinstance(row, dict):
            raise ValueError(f"Entry #{index} must be an object.")
        recipients.append(_recipient_from_mapping(row, f"JSON row #{index}"))
    if not recipients:
        raise ValueError("Recipients list cannot be empty.")
    return recipients


def _load_recipients_from_csv(path: Path) -> list[Recipient]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        if "email" not in (reader.fieldnames or []) or "amount" not in (
            reader.fieldnames or []
        ):
            raise ValueError("CSV must include required columns: email, amount")
        recipients: list[Recipient] = []
        for index, row in enumerate(reader, start=2):
            recipients.append(_recipient_from_mapping(row, f"CSV line {index}"))
    if not recipients:
        raise ValueError("Recipients list cannot be empty.")
    return recipients


def _recipient_from_mapping(raw: dict[str, Any], source: str) -> Recipient:
    email = validate_email(str(raw.get("email", "")), source)
    amount = parse_amount(str(raw.get("amount", "")), source)
    note = str(raw.get("note", "")).strip() or None
    sender_item_id = str(raw.get("sender_item_id", "")).strip() or None
    return Recipient(email=email, amount=amount, note=note, sender_item_id=sender_item_id)


class PayPalPayoutClient:
    """Minimal client for PayPal payouts flow."""

    def __init__(self, client_id: str, client_secret: str, mode: str = "sandbox") -> None:
        if mode not in API_BASE_BY_MODE:
            raise ValueError("PAYPAL_MODE must be 'sandbox' or 'live'.")
        self.client_id = client_id
        self.client_secret = client_secret
        self.base_url = API_BASE_BY_MODE[mode]
        self._access_token: str | None = None
        self._token_expiry: float = 0

    def create_payout(
        self,
        recipients: Iterable[Recipient],
        currency: str,
        email_subject: str,
        email_message: str,
        sender_batch_id: str,
        sync_mode: bool = True,
    ) -> dict[str, Any]:
        endpoint = "/v1/payments/payouts"
        if sync_mode:
            endpoint += "?sync_mode=true"
        payload = {
            "sender_batch_header": {
                "sender_batch_id": sender_batch_id,
                "email_subject": email_subject,
                "email_message": email_message,
            },
            "items": [recipient.to_paypal_item(currency) for recipient in recipients],
        }
        return self._request(
            "POST",
            endpoint,
            payload,
            extra_headers={"PayPal-Request-Id": sender_batch_id},
        )

    def cancel_payout_item(self, payout_item_id: str) -> dict[str, Any]:
        safe_id = quote(payout_item_id, safe="")
        endpoint = f"/v1/payments/payouts-item/{safe_id}/cancel"
        return self._request("POST", endpoint)

    def _get_access_token(self) -> str:
        now = time.time()
        if self._access_token and now < self._token_expiry - 60:
            return self._access_token

        token_url = f"{self.base_url}/v1/oauth2/token"
        response = requests.post(
            token_url,
            data={"grant_type": "client_credentials"},
            headers={
                "Accept": "application/json",
                "Accept-Language": "en_US",
            },
            auth=HTTPBasicAuth(self.client_id, self.client_secret),
            timeout=30,
        )
        if response.status_code >= 400:
            raise PayPalAPIError(_format_api_error(response))
        payload = response.json()
        self._access_token = payload["access_token"]
        expires_in = int(payload.get("expires_in", 300))
        self._token_expiry = now + expires_in
        return self._access_token

    def _request(
        self,
        method: str,
        endpoint: str,
        payload: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        token = self._get_access_token()
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
        }
        if extra_headers:
            headers.update(extra_headers)
        response = requests.request(
            method=method,
            url=f"{self.base_url}{endpoint}",
            headers=headers,
            json=payload,
            timeout=45,
        )
        if response.status_code >= 400:
            raise PayPalAPIError(_format_api_error(response))
        return response.json() if response.content else {}


def _format_api_error(response: requests.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return f"PayPal API error {response.status_code}: {response.text}"

    name = payload.get("name", "UNKNOWN_ERROR")
    message = payload.get("message", "Unknown PayPal API error")
    details = payload.get("details")
    if details:
        return f"PayPal API error {response.status_code}: {name} - {message} | details={details}"
    return f"PayPal API error {response.status_code}: {name} - {message}"


def extract_payout_item_ids(response_path: Path) -> list[str]:
    with response_path.open("r", encoding="utf-8") as handle:
        payload = json.load(handle)
    items = payload.get("items")
    if not isinstance(items, list):
        raise ValueError("Response file must include an 'items' array.")
    item_ids: list[str] = []
    for item in items:
        if isinstance(item, dict):
            payout_item_id = item.get("payout_item_id")
            if isinstance(payout_item_id, str) and payout_item_id.strip():
                item_ids.append(payout_item_id.strip())
    return item_ids


def save_json_output(output_file: Path | None, payload: dict[str, Any]) -> None:
    if not output_file:
        return
    with output_file.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
    print(f"Saved API response to: {output_file}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Send PayPal payouts to many email IDs and cancel payout items."
    )
    parser.add_argument(
        "--mode",
        default=os.getenv("PAYPAL_MODE", "sandbox"),
        choices=["sandbox", "live"],
        help="PayPal environment mode (default: %(default)s).",
    )
    parser.add_argument(
        "--client-id",
        default=os.getenv("PAYPAL_CLIENT_ID"),
        help="PayPal REST client id (default: PAYPAL_CLIENT_ID env var).",
    )
    parser.add_argument(
        "--client-secret",
        default=os.getenv("PAYPAL_CLIENT_SECRET"),
        help="PayPal REST client secret (default: PAYPAL_CLIENT_SECRET env var).",
    )

    subparsers = parser.add_subparsers(dest="command", required=True)

    send_parser = subparsers.add_parser(
        "send", help="Send payouts to recipients listed in a JSON/CSV file."
    )
    send_parser.add_argument(
        "--recipients-file",
        required=True,
        type=Path,
        help="JSON or CSV file containing recipients.",
    )
    send_parser.add_argument(
        "--currency",
        default="USD",
        help="3-letter currency code, e.g. USD, EUR, INR.",
    )
    send_parser.add_argument(
        "--subject",
        default="You have received a payout",
        help="Email subject for recipients.",
    )
    send_parser.add_argument(
        "--message",
        default="A payout has been sent to your PayPal account.",
        help="Email message for recipients.",
    )
    send_parser.add_argument(
        "--sender-batch-id",
        default=None,
        help="Unique batch id. Auto-generated when omitted.",
    )
    send_parser.add_argument(
        "--async-mode",
        action="store_true",
        help="Use async payout create (default is sync_mode=true).",
    )
    send_parser.add_argument(
        "--output-file",
        type=Path,
        help="Optional path to save PayPal response JSON.",
    )
    send_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate input and print payload without calling PayPal.",
    )

    cancel_parser = subparsers.add_parser(
        "cancel",
        help="Cancel payout item IDs (only works for UNCLAIMED payout items).",
    )
    cancel_parser.add_argument(
        "--payout-item-id",
        action="append",
        default=[],
        help="Payout item id to cancel. Repeat for multiple ids.",
    )
    cancel_parser.add_argument(
        "--response-file",
        type=Path,
        help="Load payout item ids from a saved send response file.",
    )
    cancel_parser.add_argument(
        "--output-file",
        type=Path,
        help="Optional path to save cancellation results JSON.",
    )
    return parser


def require_credentials(args: argparse.Namespace) -> tuple[str, str]:
    if not args.client_id or not args.client_secret:
        raise ValueError(
            "Missing PayPal credentials. Set --client-id/--client-secret "
            "or PAYPAL_CLIENT_ID/PAYPAL_CLIENT_SECRET environment variables."
        )
    return args.client_id, args.client_secret


def run_send(args: argparse.Namespace) -> int:
    recipients = load_recipients(args.recipients_file)
    currency = args.currency.strip().upper()
    if len(currency) != 3:
        raise ValueError("--currency must be a 3-letter code like USD.")

    sender_batch_id = args.sender_batch_id or f"batch-{uuid.uuid4().hex[:24]}"
    payload_preview = {
        "sender_batch_header": {
            "sender_batch_id": sender_batch_id,
            "email_subject": args.subject,
            "email_message": args.message,
        },
        "items": [recipient.to_paypal_item(currency) for recipient in recipients],
    }

    if args.dry_run:
        print(json.dumps(payload_preview, indent=2))
        print(f"Dry-run complete. {len(recipients)} payouts validated.")
        return 0

    client_id, client_secret = require_credentials(args)
    client = PayPalPayoutClient(client_id, client_secret, mode=args.mode)
    response = client.create_payout(
        recipients=recipients,
        currency=currency,
        email_subject=args.subject,
        email_message=args.message,
        sender_batch_id=sender_batch_id,
        sync_mode=not args.async_mode,
    )

    print("Payout request created successfully.")
    batch_header = response.get("batch_header", {})
    payout_batch_id = batch_header.get("payout_batch_id")
    if payout_batch_id:
        print(f"payout_batch_id: {payout_batch_id}")
    items = response.get("items", [])
    if items:
        print("payout_item_ids:")
        for item in items:
            payout_item_id = item.get("payout_item_id", "N/A")
            receiver = item.get("payout_item", {}).get("receiver", "unknown")
            transaction_status = item.get("transaction_status", "unknown")
            print(f"  - {receiver}: {payout_item_id} ({transaction_status})")
    else:
        print("No payout item list returned. Use sync mode for immediate item IDs.")

    save_json_output(args.output_file, response)
    return 0


def run_cancel(args: argparse.Namespace) -> int:
    client_id, client_secret = require_credentials(args)
    item_ids = [item_id.strip() for item_id in args.payout_item_id if item_id.strip()]
    if args.response_file:
        item_ids.extend(extract_payout_item_ids(args.response_file))
    item_ids = sorted(set(item_ids))
    if not item_ids:
        raise ValueError("Provide at least one --payout-item-id or --response-file.")

    client = PayPalPayoutClient(client_id, client_secret, mode=args.mode)
    results: dict[str, Any] = {"cancelled": [], "failed": []}

    for item_id in item_ids:
        try:
            response = client.cancel_payout_item(item_id)
        except PayPalAPIError as exc:
            results["failed"].append({"payout_item_id": item_id, "error": str(exc)})
            print(f"FAILED {item_id}: {exc}")
            continue
        results["cancelled"].append({"payout_item_id": item_id, "response": response})
        print(f"CANCELLED {item_id}")

    save_json_output(args.output_file, results)
    if results["failed"]:
        return 1
    return 0


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if args.command == "send":
        return run_send(args)
    if args.command == "cancel":
        return run_cancel(args)
    parser.print_help()
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (PayPalAPIError, ValueError, FileNotFoundError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)

"""
KRISH GROUP RANKING PRO — Owner-Only Local Telegram Assistant Session Helper

Run this script LOCALLY on your own trusted machine (NEVER on a public web server
and NEVER in the browser frontend) to authorize your Telegram Assistant account
and produce a Pyrogram StringSession for Google Cloud Secret Manager:

  pip install pyrogram tgcrypto
  python3 voice-worker/generate_session.py

Security:
- This script does NOT generate fake OTPs or passwords.
- Telegram itself sends a login verification code directly to your official Telegram app.
- Store the output strictly in Google Cloud Secret Manager (`TG_ASSISTANT_SESSION`)
  and clear your terminal history afterward.
"""

from __future__ import annotations

import asyncio
import getpass
import sys

from pyrogram import Client


async def main() -> None:
    print("KRISH GROUP RANKING PRO — Telegram Assistant Authorization Helper")
    print("Run this locally only. Store the resulting session in Google Cloud Secret Manager.\n")

    raw_api_id = input("Enter TG_API_ID (from https://my.telegram.org): ").strip()
    if not raw_api_id.isdigit():
        print("Error: TG_API_ID must be numeric.", file=sys.stderr)
        sys.exit(1)

    api_hash = getpass.getpass("Enter TG_API_HASH (hidden input): ").strip()
    if not api_hash:
        print("Error: TG_API_HASH is required.", file=sys.stderr)
        sys.exit(1)

    async with Client(
        name="krish_assistant_session_gen",
        api_id=int(raw_api_id),
        api_hash=api_hash,
        in_memory=True,
    ) as app:
        me = await app.get_me()
        session_string = await app.export_session_string()
        print("\nAuthorized Telegram Assistant:")
        print(f"  Account: {me.first_name} (@{me.username or 'no_username'}, id={me.id})")
        print("\nStore this value ONLY in Google Cloud Secret Manager as TG_ASSISTANT_SESSION:")
        print("-------------------------------------------------------------------------")
        print(session_string)
        print("-------------------------------------------------------------------------")
        print("Do NOT paste this string into frontend code, Git repositories, or public chats.")


if __name__ == "__main__":
    asyncio.run(main())

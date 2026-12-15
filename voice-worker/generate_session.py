"""
KRISH GROUP RANKING PRO — Local Assistant Session Generator (RUN ONCE LOCALLY)
Never commit or hardcode session strings. Store output in Secret Manager as krish-tg-assistant-session.
"""
import os
from pyrogram import Client


def main():
    api_id = int(os.environ.get("TG_API_ID") or input("Enter TG_API_ID: ").strip())
    api_hash = (os.environ.get("TG_API_HASH") or input("Enter TG_API_HASH: ").strip()).strip()
    with Client("krish_assistant_gen", api_id=api_id, api_hash=api_hash, in_memory=True) as app:
        session = app.export_session_string()
        print("\n=== COPY YOUR TG_ASSISTANT_SESSION SECRET VALUE ===")
        print(session)
        print("=====================================================\n")


if __name__ == "__main__":
    main()

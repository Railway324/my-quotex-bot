"""Helper to generate a cryptographically strong PYQUOTEX_API_TOKEN locally.

Usage:
  python3 pyquotex_service/generate_token.py

Never commit or paste the generated token into public chats or frontend code.
"""

import secrets

if __name__ == "__main__":
    print(secrets.token_urlsafe(32))

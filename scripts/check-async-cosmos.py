"""Verify the Python Function's async Cosmos client without printing records."""

import asyncio
import json
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / "Quiplashnn1c23"))

import function_app


async def main():
    try:
        await function_app.ensure_cosmos_client()
        counts = [
            count
            async for count in function_app.player_container.query_items(
                query="SELECT VALUE COUNT(1) FROM c",
            )
        ]
        print(json.dumps({"connected": True, "players": counts[0]}))
    finally:
        await function_app.quiplash_db.__aexit__(None, None, None)


if __name__ == "__main__":
    asyncio.run(main())

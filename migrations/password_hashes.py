"""Run with plan or apply; pause registration and login during application."""
import argparse
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.append(str(PROJECT_ROOT))
from Quiplashnn1c23.utils.passwords import hash_password, verify_password


def migrate(container):
    from azure.core import MatchConditions

    migrated = 0
    for player in container.query_items(
        query="SELECT * FROM c WHERE IS_DEFINED(c.password)",
        enable_cross_partition_query=True,
    ):
        password = player.pop("password")
        encoded = player.get("password_hash")
        if encoded and not verify_password(password, encoded):
            raise ValueError("Existing password hash conflicts with legacy credentials")
        player["password_hash"] = encoded or hash_password(password)
        container.replace_item(
            item=player["id"], body=player,
            etag=player["_etag"], match_condition=MatchConditions.IfNotModified,
        )
        migrated += 1
    return migrated


def main():
    from azure.cosmos import CosmosClient

    parser = argparse.ArgumentParser(description="Migrate legacy passwords without printing credentials")
    parser.add_argument("command", choices=("plan", "apply"))
    parser.add_argument("--database", required=True)
    parser.add_argument("--container", required=True)
    parser.add_argument("--backup-verified", action="store_true")
    args = parser.parse_args()
    if args.command == "apply" and not args.backup_verified:
        parser.error("apply requires --backup-verified")
    load_dotenv(PROJECT_ROOT / ".env")
    connection_string = os.environ.get("AZURE_COSMOS_DB_CONNECTION_STRING")
    if not connection_string:
        parser.error("Set AZURE_COSMOS_DB_CONNECTION_STRING in the environment or project root .env")
    with CosmosClient.from_connection_string(connection_string) as client:
        container = client.get_database_client(args.database).get_container_client(args.container)
        if args.command == "plan":
            count = next(iter(container.query_items(
                query="SELECT VALUE COUNT(1) FROM c WHERE IS_DEFINED(c.password)",
                enable_cross_partition_query=True,
            )))
            print(f"Accounts requiring migration: {count}")
        else:
            print(f"Accounts migrated: {migrate(container)}")


if __name__ == "__main__":
    main()

"""Copy player records into a normalized-username-partitioned container."""

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
SYSTEM_FIELDS = {"_rid", "_self", "_etag", "_attachments", "_ts"}
MIGRATION_ID = "normalized_usernames_v1"


def clean_player(player):
    return {key: value for key, value in player.items() if key not in SYSTEM_FIELDS}


def normalized_username(player):
    username = player.get("username")
    if not isinstance(username, str) or not username:
        raise ValueError(f"Player {player.get('id', '<unknown>')} has no valid username")
    return username.casefold()


def fingerprint(value):
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def prepare_players(source):
    players = [clean_player(item) for item in source.read_all_items()]
    players.sort(key=lambda item: item["id"])
    owners_by_username = {}
    duplicates = {}
    for player in players:
        username = normalized_username(player)
        owner = owners_by_username.setdefault(username, player["id"])
        if owner != player["id"]:
            duplicates.setdefault(username, [owner]).append(player["id"])
        player["normalized_username"] = username
    return players, duplicates


def read_checkpoint(path, source_fingerprint):
    if not path.exists():
        return None
    checkpoint = json.loads(path.read_text(encoding="utf-8"))
    if checkpoint.get("sourceFingerprint") != source_fingerprint:
        raise ValueError("Migration source changed after the checkpoint was written")
    return checkpoint.get("lastPlayerId")


def write_checkpoint(path, source_fingerprint, last_player_id):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_suffix(path.suffix + ".tmp")
    temporary_path.write_text(json.dumps({
        "sourceFingerprint": source_fingerprint,
        "lastPlayerId": last_player_id,
    }), encoding="utf-8")
    temporary_path.replace(path)


def create_target_container(database, target_name):
    from azure.cosmos import PartitionKey

    result = database.create_container_if_not_exists(
        id=target_name,
        partition_key=PartitionKey(path="/normalized_username"),
    )
    container = result[0] if isinstance(result, tuple) else result
    paths = container.read().get("partitionKey", {}).get("paths", [])
    if paths != ["/normalized_username"]:
        raise ValueError(f"Target container {target_name} has the wrong partition key")
    return container


def migrate_players(players, target, checkpoint_path, source_fingerprint, heartbeat=None):
    from azure.cosmos.exceptions import CosmosResourceExistsError

    last_player_id = read_checkpoint(checkpoint_path, source_fingerprint)
    migrated = 0
    for player in players:
        if last_player_id and player["id"] <= last_player_id:
            continue
        if heartbeat:
            heartbeat()
        try:
            target.create_item(player)
        except CosmosResourceExistsError:
            existing = target.read_item(
                item=player["id"], partition_key=player["normalized_username"]
            )
            if fingerprint(clean_player(existing)) != fingerprint(player):
                raise ValueError(
                    f"Target record {player['id']} differs from the source; migration stopped"
                )
        if heartbeat:
            heartbeat()
        write_checkpoint(checkpoint_path, source_fingerprint, player["id"])
        if heartbeat:
            heartbeat()
        last_player_id = player["id"]
        migrated += 1
    return migrated


def verify_target(players, target, heartbeat=None):
    target_players = []
    for item in target.read_all_items():
        if heartbeat:
            heartbeat()
        target_players.append(clean_player(item))
    for player in target_players:
        player["normalized_username"] = normalized_username(player)
    target_players.sort(key=lambda item: item["id"])
    if fingerprint(target_players) != fingerprint(players):
        raise ValueError("Target contents do not match the normalized source records")


def main():
    parser = argparse.ArgumentParser(
        description="Copy players into a normalized username partition without deleting the source"
    )
    parser.add_argument("command", choices=("status", "plan", "apply"))
    parser.add_argument("--environment", required=True,
                        choices=("local", "development", "staging", "production"))
    parser.add_argument("--database", required=True)
    parser.add_argument("--source", default="player")
    parser.add_argument("--target", default="player_normalized")
    parser.add_argument("--checkpoint", type=Path)
    parser.add_argument("--connection-variable", choices=(
        "AZURE_COSMOS_DB_CONNECTION_STRING",
        "AZURE_COSMOS_DB_CONNECTION_STRING_LOCAL",
        "AZURE_COSMOS_DB_CONNECTION_STRING_DEVELOPMENT",
        "AZURE_COSMOS_DB_CONNECTION_STRING_STAGING",
        "AZURE_COSMOS_DB_CONNECTION_STRING_PRODUCTION",
    ))
    parser.add_argument("--backup-verified", action="store_true")
    args = parser.parse_args()
    if args.source == args.target:
        parser.error("source and target containers must differ")
    if args.command == "apply" and not args.backup_verified:
        parser.error("apply requires --backup-verified")
    checkpoint_path = args.checkpoint or PROJECT_ROOT / ".migration-backups" / (
        f"{args.environment}_{args.database}_{args.target}_normalized_usernames.json"
    )

    load_dotenv(PROJECT_ROOT / ".env")
    connection_variable = args.connection_variable or (
        f"AZURE_COSMOS_DB_CONNECTION_STRING_{args.environment.upper()}"
    )
    connection_string = os.environ.get(connection_variable)
    if not connection_string:
        parser.error(f"Set {connection_variable} in the environment or project root .env")

    from azure.cosmos import CosmosClient

    with CosmosClient.from_connection_string(connection_string) as client:
        database = client.get_database_client(args.database)
        if args.command == "status":
            from migrations.lease import read_migration_status

            state = database.get_container_client("migration_state")
            print(json.dumps(read_migration_status(state, MIGRATION_ID)))
            return

        source = database.get_container_client(args.source)
        players, duplicates = prepare_players(source)
        if duplicates:
            print(json.dumps({"duplicatePlayerIds": list(duplicates.values())}))
            raise SystemExit("Resolve duplicate normalized usernames before applying this migration")
        source_fingerprint = fingerprint(players)
        print(json.dumps({
            "environment": args.environment,
            "source": args.source,
            "target": args.target,
            "players": len(players),
            "sourceSha256": source_fingerprint,
            "partitionKey": "/normalized_username",
            "sourcePreserved": True,
        }))
        if args.command == "plan":
            return
        from migrations.lease import create_state_container, migration_lease

        checksum = hashlib.sha256(
            Path(__file__).read_bytes() + Path(__file__).with_name("lease.py").read_bytes()
        ).hexdigest()
        state = create_state_container(database)
        inputs = {"environment": args.environment, "database": args.database,
                  "source": args.source, "target": args.target}
        with migration_lease(state, MIGRATION_ID, checksum, source_fingerprint, inputs) as lease:
            target = create_target_container(database, args.target)
            migrated = migrate_players(
                players, target, checkpoint_path, source_fingerprint, lease.renew
            )
            verify_target(players, target, lease.renew)
            print(json.dumps({"copiedOrVerified": migrated, "verified": True}))


if __name__ == "__main__":
    main()

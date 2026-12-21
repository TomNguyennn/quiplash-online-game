"""Copy room snapshots into a container partitioned by immutable room ID."""

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))
SYSTEM_FIELDS = {"_rid", "_self", "_etag", "_attachments", "_ts"}
MIGRATION_ID = "room_partition_v1"


def clean_room(room):
    return {key: value for key, value in room.items() if key not in SYSTEM_FIELDS}


def fingerprint(value):
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def room_id_for_code(code):
    digest = hashlib.sha256(f"quiplash:room:{code.upper()}".encode("utf-8")).hexdigest()
    return f"room-{digest}"


def prepare_rooms(source):
    rooms = [clean_room(item) for item in source.read_all_items()]
    rooms.sort(key=lambda item: item["id"])
    seen_room_ids = set()
    seen_codes = set()
    duplicates = []
    for room in rooms:
        code = room.get("code")
        if not isinstance(code, str) or not code:
            raise ValueError(f"Room {room.get('id', '<unknown>')} has no room code")
        code = code.upper()
        if not re.fullmatch(r"[A-HJ-NP-Z2-9]{6}", code):
            raise ValueError(f"Room {room.get('id', '<unknown>')} has an invalid room code")
        room["code"] = code
        room_id = room_id_for_code(code)
        room["roomId"] = room_id
        if room_id in seen_room_ids or code in seen_codes:
            duplicates.append(code)
        seen_room_ids.add(room_id)
        seen_codes.add(code)
    return rooms, duplicates


def read_checkpoint(path, source_fingerprint):
    if not path.exists():
        return None
    checkpoint = json.loads(path.read_text(encoding="utf-8"))
    if checkpoint.get("sourceFingerprint") != source_fingerprint:
        raise ValueError("Migration source changed after the checkpoint was written")
    return checkpoint.get("lastRoomId")


def write_checkpoint(path, source_fingerprint, last_room_id):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_suffix(path.suffix + ".tmp")
    temporary_path.write_text(json.dumps({
        "sourceFingerprint": source_fingerprint,
        "lastRoomId": last_room_id,
    }), encoding="utf-8")
    temporary_path.replace(path)


def create_target_container(database, target_name):
    from azure.cosmos import PartitionKey

    result = database.create_container_if_not_exists(
        id=target_name,
        partition_key=PartitionKey(path="/roomId"),
        default_ttl=-1,
    )
    container = result[0] if isinstance(result, tuple) else result
    properties = container.read()
    if properties.get("partitionKey", {}).get("paths", []) != ["/roomId"]:
        raise ValueError(f"Target container {target_name} has the wrong partition key")
    if properties.get("defaultTtl") != -1:
        raise ValueError(f"Target container {target_name} must use a -1 default TTL")
    return container


def copy_rooms(rooms, target, checkpoint_path, source_fingerprint, heartbeat=None):
    from azure.cosmos.exceptions import CosmosResourceExistsError

    last_room_id = read_checkpoint(checkpoint_path, source_fingerprint)
    copied = 0
    for room in rooms:
        if last_room_id and room["id"] <= last_room_id:
            continue
        if heartbeat:
            heartbeat()
        try:
            target.create_item(room)
        except CosmosResourceExistsError:
            existing = target.read_item(item=room["id"], partition_key=room["roomId"])
            if fingerprint(clean_room(existing)) != fingerprint(room):
                raise ValueError(f"Target room {room['code']} differs from source")
        if heartbeat:
            heartbeat()
        write_checkpoint(checkpoint_path, source_fingerprint, room["id"])
        if heartbeat:
            heartbeat()
        last_room_id = room["id"]
        copied += 1
    return copied


def verify_target(rooms, target, heartbeat=None):
    target_rooms = []
    for item in target.read_all_items():
        if heartbeat:
            heartbeat()
        target_rooms.append(clean_room(item))
    target_rooms.sort(key=lambda item: item["id"])
    if fingerprint(target_rooms) != fingerprint(rooms):
        raise ValueError("Target room contents differ from the source")


def main():
    parser = argparse.ArgumentParser(
        description="Copy room state to immutable roomId partitions without deleting the source"
    )
    parser.add_argument("command", choices=("status", "plan", "apply"))
    parser.add_argument("--environment", required=True,
                        choices=("local", "development", "staging", "production"))
    parser.add_argument("--database", required=True)
    parser.add_argument("--source", default="rooms")
    parser.add_argument("--target", default="rooms_by_id")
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
        f"{args.environment}_{args.database}_{args.target}_room_partition.json"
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

        rooms, duplicates = prepare_rooms(database.get_container_client(args.source))
        if duplicates:
            print(json.dumps({"duplicateRoomCodes": duplicates}))
            raise SystemExit("Resolve duplicate room identities before applying this migration")
        source_fingerprint = fingerprint(rooms)
        print(json.dumps({
            "environment": args.environment,
            "source": args.source,
            "target": args.target,
            "rooms": len(rooms),
            "sourceSha256": source_fingerprint,
            "partitionKey": "/roomId",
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
            copied = copy_rooms(
                rooms, target, checkpoint_path, source_fingerprint, lease.renew
            )
            verify_target(rooms, target, lease.renew)
            print(json.dumps({"copiedOrVerified": copied, "verified": True}))


if __name__ == "__main__":
    main()

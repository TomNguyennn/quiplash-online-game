"""Export a Cosmos database or restore it into a new shared-throughput database."""
import argparse
import hashlib
import json
import os
from pathlib import Path

from dotenv import load_dotenv

SYSTEM_FIELDS = {"_rid", "_self", "_etag", "_attachments", "_ts"}
CONTAINER_FIELDS = {
    "id", "partitionKey", "indexingPolicy", "uniqueKeyPolicy",
    "conflictResolutionPolicy", "defaultTtl", "analyticalStorageTtl",
    "computedProperties", "vectorEmbeddingPolicy", "fullTextPolicy",
}


def clean_item(item):
    return {key: value for key, value in item.items() if key not in SYSTEM_FIELDS}


def fingerprint(value):
    encoded = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def inventory(container):
    items = [clean_item(item) for item in container.read_all_items()]
    return sorted(items, key=lambda item: json.dumps(item, sort_keys=True))


def export_database(database, destination):
    snapshot = {"version": 1, "database": database.id, "containers": []}
    for properties in database.list_containers():
        container = database.get_container_client(properties["id"])
        definition = {key: value for key, value in properties.items() if key in CONTAINER_FIELDS}
        snapshot["containers"].append({"definition": definition, "items": inventory(container)})
    document = {"snapshot": snapshot, "sha256": fingerprint(snapshot)}
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("x", encoding="utf-8") as output:
        json.dump(document, output, ensure_ascii=False)
    load_snapshot(destination)
    print(json.dumps({"database": database.id, "containers": {
        entry["definition"]["id"]: len(entry["items"]) for entry in snapshot["containers"]
    }, "backup": str(destination)}))


def load_snapshot(path):
    document = json.loads(path.read_text(encoding="utf-8"))
    snapshot = document["snapshot"]
    if snapshot.get("version") != 1 or fingerprint(snapshot) != document["sha256"]:
        raise ValueError("Backup format or checksum is invalid")
    return snapshot


def restore_database(client, name, snapshot):
    from azure.cosmos import PartitionKey

    # Refuse existing databases: retries must never overwrite newer live data.
    database = client.create_database(id=name, offer_throughput=1000)
    for entry in snapshot["containers"]:
        definition = dict(entry["definition"])
        if definition.get("id") == "prompt":
            # Enable per-item TTL for operation markers while keeping normal prompts alive.
            definition["defaultTtl"] = -1
        partition = definition.pop("partitionKey")
        paths = partition["paths"]
        definition["partition_key"] = PartitionKey(
            path=paths if len(paths) > 1 else paths[0],
            kind=partition.get("kind", "Hash"), version=partition.get("version", 2),
        )
        names = {
            "indexingPolicy": "indexing_policy", "uniqueKeyPolicy": "unique_key_policy",
            "conflictResolutionPolicy": "conflict_resolution_policy", "defaultTtl": "default_ttl",
            "analyticalStorageTtl": "analytical_storage_ttl", "computedProperties": "computed_properties",
            "vectorEmbeddingPolicy": "vector_embedding_policy", "fullTextPolicy": "full_text_policy",
        }
        arguments = {names.get(key, key): value for key, value in definition.items()}
        container = database.create_container(**arguments)
        for item in entry["items"]:
            container.create_item(item)
        if fingerprint(inventory(container)) != fingerprint(entry["items"]):
            raise ValueError("Restored data differs from the backup; keep application writes disabled")
    if not any(entry["definition"]["id"] == "sessions" for entry in snapshot["containers"]):
        database.create_container(id="sessions", partition_key=PartitionKey(path="/id"), default_ttl=-1)
    print("Shared database restored and document contents verified. No source data was deleted.")


def main():
    from azure.cosmos import CosmosClient

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["export", "verify", "restore"])
    parser.add_argument("--database", default="quiplash")
    parser.add_argument("--backup", type=Path, required=True)
    parser.add_argument("--writes-paused", action="store_true")
    args = parser.parse_args()
    if args.command == "verify":
        load_snapshot(args.backup)
        print("Backup checksum verified.")
        return
    if not args.writes_paused:
        parser.error("Pause all application writes and supply --writes-paused")
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
    with CosmosClient.from_connection_string(os.environ["AZURE_COSMOS_DB_CONNECTION_STRING"]) as client:
        if args.command == "export":
            export_database(client.get_database_client(args.database), args.backup)
        else:
            restore_database(client, args.database, load_snapshot(args.backup))


if __name__ == "__main__":
    main()

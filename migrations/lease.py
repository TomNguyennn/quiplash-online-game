"""Cosmos-backed lease for exclusive database migrations."""

import time
import uuid
from contextlib import contextmanager


LEASE_SECONDS = 300
RENEWAL_INTERVAL_SECONDS = 60
MAX_ATTEMPTS = 8


def create_state_container(database):
    from azure.cosmos import PartitionKey

    result = database.create_container_if_not_exists(
        id="migration_state",
        partition_key=PartitionKey(path="/id"),
        default_ttl=-1,
    )
    container = result[0] if isinstance(result, tuple) else result
    if container.read().get("partitionKey", {}).get("paths", []) != ["/id"]:
        raise ValueError("migration_state must be partitioned by /id")
    return container


def read_migration_status(container, migration_id):
    from azure.cosmos.exceptions import CosmosResourceNotFoundError

    document_id = f"lock:{migration_id}"
    try:
        document = container.read_item(item=document_id, partition_key=document_id)
    except CosmosResourceNotFoundError:
        return {"migrationId": migration_id, "status": "not_started"}
    status = document.get("status", "unknown")
    expires_at = document.get("leaseExpiresAt", 0)
    if status == "running" and expires_at <= int(time.time()):
        status = "interrupted"
    return {
        "migrationId": migration_id,
        "status": status,
        "leaseExpiresAt": expires_at,
        "checksum": document.get("checksum"),
        **({"sourceFingerprint": document["sourceFingerprint"]}
           if document.get("sourceFingerprint") else {}),
        **({"inputs": document["inputs"]} if document.get("inputs") else {}),
    }


class CosmosMigrationLease:
    def __init__(self, container, migration_id, checksum, source_fingerprint=None, inputs=None):
        self.container = container
        self.migration_id = migration_id
        self.checksum = checksum
        self.source_fingerprint = source_fingerprint
        self.inputs = inputs
        self.document_id = f"lock:{migration_id}"
        self.owner = str(uuid.uuid4())
        self.last_renewed_at = 0

    def acquire(self):
        from azure.cosmos.exceptions import CosmosHttpResponseError, CosmosResourceExistsError, CosmosResourceNotFoundError

        for _ in range(MAX_ATTEMPTS):
            try:
                document = self.container.read_item(
                    item=self.document_id, partition_key=self.document_id
                )
            except CosmosResourceNotFoundError:
                try:
                    self.container.create_item({
                        "id": self.document_id,
                        "migrationId": self.migration_id,
                        "owner": self.owner,
                        "leaseExpiresAt": int(time.time()) + LEASE_SECONDS,
                        "checksum": self.checksum,
                        "sourceFingerprint": self.source_fingerprint,
                        "inputs": self.inputs,
                        "status": "running",
                    })
                    self.last_renewed_at = int(time.time())
                    return
                except CosmosResourceExistsError:
                    continue
            if document.get("checksum") not in (None, self.checksum):
                raise ValueError(
                    "Migration code changed after this version acquired a lock; create a new migration version"
                )
            if document.get("sourceFingerprint") not in (None, self.source_fingerprint):
                raise ValueError("Migration source changed after this version acquired a lock")
            if document.get("inputs") not in (None, self.inputs):
                raise ValueError("Migration target or environment changed after this version acquired a lock")
            if document.get("owner") and document.get("leaseExpiresAt", 0) > int(time.time()):
                raise RuntimeError(f"Migration {self.migration_id} is already running")
            document.update({
                "owner": self.owner,
                "leaseExpiresAt": int(time.time()) + LEASE_SECONDS,
                "checksum": self.checksum,
                "sourceFingerprint": self.source_fingerprint,
                "inputs": self.inputs,
                "status": "running",
            })
            try:
                self._replace(document)
                self.last_renewed_at = int(time.time())
                return
            except CosmosHttpResponseError as error:
                if error.status_code != 412:
                    raise
        raise RuntimeError(f"Could not acquire migration lease {self.migration_id}")

    def renew(self):
        from azure.cosmos.exceptions import CosmosHttpResponseError

        current_time = int(time.time())
        document = self._read_owned_document()
        if current_time - self.last_renewed_at < RENEWAL_INTERVAL_SECONDS:
            return
        document["leaseExpiresAt"] = current_time + LEASE_SECONDS
        try:
            self._replace(document)
        except CosmosHttpResponseError as error:
            if error.status_code == 412:
                raise RuntimeError("Migration lease was changed by another process") from error
            raise
        self.last_renewed_at = current_time

    def release(self, status="interrupted"):
        from azure.cosmos.exceptions import CosmosHttpResponseError

        try:
            document = self._read_owned_document()
        except RuntimeError:
            return
        document["owner"] = ""
        document["leaseExpiresAt"] = 0
        document["status"] = status
        try:
            self._replace(document)
        except CosmosHttpResponseError as error:
            if error.status_code != 412:
                raise

    def _read_owned_document(self):
        document = self.container.read_item(
            item=self.document_id, partition_key=self.document_id
        )
        if document.get("owner") != self.owner:
            raise RuntimeError("Migration lease is no longer owned by this process")
        if document.get("leaseExpiresAt", 0) <= int(time.time()):
            raise RuntimeError("Migration lease expired; refusing further writes")
        return document

    def _replace(self, document):
        from azure.core import MatchConditions

        self.container.replace_item(
            item=self.document_id,
            body=document,
            etag=document["_etag"],
            match_condition=MatchConditions.IfNotModified,
        )


@contextmanager
def migration_lease(container, migration_id, checksum, source_fingerprint=None, inputs=None):
    lease = CosmosMigrationLease(container, migration_id, checksum, source_fingerprint, inputs)
    lease.acquire()
    try:
        yield lease
    except BaseException:
        lease.release()
        raise
    else:
        lease.release(status="complete")

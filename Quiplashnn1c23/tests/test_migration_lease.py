import unittest

from azure.cosmos.exceptions import CosmosResourceNotFoundError

from migrations.lease import CosmosMigrationLease, read_migration_status


class FakeLeaseContainer:
    def __init__(self):
        self.documents = {}

    def read_item(self, item, partition_key):
        if item != partition_key or item not in self.documents:
            raise CosmosResourceNotFoundError(status_code=404, message="missing")
        return dict(self.documents[item])

    def create_item(self, document):
        if document["id"] in self.documents:
            from azure.cosmos.exceptions import CosmosResourceExistsError

            raise CosmosResourceExistsError(status_code=409, message="exists")
        saved = dict(document)
        saved["_etag"] = "1"
        self.documents[saved["id"]] = saved

    def replace_item(self, item, body, etag, match_condition):
        current = self.documents[item]
        if current["_etag"] != etag:
            from azure.cosmos.exceptions import CosmosHttpResponseError

            raise CosmosHttpResponseError(status_code=412, message="conflict")
        saved = dict(body)
        saved["_etag"] = str(int(etag) + 1)
        self.documents[item] = saved


class MigrationLeaseTests(unittest.TestCase):
    def setUp(self):
        self.container = FakeLeaseContainer()

    def test_exclusive_lease_blocks_another_live_migration(self):
        first = CosmosMigrationLease(self.container, "players_v1", "abc")
        first.acquire()
        second = CosmosMigrationLease(self.container, "players_v1", "abc")

        with self.assertRaisesRegex(RuntimeError, "already running"):
            second.acquire()

    def test_lease_renews_and_records_completion(self):
        lease = CosmosMigrationLease(self.container, "rooms_v1", "def")
        lease.acquire()
        lease.renew()
        lease.release(status="complete")

        self.assertEqual(
            {"migrationId": "rooms_v1", "status": "complete", "leaseExpiresAt": 0,
             "checksum": "def"},
            read_migration_status(self.container, "rooms_v1"),
        )

    def test_rejects_a_changed_checksum_for_an_existing_version(self):
        CosmosMigrationLease(self.container, "players_v1", "original").acquire()
        document_id = "lock:players_v1"
        self.container.documents[document_id]["leaseExpiresAt"] = 0
        changed = CosmosMigrationLease(self.container, "players_v1", "changed")

        with self.assertRaisesRegex(ValueError, "create a new migration version"):
            changed.acquire()

    def test_rejects_a_changed_source_for_an_existing_version(self):
        CosmosMigrationLease(self.container, "players_v1", "abc", "source-a").acquire()
        self.container.documents["lock:players_v1"]["leaseExpiresAt"] = 0

        with self.assertRaisesRegex(ValueError, "source changed"):
            CosmosMigrationLease(self.container, "players_v1", "abc", "source-b").acquire()

    def test_status_includes_the_source_fingerprint(self):
        CosmosMigrationLease(self.container, "rooms_v1", "def", "source-snapshot",
                             {"target": "rooms_by_id"}).acquire()
        status = read_migration_status(self.container, "rooms_v1")

        self.assertEqual("source-snapshot", status["sourceFingerprint"])
        self.assertEqual({"target": "rooms_by_id"}, status["inputs"])

    def test_rejects_a_changed_target_for_an_existing_version(self):
        CosmosMigrationLease(self.container, "rooms_v1", "def", "source",
                             {"target": "rooms_by_id"}).acquire()
        self.container.documents["lock:rooms_v1"]["leaseExpiresAt"] = 0

        with self.assertRaisesRegex(ValueError, "target or environment changed"):
            CosmosMigrationLease(self.container, "rooms_v1", "def", "source",
                                 {"target": "rooms_by_code"}).acquire()

    def test_status_reports_a_migration_that_has_not_started(self):
        self.assertEqual(
            {"migrationId": "rooms_v1", "status": "not_started"},
            read_migration_status(self.container, "rooms_v1"),
        )

    def test_status_reports_an_expired_running_lease_as_interrupted(self):
        lease = CosmosMigrationLease(self.container, "rooms_v1", "def")
        lease.acquire()
        document_id = "lock:rooms_v1"
        self.container.documents[document_id]["leaseExpiresAt"] = 0

        self.assertEqual(
            {"migrationId": "rooms_v1", "status": "interrupted", "leaseExpiresAt": 0,
             "checksum": "def"},
            read_migration_status(self.container, "rooms_v1"),
        )


if __name__ == "__main__":
    unittest.main()

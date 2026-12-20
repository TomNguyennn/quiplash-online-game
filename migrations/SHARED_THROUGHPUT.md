# Move quiplash to shared throughput

Target: database `quiplash` with manual shared throughput of 1,000 RU/s. Keep the `player` and `prompt` partition keys; set the prompt container default TTL to `-1` so 24-hour per-item operation markers expire while prompt documents without an item TTL remain non-expiring. Add `sessions` partitioned by `/id`, with TTL enabled. Containers receive no dedicated throughput allocation.

## Status and constraints

The tooling is implemented; the live database has not been migrated. Four focused tests cover checksum rejection, metadata removal, database-only throughput provisioning, and refusal to overwrite an existing database.

The existing allocation is 800 RU/s and the account limit is 1,000 RU/s. A parallel 1,000 RU/s database would exceed that limit. Maintaining this cap requires an offline export followed by an explicitly approved database replacement. Existing dedicated containers cannot be converted in place. No script in this migration deletes a database.

Free-tier eligibility has not been verified: Azure CLI is not signed in. Shared throughput does not itself enable free tier. Region count, storage, and other account resources also affect billing.

## Cutover procedure

1. Pause **all writes**, including the game server, Azure Function callers, test scripts, and background jobs. Keep writers paused through verification. An export while writes continue is not a consistent backup.
2. Export to a new file in the ignored backup directory:

   ```powershell
   .venv/Scripts/python.exe migrations/shared_throughput.py export --database quiplash --backup .migration-backups/quiplash-before-shared.json --writes-paused
   .venv/Scripts/python.exe migrations/shared_throughput.py verify --backup .migration-backups/quiplash-before-shared.json
   ```

   Export refuses to overwrite an existing file. Use a new filename for another snapshot. Store a second protected copy outside the workspace before deleting any cloud data. Backups contain password hashes and must not be committed or shared publicly.

3. Review exported container counts and verify the snapshot has every expected container. Retain the backup and a recovery path. Explicitly approve deletion of **only database `quiplash` in the configured account**. This is a destructive cloud operation, not part of export or restore.
4. Once that database has been removed, restore:

   ```powershell
   .venv/Scripts/python.exe migrations/shared_throughput.py restore --database quiplash --backup .migration-backups/quiplash-before-shared.json --writes-paused
   ```

   Restore creates a new database with 1,000 RU/s, recreates container definitions without dedicated offers, sets `prompt.defaultTtl` to `-1`, copies documents, compares full document fingerprints, and creates sessions if absent. Existing database names are rejected rather than overwritten. Cosmos-managed metadata is regenerated; application IDs and fields are preserved. Prompt records have no item TTL, so they remain non-expiring; only operation markers set a one-day TTL.

5. Verify in Azure that the database owns the 1,000 RU/s offer and the containers share it. Confirm player/prompt counts, login, prompt reads, and session creation. Deploy the updated Function identity response as required by the session integration. Resume writers only after all checks pass.

## Failure recovery

If restoration fails, keep writers paused and preserve the backup. The script deliberately refuses to resume against a partly restored database, to avoid overwriting newer data. Inspect the failure; removal of a partial target and a fresh restore require explicit approval. Do not delete the verified backup. Reverting to dedicated capacity would require recreating the original storage layout from that same backup.

## Limits

The export loads each container into memory and is intended for this small assignment database. It exports application documents and container definitions, not account IAM, stored procedures, triggers, UDFs, change-feed checkpoints, or account configuration. Review these before cutover if they are in use. TTL timestamps are regenerated during restore; the current player and prompt documents are expected to be non-expiring. The live migration has not yet been exercised against Azure.

# Todoist Task Backend (Fork Prototype)

This branch adds a self-contained, dependency-free Todoist task backend module under `packages/core/src/todoist/` so Mindwtr can sync with an opinionated GTD Todoist setup.

Existing core exports (`packages/core/src/index.ts`, `index-exports.baseline.json`, and `SyncBackend` unions) are intentionally untouched in this initial pass so upstream tests remain unaffected until the UI settings flow is wired up.

## Opinionated GTD Mapping

| Mindwtr concept | Todoist representation | Notes |
| --- | --- | --- |
| `inbox` | Inbox project **or** `Needs Processing` label | Configurable via `defaultInboxUnlabeled` and `statusLabels.needsProcessing`. |
| `next` | `Next Actions` label | Default fallback for unlabeled tasks outside the Inbox. |
| `waiting` | `WAITING` label | Customizable via `statusLabels.waiting`. |
| `someday` | `Backlog` label | Customizable via `statusLabels.someday`. |
| `reference` | `Reference` label | Customizable via `statusLabels.reference`. |
| `done` / `archived` | Completed in Todoist | Missing previously-linked active tasks are marked `done` locally. |
| Priority `urgent` / `high` / `medium` / `low` | Todoist priority `4` / `3` / `2` / `1` | Todoist API priority `4` corresponds to `p1` in the UI. |
| `contexts` | Labels prefixed with `@` | Configurable via `contextLabelPrefix`. |
| `tags` | All other labels | Status and context labels are stripped before storing in `tags`. |
| `dueDate` | `due_date` / `due_datetime` | ISO strings with `T` map to `due_datetime`. |
| `startTime` | `mindwtr:start=<value>` line in task description | Stripped into `startTime` on pull and appended on push. |
| `Project` / `Section` | Todoist project (excluding Inbox) / section | Linked via persisted ID mappings in `TodoistSyncState`. |

## Module Layout

- `packages/core/src/todoist/types.ts` — Core DTOs, configuration schema, and sync state types.
- `packages/core/src/todoist/client.ts` — `fetch`-based Todoist REST v2 client with auth error handling and exponential backoff on `429` / `5xx`.
- `packages/core/src/todoist/mapper.ts` — Bidirectional mapping helpers and default GTD config (`DEFAULT_TODOIST_STATUS_LABELS`).
- `packages/core/src/todoist/sync-adapter.ts` — `TodoistSyncAdapter` supporting pull/push reconciliation, fingerprint-based local change detection, and `dryRun` mode.
- `packages/core/src/todoist/todoist.test.ts` — Unit tests using `bun:test`.

## Running Tests Locally

```bash
bun test packages/core/src/todoist/todoist.test.ts
```

## Next Steps to Wire Into Mindwtr UI

1. Add `'todoist'` to `SyncBackend` in `packages/core/src/sync-service-utils.ts` and `packages/core/src/sync-backend-io.ts`.
2. Export `./todoist` from `packages/core/src/index.ts` and update `packages/core/src/index-exports.baseline.json`.
3. Store the user's Todoist API token in the platform keychain / secure storage (never inside plaintext sync JSON files) and store `TodoistSyncState` alongside sync metadata.
4. Add a Todoist settings section in desktop/mobile allowing users to enter their token, customize `statusLabels`, and run a `dryRun` preview before enabling live writes.

# KV store example

A small durable key-value server and a journaling client, both unmodified
Node.js programs running under Groundhog.

- `server.js` keeps an in-memory map backed by an append-only log. A `SET` is
  acknowledged with `OK` after the record is written and (normally) fsynced.
- `client.js` records every acknowledged value in its own fsynced journal and
  re-verifies the latest values after a reconnect, asserting that an
  acknowledged write is still readable.
- The server has a seeded bug: when `buggify("ack-before-fsync")` fires it
  acknowledges without fsyncing, so a crash can drop an acknowledged write.

Run it from the repository root:

```sh
npm run build
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seeds 10
```

A failing seed prints the check that failed and the trace path. Replay and
shrink it with:

```sh
node packages/cli/bin/groundhog.js replay .groundhog/traces/kv-store-<seed>.jsonl
node packages/cli/bin/groundhog.js shrink .groundhog/traces/kv-store-<seed>.jsonl
node packages/cli/bin/groundhog.js view   .groundhog/traces/kv-store-<seed>.jsonl
```

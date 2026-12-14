# Groundhog

Deterministic simulation testing for Node.js applications.

Groundhog runs your Node app inside a virtual world - virtual clock, seeded
randomness, simulated TCP network and disk, injected faults - so a whole run is
a pure function of a scenario and a seed. When something breaks, Groundhog
shrinks the failure to a minimal, replayable reproduction.

```bash
npm install
npm run build

# explore 20 seeds of the example app
node packages/cli/bin/groundhog.js run --scenario examples/kv-store/scenario.json --seeds 20

# replay and shrink the first failure
node packages/cli/bin/groundhog.js replay .groundhog/traces/<trace>.jsonl
node packages/cli/bin/groundhog.js shrink .groundhog/traces/<trace>.jsonl

# open the timeline viewer
node packages/cli/bin/groundhog.js view .groundhog/traces/<trace>.jsonl
```

Status: MVP. See `docs/prior-art.md`, `docs/architecture.md` and the OpenSpec
change `add-groundhog-mvp` in `openspec/`.

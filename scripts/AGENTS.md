# scripts

## Purpose

The offline pipeline. It crawls the Hugging Face Hub, parses the cards,
assembles the dataset, computes the download statistics and publishes the result
to the store the API reads from.

It runs on the author's own server on a schedule. It never runs inside a
request.

## Ownership

- `crawl.ts` - discover Heretic models on the Hub, fetch the READMEs that
  changed, write `data/raw.json` and the per-repo card cache
- `build-dataset.ts` - turn `data/raw.json` into `data/snapshot.json` and the
  published dataset objects in `dist/`
- `build-stats.ts` - compute the global download statistics into
  `dist/stats.json`. It publishes two scopes: the reach (every model the
  tag-and-name index found) and the indexed artifacts the directory published
- `publish.ts` - upload the dataset objects to the configured store
- `refresh-server.mjs` - the self-hosted refresh: preflight the token with
  retries, fall back to an anonymous crawl when it is dead, skip an unchanged
  build, build into staging and swap the published symlink
- `refresh-cron.sh` - the single scheduled entry point: reads the token and
  takes the lock for both cron and the systemd timer
- `publish-local.mjs` - switch `data/current` to a finished build and keep one
  rollback
- `make-sample.mjs` - cut a committed sample dataset out of a directory
  snapshot, for the gate that checks the dataset invariants. Everything the
  sample publishes is re-derived from the slice
- `lib/dataset-rows.ts` - the conversion from a directory snapshot into the
  published API rows and the facets
- `lib/creators.ts` - the creator rows. Their numbers come from the discovery,
  not from the published artifacts, so a creator is counted for everything they
  generated
- `lib/pool.ts` - bounded-concurrency mapping that preserves input order
- `lib/incremental.ts` - the card cache decision: fetch, reuse or re-parse
- `lib/discovery.ts` - refuse an empty discovery before it can overwrite a
  good `raw.json`
- `lib/hf-auth.ts` - the authenticated Hub endpoint and the token-versus-
  anonymous decision made before a crawl starts
- `lib/publish-local.ts` - the atomic symlink switch and version pruning
- `lib/refresh-state.ts` - the source signature that decides whether a rebuild
  is needed
- `verify/` - the verification harness and the acceptance gates

## Local Contracts

### The crawl is polite and incremental

- Two discovery passes run in parallel: `filter=heretic` for the tag and
  `search=heretic` for the name. The tagged pass wins on a duplicate
- Every Hub request is bounded by a timeout and retried with backoff. A 429 or
  a 5xx is retried; a 404, 401 or 403 is not
- A listing that gets 401, 403, 404 or a non-list answer fails the crawl. Those
  are not "zero models": treating them as empty is what lets an expired token
  leave the API on month-old data
- Discovery that finds no models fails before `raw.json` is written, so the
  last good raw file survives a bad run
- A missing or rejected token warns and crawls anonymously instead of aborting.
  A warm refresh mostly reuses cached cards, and the coverage guard still
  refuses to publish a dataset that shrank. Serving frozen data because a
  credential lapsed is the worse failure
- A repo whose `sha` has not changed reuses its cached parse. Only changed or
  new READMEs are fetched
- A parser change bumps `PARSER_VERSION` and the cached markdown is re-parsed
  locally, with no network round trip
- Concurrency is bounded and configurable. The default is gentle
- A repo whose README cannot be fetched keeps its previous cache entry. A
  transient failure must not turn an indexed repo into a missing one

### The build never publishes a broken dataset

- The build refuses to write a snapshot with no origins or no recipes. An empty
  index is a failure, not a result
- The build is deterministic. The same input produces the same bytes, so a
  refresh that changed nothing publishes nothing. The timestamp comes from the
  crawl, never from the clock, and the published ordering never depends on the
  runtime's locale
- The dataset objects are written into a staging directory and made visible by
  one symlink switch. A reader never sees a mix of two builds, and the previous
  version stays available as a rollback
- A run whose raw crawl and source are byte-identical to the last build skips
  the build entirely
- `build-stats` refuses to publish a measurement when the artifact list is
  missing or empty
- The build refuses to publish a dataset that lost more than 5% of its
  artifacts. A crawl that hit a rate limit reads fewer cards, so fewer
  artifacts can be classified, and the download totals would quietly drop.
  `--force` overrides it

### Publishing is content addressed

- An object whose bytes did not change is not re-uploaded
- Publishing is idempotent. Running it twice changes nothing the second time
- The state is kept per bucket, so publishing to one bucket never cancels a
  publish to another
- Without a bucket the script does nothing and says so: the dataset is already
  in `dist/`, which is where the Node server reads it from
- Credentials come from the environment at publish time only. Nothing secret
  reaches the repository, the dataset or the API

### The statistics lead with the reach

- The global totals are the reach: every model the tag-and-name index found.
  It is the same arithmetic the live counter uses, and the two agree to the
  unit
- The indexed scope is published beside it. A client that wants the classified
  subset reads `indexed`
- A creator's numbers are their reach, for the same reason. A prolific
  re-uploader generates far more traffic than the directory can classify

### The pipeline shares the core

- The pipeline imports the parser, the classifier, the scorer and the live
  statistics core from `src/core`. It does not reimplement them
- The pipeline is the only place that reads and writes the filesystem outside
  `test/`

## Work Guidance

- A new pipeline step is a new script with its own entry point and its own
  `package.json` script. Do not grow one script into a switchboard
- Keep the Hub client in `lib/hf.ts`. A second place that knows how to talk to
  the Hub is a second place that forgets the timeout
- The crawl is the slowest step. When it is slow, look for an unnecessary
  README fetch before looking for a slower machine

## Verification

- `npm run test:unit` covers the pipeline helpers that hold logic: the card
  cache decision, the bounded pool and the conversion into the published rows
- `npm run crawl -- --limit 20` against the live Hub is the smoke test for the
  crawl
- `npm run build:dataset` against a committed `data/raw.json` proves the build
- `npm run gates:dataset` proves the published dataset satisfies its invariants

## Child DOX Index

- `scripts/verify/AGENTS.md` - the verification harness and the acceptance gates

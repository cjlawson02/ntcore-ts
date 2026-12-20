# Performance

How fast `@ntcore-ts/client` and `@ntcore-ts/react` can process NetworkTables updates, and how CI catches regressions.

Typical FRC traffic is tens to low thousands of topic updates per second. The numbers below are far above that. The bottleneck in a match is the network and the NT server, not this library.

## Headline numbers

Measured with `npm run bench` on an Apple M1 Pro, Node 24. React benches run in jsdom (`flushSync` commit), not a full browser layout/paint.

| Workload                               |                          Rate |   Mean |
| -------------------------------------- | ----------------------------: | -----: |
| Client, 1 message / frame              |                       2.63M/s | 0.4 µs |
| Client, 10 messages / frame            |  1.01M frames/s (10.1M msg/s) | 1.1 µs |
| Client, 100 messages / frame           |   143k frames/s (14.3M msg/s) | 7.1 µs |
| Client, 100 frames through `onMessage` | 16.1k batches/s (1.61M msg/s) |  63 µs |
| React `useTopic` (100 updates)         |                         980/s | 1.0 ms |
| React `usePrefixTopic` (100 updates)   |                         950/s | 1.1 ms |
| React 50-hook dashboard (batched)      |                        4.5k/s | 240 µs |
| React 50-hook dashboard (unbatched)    |                         800/s | 1.3 ms |

Decode of a double is about 0.4 µs. Applying it through `useTopic` is about 10 µs per update. Batching 50 hook updates into one React commit stays under 250 µs mean.

**Client value path** (Apple M1 Pro, Node 26)

| Workload                                         |                          Rate |    Mean |
| ------------------------------------------------ | ----------------------------: | ------: |
| 1,000 boolean updates through `onTopicUpdate`    | 2.34k batches/s (2.34M upd/s) | 0.44 ms |
| 1,000 string updates through `onTopicUpdate`     | 2.35k batches/s (2.35M upd/s) | 0.43 ms |
| 1,000 `double[]` updates through `onTopicUpdate` | 1.94k batches/s (1.94M upd/s) | 0.52 ms |
| 1,000 JSON updates through `onTopicUpdate`       | 1.09k batches/s (1.09M upd/s) | 0.92 ms |
| 5 announce frames, 50 pending publishes each     | 2.23k batches/s (558k pubs/s) | 0.48 ms |

Once a message is decoded, applying its value to a topic (lookup, validation, update) takes about 0.4–0.9 µs depending on the type.

## What is measured

**Client** (`packages/client/src/lib/socket/*.bench.ts`)

- Hot path: `handleBinaryFrame` — msgpack decode, lightweight binary shape check, `onTopicUpdate` callback.
- `onMessage`: 100 binary frames through the WebSocket message handler.

**Client value path** (`packages/client/src/lib/pubsub/pubsub.bench.ts`)

- `PubSubClient.onTopicUpdate` into real topics: topic lookup, value validation and `updateValue`, for boolean, string, `double[]` and JSON values (JSON values go to a `NetworkTablesJsonTopic`).
- One announce text frame settling 50 pending `publish()` calls, as at startup or on reconnect when many topics publish at once.

**React** (`packages/react/src/lib/hooks.bench.tsx`)

- Subscribe callback → `setState` → React commit in jsdom.
- Values change every iteration so React cannot skip the render.
- The client is mocked; this is hook + render cost only.

Not included: real TCP/WebSocket, NT server time, struct/protobuf decode, browser layout and paint.

## Running locally

```bash
npm run bench
```

Package-only:

```bash
npm run bench -w @ntcore-ts/client
npm run bench -w @ntcore-ts/react
```

## CI regression checks

Every push to `main` and every pull request runs [`.github/workflows/bench.yml`](https://github.com/cjlawson02/ntcore-ts/blob/main/.github/workflows/bench.yml) under [CodSpeed](https://codspeed.io/cjlawson02/ntcore-ts).

- Benchmarks run in CodSpeed's CPU simulation mode, which counts simulated CPU cycles instead of wall-clock time, so results are stable on shared GitHub runners.
- CodSpeed comments on each pull request with the change against `main` and reports a status check that flags regressions above the configured threshold.
- Pushes to `main` record the baseline and history shown on the CodSpeed dashboard.

Simulation runs V8 without its optimizing compilers and with a fixed GC schedule, so it tracks how much work each path does rather than optimized-JIT or GC behaviour. It also measures **a single call** of each bench after warmup, so a bench whose call does very little work (one React commit, for example) picks up whatever one-off work lands in that call and can swing by around 20% between otherwise identical runs. Keep each bench call to roughly a millisecond or more of work, for example by looping 100 updates, as the React hook benches do. Absolute numbers will not match the M1 Pro table above. The plugin does nothing outside CodSpeed's CI, so `npm run bench` locally is unchanged.

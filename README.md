# ImpactLens

Which Angular reads still depend on a changed Express response? Follow a field from its old response through the current service, subscription and template.

**Developer preview · Node 24 · pnpm 11.25.0 · Git**  
[Interactive example](https://ansh-jain-0210.github.io/impactlens/) · [Schemas](schemas/) · [Verification and limits](IMPLEMENTATION_STATUS.md)

The explorer includes breaking, repaired and RxJS examples. Select a finding for a source trace or open a local JSON report directly in your browser.

## Try it locally

```sh
git clone https://github.com/ANSH-JAIN-0210/impactlens.git
cd impactlens
pnpm install --frozen-lockfile
pnpm demo
pnpm pack
```

Install the resulting archive with `pnpm add -g ./ansh-jain-impactlens-0.1.0.tgz` or run `node dist/cli.js` directly. For an SDK consumer install the tarball in the consuming project. No npm release is required.

The demo creates a disposable Git history. From the printed directory, run the installed CLI.

```sh
impactlens analyze --base base --head breaking --format html --out impact.html
impactlens analyze --base base --head repair
impactlens consumers --method GET --route '/api/subscriptions/:id' --field plan
impactlens plan --method GET --route '/api/subscriptions/:id' --remove plan
impactlens graph --format json
```

The first comparison should exit 1 with two terminal reads, the second 0. For your repository use `impactlens init` at the root and edit [the configuration](schemas/config.json). Use `--base HEAD --working-tree` for local edits. For PRs fetch history and pass the result of `git merge-base origin/main HEAD` as base. Missing history fails the run. Use `--fail-on none` to keep findings informational. Add `--semantic` for compatible replacement suggestions.

```js
import { analyze } from '@ansh-jain/impactlens'
console.log(analyze({base:'HEAD',workingTree:true}).findings)
```

For a separate Angular repository, add a client entry such as `{"id":"ui","root":"src","revision":"<full 40-character commit SHA>"}`. Supply `--consumer-root ui=/absolute/path/to/repository` at launch or `consumerRoots: {ui: "/absolute/path/to/repository"}` in the SDK. A revision of `working-tree` explicitly selects local edits. The report records the external digest and revision. The configuration cannot grant filesystem access by itself.

For MCP launch from the configured repository with `{"mcpServers":{"impactlens":{"command":"impactlens","args":["mcp"]}}}`. Only read-only calls are exposed. For CI see [the composite action](action.yml) and [a pinned consumer workflow](docs/consumer.yml). Use a trusted pinned revision and read-only checkout with full history. Never build the analyzer from the scanned change.

## RxJS

ImpactLens follows chained service and component projections through `map`, `pluck`, `filter`, `shareReplay` and other value-preserving operators. It can follow direct inner streams in `switchMap`, `concatMap`, `mergeMap` and `exhaustMap`. Named joins and tuple destructuring preserve each source separately. An unlabeled merge receives possible confidence. Unsupported transforms such as `scan` and computed helper calls produce diagnostics.

```ts
vm$ = this.service.getOne().pipe(
  map(response => response.data),
  map(({user}) => ({account: user})),
  shareReplay(1)
)
```

In `@if (vm$ | async; as vm) { {{vm.account.name}} }`, the trace points to `data.user.name` and includes each operator's source range. See the [report schema](schemas/reportSchema.json) and [RxJS tests](rxjs.test.mjs).

## Operation and privacy

See the [dependency inventory](DEPENDENCIES.md) for declared licenses.

Use `--format text|json|md|html` and a new path for `--out`. Exit 0 completes, 1 trips a gate, 2 flags invalid input and 3 indicates an operational failure or incomplete run. Inspect diagnostics before relying on a clean result. Output may contain source metadata. Keep reports private by default.

Optional `impactlens model prepare` downloads Xenova/all-MiniLM-L6-v2 (Apache-2.0) revision 751bff37182d3f1213fa05d7196b954e230abad9, quantized ONNX, mean pooled, normalized, 384 dimensions. Use `--model-dir` with trusted offline files. Without weights ranking stays lexical. No telemetry. Use `--no-cache` or `impactlens cache clear` for parsed data. Remove with `pnpm remove -g @ansh-jain/impactlens`. Shared weights remain under ~/.cache/engineering-tools.

Run `pnpm check`, `pnpm lint`, `pnpm test`, `pnpm test:pack` and `pnpm benchmark`. The package test installs a real archive outside the checkout. Benchmark results compare exact terminal locations across three generated projects.

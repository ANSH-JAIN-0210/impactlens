# 0.1.0 preview

Local Windows verification with Node 24 and pnpm 11.25.0. `pnpm test` and `pnpm test:pack` exited 0. CI is tracked under Actions. No registry release.

Eighteen tests cover snapshots, planning, graph, consumer search, MCP and incomplete shapes. `pnpm benchmark` exited 0 after correcting nested read duplication and invalidating the parser cache. 15/15 confirmed matches, 15/15 expected positives, 6 unsupported cases with no confirmed positives. Three synthetic codebases share a subscription pattern. No broader accuracy claim.

Analysis is static and bounded. Dynamic dispatch, arbitrary RxJS callbacks, multiple competing definitions, complex optionality inference and transformed URLs need manual review. Matching uses syntax, declared receiver types and naming conventions, not full project type resolution. Treat unrecognized patterns as gaps. Files over 1 MiB are skipped. No repository code should be run.

## December 29 verification

Named imports now resolve handlers from their source module. A typed service receiver distinguishes same-named methods. An untyped receiver with competing services produces a possible finding. The integration test exercises both cases and an aliased HttpClient.

External clients now use explicit, separately pinned snapshots. The integration test compares a repaired local client with a second repository pinned to its pre-repair commit. Both findings cite the external revision. Missing allowlists and relative paths fail closed. Local pnpm test and pnpm benchmark exited 0. The 30-case run matched 15/15 terminal locations with no extraneous confirmations. The consumer workflow in docs/consumer.yml is an example and requires a trusted analyzer revision.

## RxJS verification

The parser now follows direct projections and renamed fields through multiple operators, nested streams, named joins, tuple destructuring and template aliases. It records operator spans and stops unsupported paths with diagnostics. Unlabeled merges remain possible. Custom operators, computed callbacks and arbitrary side effects remain outside this static analysis.

`pnpm test` passed 17 tests including nine RxJS and report checks. The 30-case benchmark matched all 15 expected terminal locations with no false positives. The schema generator emits config, report and finding schemas. Regenerate them using `pnpm build` followed by `node schemas.mjs`.

A Windows CI run exposed contention between parallel test files. The cache now waits up to two seconds and bypasses a busy database for scans. A regression test holds an exclusive lock while the analyzer computes an uncached result. Cache clearing still reports errors.

## Release and rollback

Check package ownership and version availability before publishing. Inspect the archive with `tar -tf`, test a clean install and pin the reviewed commit. Disable gates and reinstall the previous known-good archive to roll back. For the Store remove the separate evaluation index to hide evidence.

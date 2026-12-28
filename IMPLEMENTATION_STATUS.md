# 0.1.0 preview

Local Windows verification with Node 24 and pnpm 11.25.0. `pnpm test` and `pnpm test:pack` exited 0. CI is tracked under Actions. No registry release.

Five tests cover snapshots, planning, graph, consumer search, MCP and incomplete shapes. `pnpm benchmark` exited 0 after correcting nested read duplication and invalidating the parser cache. 15/15 confirmed matches, 15/15 expected positives, 6 unsupported cases with no confirmed positives. Three synthetic codebases share a subscription pattern. No broader accuracy claim.

Analysis is static and bounded. Keep consumers in the same repository. Dynamic dispatch, complex RxJS, inter-repository snapshots, multiple competing definitions, optionality inference and transformed URLs need manual review. Matching uses syntax and naming conventions, not full project type resolution. Treat unrecognized patterns as gaps. Files over 1 MiB are skipped. No repository code should be run.

## Release and rollback

Check package ownership and version availability before publishing. Inspect the archive with `tar -tf`, test a clean install and pin the reviewed commit. Disable gates and reinstall the previous known-good archive to roll back. For the Store remove the separate evaluation index to hide evidence.

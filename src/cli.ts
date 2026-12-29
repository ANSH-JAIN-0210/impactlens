#!/usr/bin/env node
import { Command } from "commander";
import { z } from "zod";
import { writeFileSync } from "node:fs";
import { command, output, run, Invalid } from "./common.js";
import { analyze, planChange, getGraph, findConsumers } from "./index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { prepare, vectors, revision } from "./model.js";
const cli = new Command("impactlens");
function consumerRoot(value: string, previous: Record<string, string> = {}) {
  const [id, ...parts] = value.split("=");
  if (!/^[\w-]+$/.test(id) || !parts.length || Object.hasOwn(previous, id))
    throw new Invalid("Expected unique id=absolute-path");
  return { ...previous, [id]: parts.join("=") };
}
cli
  .command("model")
  .command("prepare")
  .action(async () => output(await prepare()));
cli.command("init").action(() => {
  writeFileSync(
    "impactlens.json",
    JSON.stringify(
      {
        schemaVersion: 1,
        server: { root: "apps/api" },
        clients: [{ id: "portal", root: "apps/portal" }],
      },
      null,
      2,
    ),
    { flag: "wx" },
  );
});
cli
  .command("doctor")
  .action(() => output({ node: process.version, mode: "lexical" }));
for (const [name, fn] of Object.entries({
  analyze,
  consumers: findConsumers,
  plan: planChange,
  graph: getGraph,
})) {
  const c = command(cli.command(name))
    .option(
      "--consumer-root <id=path>",
      "Explicit external Git root, repeatable",
      consumerRoot,
    )
    .option("--semantic")
    .option("--model-dir <dir>")
    .option("--head <ref>")
    .option("--fail-on <gate>");
  if (name === "analyze")
    c.requiredOption("--base <ref>").option("--working-tree");
  if (["consumers", "plan"].includes(name))
    c.requiredOption("--method <method>")
      .requiredOption("--route <path>")
      .requiredOption(name === "plan" ? "--remove <key>" : "--field <key>");
  c.action(async (o) => {
    const r = fn({ ...o, consumerRoots: o.consumerRoot });
    if (o.semantic) {
      for (const f of r.findings) {
        if (!f.replacements?.length) continue;
        const vec = await vectors(
          [f.field, ...f.replacements.map((x: any) => x.field)].map((x) =>
            x.replace(/([A-Z])/g, " $1"),
          ),
          o.modelDir,
        );
        if (!vec) {
          r.diagnostics.push("Model unavailable. Run impactlens model prepare");
          break;
        }
        r.mode = "semantic + lexical " + revision;
        f.replacements.forEach(
          (x: any, i: number) =>
            (x.cosine = vec[0].reduce((s, t, j) => s + t * vec[i + 1][j], 0)),
        );
        f.replacements.sort((a: any, b: any) => b.cosine - a.cosine);
      }
    }
    const gate = o.failOn ?? r.failOn;
    if (!["none", "confirmed"].includes(gate))
      throw new Invalid("Invalid gate");
    output(
      r,
      o,
      ["analyze", "plan"].includes(name) &&
        gate === "confirmed" &&
        r.counts.confirmed > 0,
    );
  });
}
cli
  .command("mcp")
  .option(
    "--consumer-root <id=path>",
    "Explicit external Git root",
    consumerRoot,
  )
  .action(async (o) => {
    const server = new McpServer({ name: "impactlens", version: "0.1.0" }),
      root = process.cwd();
    const ref = z.string().regex(/^[\w./@~^-]{1,128}$/),
      diff = z.strictObject({ base: ref, head: ref }),
      query = z.strictObject({
        method: z.string(),
        route: z.string(),
        field: z.string(),
      });
    for (const name of [
      "analyze_change_impact",
      "find_api_consumers",
      "get_dependency_graph",
      "detect_breaking_changes",
      "suggest_regression_tests",
    ]) {
      const schema =
        name === "get_dependency_graph"
          ? z.strictObject({
              offset: z.number().int().nonnegative().default(0),
            })
          : name === "find_api_consumers"
            ? query
            : diff;
      server.registerTool(
        name,
        { inputSchema: schema as any, annotations: { readOnlyHint: true } },
        async (args: any) => {
          const options = {
            ...schema.parse(args),
            root,
            consumerRoots: o.consumerRoot,
          };
          const r =
            name === "get_dependency_graph"
              ? getGraph(options)
              : name === "find_api_consumers"
                ? findConsumers(options)
                : analyze(options);
          const edges = r.graph?.edges.slice(
            args.offset ?? 0,
            (args.offset ?? 0) + 50,
          );
          const result = r.graph
            ? {
                edges,
                nodes: Object.fromEntries(
                  edges!
                    .flatMap((e) => [e.from, e.to])
                    .map((k) => [k, r.graph!.nodes[k]]),
                ),
                total: r.graph.edges.length,
              }
            : name.startsWith("suggest")
              ? r.findings.flatMap((f) => f.suggestedTests)
              : name.startsWith("detect")
                ? r.changes
                : r;
          const text = JSON.stringify(result);
          if (text.length > 100000) throw Error("Narrow query");
          return { content: [{ type: "text" as const, text }] };
        },
      );
    }
    await server.connect(new StdioServerTransport());
  });
await run(cli);

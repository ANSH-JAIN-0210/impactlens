import { test, expect, beforeAll } from "vitest";
import {
  analyze,
  findConsumers,
  planChange,
  getGraph,
  config,
} from "./dist/index.js";
import { fixture } from "./demo.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve } from "node:path";
let f;
beforeAll(() => {
  f = fixture();
}, 120000);
test("two broken reads then zero", () => {
  for (const head of ["breaking", "repair"]) {
    const r = analyze({ root: f.root, base: "base", head });
    expect(r.counts.confirmed).toBe(head === "breaking" ? 2 : 0);
    expect(r.changes).toHaveLength(2);
    if (head === "breaking")
      expect(r.findings.map((x) => x.evidence.at(-1).span.line)).toEqual([
        1, 2,
      ]);
  }
}, 60000);
test("missing history and invalid target", () => {
  expect(() =>
    analyze({ root: f.root, base: "missing", head: "HEAD" }),
  ).toThrow();
  expect(() => analyze({ root: f.root, base: "base" })).toThrow();
  expect(config.safeParse({ foo: "bar" }).success).toBe(false);
}, 30000);
test("graph, consumers and plan", () => {
  const o = { root: f.root, method: "GET", route: "/api/subscriptions/:id" };
  expect(planChange({ ...o, remove: "plan" }).counts.confirmed).toBe(1);
  expect(findConsumers({ ...o, field: "status" }).counts.confirmed).toBe(1);
  expect(getGraph(o).graph.edges.length).toBeGreaterThan(3);
}, 60000);
test("stdio list, read, reject escape", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli.js"), "mcp"],
      cwd: f.root,
    }),
  );
  try {
    expect((await client.listTools()).tools).toHaveLength(5);
    for (const [args, error] of [
      [{ base: "base", head: "breaking" }, false],
      [{ root: "../", base: "base", head: "breaking" }, true],
      [{}, true],
    ]) {
      const r = await client.callTool({
        name: "analyze_change_impact",
        arguments: args,
      });
      expect(!!r.isError).toBe(error);
    }
  } finally {
    await client.close();
  }
}, 60000);
test("unknown shape and removed endpoint", () => {
  f.server("dynamic()");
  expect(
    analyze({ root: f.root, base: "base", workingTree: true }).counts.confirmed,
  ).toBe(0);
  f.write("api/main.ts", "");
  expect(
    analyze({ root: f.root, base: "repair", workingTree: true }).counts
      .confirmed,
  ).toBe(3);
}, 60000);
test("conditional properties are risks and homogeneous arrays stay analyzable", () => {
  f.server(
    "{subscriptionCode:'s',status: ok ? 'ACTIVE' : undefined,plan:'a',items:[{id:1},{id:2}]}",
  );
  const r = analyze({ root: f.root, base: "repair", workingTree: true });
  expect(r.findings.map((x) => [x.field, x.kind, x.confidence])).toEqual([
    ["status", "optional_changed", "possible"],
  ]);
}, 60000);
import { execFileSync } from "node:child_process";
test("external consumers use their own pinned revision", () => {
  const other = fixture();
  const revision = execFileSync(
    "git",
    ["-C", other.root, "rev-parse", "base"],
    { encoding: "utf8" },
  ).trim();
  f.write(
    "impactlens.json",
    JSON.stringify({
      schemaVersion: 1,
      server: { root: "api" },
      clients: [
        { id: "remote", root: "portal", revision },
        { id: "local", root: "portal" },
      ],
    }),
  );
  const options = { root: f.root, base: "base", head: "repair" };
  expect(() => analyze(options)).toThrow("Explicit absolute");
  const r = analyze({ ...options, consumerRoots: { remote: other.root } });
  expect(r.counts.confirmed).toBe(2);
  expect(
    r.findings.every(
      (x) => x.client === "remote" && x.evidence.at(-1).revision === revision,
    ),
  ).toBe(true);
  expect(r.input.clients[0].revision).toBe(revision);
  expect(() =>
    analyze({ ...options, consumerRoots: { remote: "../bad" } }),
  ).toThrow();
}, 90000);
test("typed service receiver disambiguates identical method names and imported server aliases", () => {
  const project = fixture();
  project.write(
    "api/handler.ts",
    "export const handler=(req,res)=>res.json({id:'demo'})",
  );
  project.write(
    "api/main.ts",
    "import {handler as run} from './handler';app.get('/api/subscriptions/:id',run)",
  );
  project.write(
    "portal/app.ts",
    `import {HttpClient as Client} from '@angular/common/http'
class Billing {constructor(private http:Client){} getOne(id:string){return this.http.get('/api/subscriptions/'+id)}}
class Catalog {constructor(private http:Client){} getOne(id:string){return this.http.get('/api/products/'+id)}}
@Component({template:"{{ value.id }}"}) class Page {constructor(private service:Billing){} load(){this.service.getOne(id).subscribe(v=>this.value=v)}}`,
  );
  project.commit("typed");
  project.write(
    "api/handler.ts",
    "export const handler=(req,res)=>res.json({code:'demo'})",
  );
  const opts = { root: project.root, base: "typed", workingTree: true };
  const r = analyze(opts);
  expect(r.counts.confirmed).toBe(1);
  expect(r.findings[0].evidence[1].span.file).toBe("api/handler.ts");
  project.write(
    "portal/app.ts",
    readFileSync(project.root + "/portal/app.ts", "utf8").replace(
      "private service:Billing",
      "private service",
    ),
  );
  const uncertain = analyze(opts);
  expect(uncertain.counts.confirmed).toBe(0);
  expect(uncertain.findings[0].confidence).toBe("possible");
}, 90000);
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { cache } from "./dist/common.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
test("a locked cache cannot stop analysis", () => {
  const name = "impactlens-test-" + randomUUID();
  const dir = join(homedir(), ".cache", name);
  cache(name, "one", true, () => 1);
  const db = new DatabaseSync(join(dir, "v1.db"));
  try {
    db.exec("BEGIN EXCLUSIVE");
    let calls = 0;
    expect(cache(name, "two", true, () => ++calls)).toBe(1);
    expect(calls).toBe(1);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

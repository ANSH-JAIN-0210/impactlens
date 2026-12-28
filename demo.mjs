import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { analyze } from "./dist/index.js";
import assert from "node:assert/strict";
export function fixture() {
  const root = mkdtempSync(join(tmpdir(), "Impact café ")),
    git = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: "pipe" }),
    write = (p, s) => writeFileSync(join(root, p), s),
    commit = (m) => {
      git("add", ".");
      git(
        "-c",
        "user.name=Demo",
        "-c",
        "user.email=demo@example.org",
        "commit",
        "-qm",
        m,
      );
      git("tag", m);
    };
  git("init", "-q");
  for (const p of ["api", "portal"]) mkdirSync(join(root, p));
  write(
    "impactlens.json",
    JSON.stringify({
      schemaVersion: 1,
      server: { root: "api" },
      clients: [{ id: "portal", root: "portal" }],
    }),
  );
  const server = (shape) =>
    write(
      "api/main.ts",
      "app.get('/api/subscriptions/:id',(req,res)=>res.json(" + shape + "))",
    );
  const client = (key, expr, type) => {
    write(
      "portal/app.ts",
      "interface Subscription {" +
        type +
        ";plan:string}\nclass Service {getOne(id:string){return this.http.get<Subscription>('/api/subscriptions/'+id)}}\n@Component({templateUrl:'./view.html'}) class Page {load(){this.service.getOne(id).subscribe(value=>this.subscription=value)}}",
    );
    write(
      "portal/view.html",
      "<span>{{ subscription." +
        key +
        ' }}</span>\r\n<button [disabled]="' +
        expr +
        '">Renew</button>\r\n<p>{{ subscription.plan }}</p>',
    );
  };
  server("{subscriptionId:'SUB001',isActive:true,plan:'Pro'}");
  client(
    "subscriptionId",
    "!subscription.isActive",
    "subscriptionId:string;isActive:boolean",
  );
  commit("base");
  server("{subscriptionCode:'SUB001',status:'ACTIVE',plan:'Pro'}");
  commit("breaking");
  client(
    "subscriptionCode",
    "subscription.status !== 'ACTIVE'",
    "subscriptionCode:string;status:string",
  );
  commit("repair");
  return { root, write, commit, server };
}
if (process.argv[1]?.endsWith("demo.mjs")) {
  const { root } = fixture();
  for (const head of ["breaking", "repair"]) {
    const r = analyze({ root, base: "base", head });
    console.log(root, head, r.counts);
    assert.equal(r.counts.confirmed, head === "breaking" ? 2 : 0);
    assert.equal(r.changes.length, 2);
  }
}

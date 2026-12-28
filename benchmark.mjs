import { fixture } from "./demo.mjs";
import { analyze } from "./dist/index.js";
import { cpus } from "node:os";
import { readFileSync } from "node:fs";
const results = [],
  times = [];
for (const [i, shape, expr, path] of [
  [0, "{id:'a',plan:true}", "subscription.id", "id"],
  [1, "{item:{id:'b'},plan:true}", "subscription.item.id", "item.id"],
  [2, "{items:[{id:'c'}],plan:true}", "subscription.items[0].id", "items.id"],
]) {
  const { root, write, commit } = fixture(),
    route = "/api/project" + i + "/:id";
  const source = readFileSync(root + "/portal/app.ts", "utf8").replace(
    "subscriptions",
    "project" + i,
  );
  const server = (v, extra = "") =>
    write(
      "api/main.ts",
      "app.use('/api',router);router.get('/project" +
        i +
        "/:id',(req,res)=>res.status(200).json(" +
        v +
        "));" +
        extra,
    );
  const view = (x) => write("portal/view.html", "{{ " + x + " }}");
  write("portal/app.ts", source);
  server(shape);
  view(expr);
  commit("initial");
  for (let j = 0; j < 10; j++) {
    server(
      [
        "{}",
        "{other:true}",
        "{plan:false}",
        "{code:'x'}",
        shape,
        shape.replace("plan:true", "plan:false"),
        shape.replace("plan:true", "plan:true,newKey:1"),
        "{}",
        "{[key]:true}",
        "getData()",
      ][j],
      j === 2 || j === 4 ? "app.get('/other',(req,res)=>res.json({id:1}))" : "",
    );
    view(j === 7 ? "subscription.code" : expr);
    if (j === 3) {
      write(
        "second/app.ts".replace("second/", "portal/second-"),
        source.replace("view.html", "second.html"),
      );
      write("portal/second.html", "{{ " + expr + " }}");
    } else write("portal/second-app.ts", "");
    const expected =
      j < 4
        ? ["view", ...(j === 3 ? ["second"] : [])].map((file) =>
            [
              route,
              path,
              "portal",
              "portal/" + file + ".html",
              1,
              4 + expr.lastIndexOf("id"),
            ].join("|"),
          )
        : [];
    const start = performance.now(),
      r = analyze({ root, base: "initial", workingTree: true }),
      cold = performance.now() - start;
    if (j === 0) {
      const t = performance.now();
      analyze({ root, base: "initial", workingTree: true });
      times.push({ cold, warm: performance.now() - t });
    }
    const actual = r.findings
      .filter((f) => f.confidence === "confirmed")
      .map((f) => {
        const s = f.evidence.at(-1).span;
        return [f.route, f.field, f.client, s.file, s.line, s.column].join("|");
      });
    results.push({ i, j, expected, actual, excluded: j >= 8 });
  }
}
const tp = results.flatMap((x) =>
    x.expected.filter((y) => x.actual.includes(y)),
  ).length,
  positive = results.flatMap((x) => x.expected).length,
  predicted = results.flatMap((x) => x.actual).length;
console.log(
  JSON.stringify(
    {
      cpu: cpus()[0].model,
      peakKiB: process.resourceUsage().maxRSS,
      times,
      projects: 3,
      cases: results.length,
      excluded: 6,
      tp,
      positive,
      predicted,
      precision: predicted ? tp / predicted : null,
      recall: tp / positive,
      misses: results.filter(
        (x) => x.expected.sort().join() != x.actual.sort().join(),
      ),
    },
    null,
    2,
  ),
);
if (
  tp / positive < 0.8 ||
  tp / predicted < 0.9 ||
  results.some((x) => x.excluded && x.actual.length)
)
  process.exitCode = 1;

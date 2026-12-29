import { beforeAll, test, expect } from "vitest";
import { fixture } from "./demo.mjs";
import { analyze } from "./dist/index.js";
let project;
beforeAll(() => {
  project = fixture();
  project.server(
    "{data:{user:{name:'Ada',email:'a@b'},items:[{label:'Test'}]},count:1}",
  );
  project.write(
    "api/products.ts",
    "app.get('/products', (req,res)=>res.json({title:'Product'}))",
  );
  project.commit("original");
  project.server("{data:{user:{email:'a@b'},items:[{text:'Test'}]},count:1}");
  project.write(
    "api/products.ts",
    "app.get('/products', (req,res)=>res.json({name:'Product'}))",
  );
}, 90000);
function scan(service, component, template) {
  project.write(
    "portal/app.ts",
    `import {map as select} from 'rxjs/operators'
 class Service {getOne(){return ${service}} products(){return this.http.get('/products')}}
 @Component({templateUrl:'./view.html'}) class Page { ${component} }`,
  );
  project.write("portal/view.html", template);
  return analyze({ root: project.root, base: "original", workingTree: true });
}
const http = "this.http.get('/api/subscriptions/'+id)";
test("composes service and component maps, aliases and optional reads", () => {
  const r = scan(
    http +
      ".pipe(filter(x=>!!x),select(x=>x.data),map(({user})=>({account:user})),shareReplay(1))",
    "vm$=this.service.getOne().pipe(map(vm=>vm.account),takeUntil(this.destroy$))",
    "@if (vm$ | async; as user) { {{user?.name}} {{user.email}} }",
  );
  expect(r.findings.map((x) => x.field)).toEqual(["data.user.name"]);
  expect(r.counts.confirmed).toBe(1);
  expect(r.findings[0].evidence.filter((x) => x.role === "rxjs")).toHaveLength(
    6,
  );
}, 60000);
test("named join preserves each endpoint and nested object projection", () => {
  const r = scan(
    http + ".pipe(map(x=>x.data.user))",
    "vm$=forkJoin({person:this.service.getOne(),product:this.service.products()}).pipe(map(x=>({account:x.person,product:x.product})))",
    "<div *ngIf='vm$ | async as vm'>{{vm.account.name}} {{vm.product.title}}</div>",
  );
  expect(r.findings.map((x) => x.field)).toEqual(["data.user.name", "title"]);
  expect(r.counts.confirmed).toBe(2);
}, 60000);
test("switchMap follows inner observable and pluck, loop alias and subscribe assignment", () => {
  const r = scan(
    http + ".pipe(pluck('data','items'))",
    "load(){this.ids.pipe(switchMap(id=>this.service.getOne(id)),shareReplay(1)).subscribe(items=>this.list=items)}",
    "@for (row of list; track row) { {{row.label}} }",
  );
  expect(r.findings.map((x) => x.field)).toEqual(["data.items.label"]);
  expect(r.counts.confirmed).toBe(1);
}, 60000);
test("unknown transforms stop the path and report the operator", () => {
  const r = scan(
    http + ".pipe(map(x=>x.data),scan((acc,x)=>acc,x))",
    "load(){this.service.getOne().subscribe(v=>this.user=v)}",
    "{{user.user.name}}",
  );
  expect(r.counts.confirmed).toBe(0);
  expect(r.diagnostics.join(" ")).toContain("Unsupported operator scan");
}, 60000);
test("computed mapping cannot create a confirmed read", () => {
  const r = scan(
    http + ".pipe(map(x=>({user:normalize(x.data.user)})))",
    "vm$=this.service.getOne()",
    "@if(vm$ | async; as value) { {{value.user.name}} }",
  );
  expect(r.counts.confirmed).toBe(0);
  expect(r.diagnostics.join(" ")).toContain("Unsupported map expression");
}, 60000);
test("scalar projection survives a direct async pipe", () => {
  const r = scan(
    http + ".pipe(map(v=>v.data.user.name))",
    "name$=this.service.getOne()",
    "{{name$ | async}}",
  );
  expect(r.findings.map((x) => x.field)).toEqual(["data.user.name"]);
}, 60000);
test("tuple destructuring resolves withLatestFrom branches independently", () => {
  const r = scan(
    http + ".pipe(map(v=>v.data.user))",
    "vm$=this.service.getOne().pipe(withLatestFrom(this.service.products()),map(([account,item])=>({account,item})))",
    "@if(vm$ | async; as vm) { {{vm.account.name}} {{vm.item.title}} }",
  );
  expect(r.findings.map((x) => x.field)).toEqual(["data.user.name", "title"]);
}, 60000);
test("unlabeled merged streams remain possible", () => {
  const r = scan(
    http + ".pipe(map(v=>v.data.user))",
    "vm$=merge(this.service.getOne(),this.service.products())",
    "@if(vm$ | async; as vm) { {{vm.name}} }",
  );
  expect(r.counts.confirmed).toBe(0);
  expect(r.findings[0].confidence).toBe("possible");
}, 60000);
import { reportSchema } from "./dist/index.js";
test("report schema validates a serialized scan and rejects invalid evidence", () => {
  const report = JSON.parse(
    JSON.stringify(
      scan(
        http + ".pipe(map(v=>v.data.user))",
        "vm$=this.service.getOne()",
        "@if(vm$ | async; as vm) { {{vm.name}} }",
      ),
    ),
  );
  expect(reportSchema.safeParse(report).success).toBe(true);
  report.findings[0].evidence[0].span.line = 0;
  expect(reportSchema.safeParse(report).success).toBe(false);
}, 60000);

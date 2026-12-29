import ts from "typescript";
import { findingSchema, type Finding } from "./report.js";
export { findingSchema, reportSchema, type Finding } from "./report.js";
import { trace, follow } from "./rxjs.js";
import {
  parseTemplate,
  PropertyRead,
  BindingPipe,
  SafePropertyRead,
  AST,
  RecursiveAstVisitor,
} from "@angular/compiler";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, posix, matchesGlob, isAbsolute } from "node:path";
import { z } from "zod";
import { cache, hash, envelope, read, safe, Invalid } from "./common.js";
const rel = z
  .string()
  .min(1)
  .refine((s) => !/^\/|\\|:|(^|\/)\.\.(\/|$)/.test(s));
export const config = z
  .strictObject({
    schemaVersion: z.literal(1),
    server: z.strictObject({ root: rel }),
    clients: z
      .array(
        z.strictObject({
          id: z
            .string()
            .regex(/^[\w-]+$/)
            .refine((x) => x !== "server"),
          root: rel,
          revision: z
            .string()
            .regex(/^(?:[0-9a-f]{40}|working-tree)$/)
            .optional(),
        }),
      )
      .min(1),
    baseUrls: z.record(z.string(), z.string()).default({}),
    ignore: z.array(z.string()).default([]),
    failOn: z.enum(["confirmed", "none"]).default("confirmed"),
  })
  .refine(
    (x) =>
      new Set(x.clients.map((c) => c.id)).size === x.clients.length &&
      new Set([
        "local:" + posix.normalize(x.server.root),
        ...x.clients.map(
          (c) => (c.revision ? c.id : "local") + ":" + posix.normalize(c.root),
        ),
      ]).size ===
        x.clients.length + 1,
  );
export type Options = {
  root?: string;
  consumerRoots?: Record<string, string>;
  base?: string;
  head?: string;
  workingTree?: boolean;
  cache?: boolean;
  method?: string;
  route?: string;
  remove?: string;
  field?: string;
};
type Span = {
  root: string;
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
};
type Hop = { role: string; revision: string; span: Span };
type Field = { path: string; kind: string; span: Span; optional?: boolean };
type Route = {
  method: string;
  route: string;
  fields: Field[];
  unknown: boolean;
  span: Span;
};
type Flow = {
  method: string;
  url: string;
  name: string;
  projection: string;
  target?: string;
  operators?: Span[];
  service?: string;
  ambiguous?: boolean;
  steps: Span[];
};
type Consumer = Flow & { client: string; path: string };
function span(
  root: string,
  file: string,
  text: string,
  a: number,
  b: number,
): Span {
  const point = (i: number) => {
    const lines = text.slice(0, i).split("\n");
    return [lines.length, lines.at(-1)!.length + 1];
  };
  const [line, column] = point(a),
    [endLine, endColumn] = point(b);
  return { root, file, line, column, endLine, endColumn };
}
function walk(n: ts.Node | undefined, f: (n: ts.Node) => void) {
  if (n) {
    f(n);
    ts.forEachChild(n, (c) => walk(c, f));
  }
}
const verbs = /^(get|post|patch|put|delete)$/;
function parse(
  files: Record<string, string>,
  cfg: z.infer<typeof config>,
  serverOnly: boolean,
  clientsOnly = false,
) {
  const diagnostics: string[] = [],
    routes: Route[] = [],
    reads: Consumer[] = [];
  for (const app of [
    ...(clientsOnly ? [] : [{ id: "server", root: cfg.server.root }]),
    ...(serverOnly ? [] : cfg.clients),
  ]) {
    const belongs = (p: string) =>
      app.root === "." || p.startsWith(app.root.replace(/\/$/, "") + "/");
    const sources = Object.keys(files)
      .filter((p) => belongs(p) && /\.[cm]?[jt]s$/.test(p))
      .map((p) =>
        ts.createSourceFile(p, files[p], ts.ScriptTarget.Latest, true),
      );
    if (app.id !== "server" && !sources.length)
      diagnostics.push("Missing client source " + app.id);
    const at = (n: ts.Node) =>
      span(
        app.id,
        n.getSourceFile().fileName,
        n.getSourceFile().text,
        n.getStart(),
        n.end,
      );
    const defs = new Map<string, ts.Node>(),
      aliases = new Map<string, string>(),
      mount = new Map<string, string>(),
      templates = new Map<
        string,
        { file: string; text: string; offset: number }
      >();
    const calls: ts.CallExpression[] = [];
    const httpCalls = new Map<ts.CallExpression, Flow>();
    const methods = new Set<ts.MethodDeclaration>();
    const imports = new Map<string, string>();
    const receivers = new Map<string, string>();
    const httpTypes = new Set(["HttpClient"]);
    const handlers = new Map<string, ts.Node>();
    const ambiguousHandlers = new Set<string>();
    for (const s of sources) {
      if ((s as any).parseDiagnostics.length)
        diagnostics.push("Syntax error " + s.fileName);
      walk(s, (n) => {
        if (ts.isImportSpecifier(n)) {
          const name = n.propertyName?.text ?? n.name.text;
          aliases.set(n.name.text, name);
          const statement = n.parent.parent.parent;
          if (
            ts.isImportDeclaration(statement) &&
            ts.isStringLiteral(statement.moduleSpecifier)
          ) {
            const source = statement.moduleSpecifier.text;
            if (source === "@angular/common/http" && name === "HttpClient")
              httpTypes.add(n.name.text);
            if (source.startsWith("."))
              imports.set(
                s.fileName + "#" + n.name.text,
                posix
                  .normalize(posix.join(posix.dirname(s.fileName), source))
                  .replace(/\.[cm]?[jt]s$/, "") +
                  "#" +
                  name,
              );
          }
        }
        if (
          (ts.isParameter(n) || ts.isPropertyDeclaration(n)) &&
          n.type &&
          ts.isTypeReferenceNode(n.type)
        ) {
          const type = n.type.typeName.getText();
          receivers.set(
            s.fileName + "#" + n.name.getText(),
            aliases.get(type) ?? type,
          );
        }
        if (ts.isVariableDeclaration(n) && n.initializer)
          defs.set(s.fileName + "#" + n.name.getText(), n.initializer);
        if (ts.isFunctionDeclaration(n) && n.name) {
          const name = n.name.text;
          if (defs.has("#" + name)) ambiguousHandlers.add(name);
          defs.set("#" + name, n);
          handlers.set(s.fileName.replace(/\.[cm]?[jt]s$/, "") + "#" + name, n);
        }
        if (
          ts.isVariableDeclaration(n) &&
          n.initializer &&
          ts.isIdentifier(n.name)
        )
          handlers.set(
            s.fileName.replace(/\.[cm]?[jt]s$/, "") + "#" + n.name.text,
            n.initializer,
          );
        if (ts.isCallExpression(n)) {
          calls.push(n);
          if (
            n.expression.getText().endsWith(".use") &&
            n.arguments[0] &&
            ts.isStringLiteralLike(n.arguments[0]) &&
            n.arguments[1]
          )
            mount.set(n.arguments[1].getText(), n.arguments[0].text);
        }
        if (
          ts.isPropertyAssignment(n) &&
          ts.isStringLiteralLike(n.initializer)
        ) {
          const v = n.initializer;
          if (n.name.getText() === "templateUrl") {
            const file = posix.normalize(
              posix.join(posix.dirname(s.fileName), v.text),
            );
            if (belongs(file) && files[file] != null)
              templates.set(s.fileName, { file, text: files[file], offset: 0 });
            else diagnostics.push("Missing template " + s.fileName);
          }
          if (n.name.getText() === "template")
            templates.set(s.fileName, {
              file: s.fileName,
              text: s.text.slice(v.getStart() + 1, v.end - 1),
              offset: v.getStart() + 1,
            });
        }
      });
    }
    function deref(n: ts.Node) {
      if (!ts.isIdentifier(n)) return n;
      const key = n.getSourceFile().fileName + "#" + n.text;
      if (imports.has(key)) return handlers.get(imports.get(key)!) ?? n;
      if (ambiguousHandlers.has(n.text)) return n;
      return (
        defs.get(key) ?? defs.get("#" + (aliases.get(n.text) ?? n.text)) ?? n
      );
    }
    function url(n: ts.Expression): string {
      if (ts.isStringLiteralLike(n)) return n.text;
      if (ts.isTemplateExpression(n))
        return (
          n.head.text +
          n.templateSpans
            .map((s) => url(s.expression) + s.literal.text)
            .join("")
        );
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.PlusToken
      )
        return url(n.left) + url(n.right);
      return cfg.baseUrls[n.getText()] ?? ":";
    }
    for (const c of calls) {
      const e = c.expression;
      if (
        !ts.isPropertyAccessExpression(e) ||
        !verbs.test(e.name.text) ||
        !c.arguments.length
      )
        continue;
      const method = e.name.text.toUpperCase();
      if (app.id === "server") {
        if (!ts.isStringLiteralLike(c.arguments[0]) || c.arguments.length < 2) {
          diagnostics.push("Dynamic registration " + at(c).file);
          continue;
        }
        const route = (
          (mount.get(e.expression.getText()) ?? "") + c.arguments[0].text
        ).replace(/\/+/g, "/");
        const r: Route = {
          route,
          method,
          span: at(c),
          fields: [],
          unknown: false,
        };
        routes.push(r);
        let responses = 0;
        function shape(node: ts.Node, path = "", depth = 0) {
          if (depth > 12) {
            r.unknown = true;
            return;
          }
          const n = deref(node);
          if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n))
            return shape(n.expression, path, depth + 1);
          if (ts.isArrayLiteralExpression(n)) {
            if (!n.elements.length || n.elements.length > 100) {
              r.unknown = true;
              return;
            }
            const start = r.fields.length;
            let signature: string | undefined;
            for (const item of n.elements) {
              const mark = r.fields.length;
              shape(item, path, depth + 1);
              const current = r.fields
                .slice(mark)
                .map((x) => x.path + "=" + x.kind)
                .sort()
                .join("|");
              if (signature != null) {
                if (signature !== current) r.unknown = true;
                r.fields.length = mark;
              } else signature = current;
            }
            if (r.fields.length === start) r.unknown = true;
            return;
          }
          if (!ts.isObjectLiteralExpression(n)) {
            r.unknown = true;
            return;
          }
          for (const p of n.properties) {
            if (ts.isSpreadAssignment(p)) {
              shape(p.expression, path, depth + 1);
              continue;
            }
            if (
              !(
                ts.isPropertyAssignment(p) ||
                ts.isShorthandPropertyAssignment(p)
              ) ||
              ts.isComputedPropertyName(p.name) ||
              p.name.getText() === "toJSON"
            ) {
              r.unknown = true;
              continue;
            }
            const v = deref(
                ts.isPropertyAssignment(p) ? p.initializer : p.name,
              ),
              key = path + p.name.getText().replace(/['"]/g, "");
            const kind = ts.isStringLiteralLike(v)
              ? "string"
              : ts.isNumericLiteral(v)
                ? "number"
                : [
                      ts.SyntaxKind.TrueKeyword,
                      ts.SyntaxKind.FalseKeyword,
                    ].includes(v.kind)
                  ? "boolean"
                  : ts.isObjectLiteralExpression(v)
                    ? "object"
                    : ts.isArrayLiteralExpression(v)
                      ? "array"
                      : "unknown";
            const optional =
              ts.isConditionalExpression(v) &&
              [v.whenTrue, v.whenFalse].some(
                (t) => t.getText() === "undefined",
              );
            r.fields.push({ path: key, kind, optional, span: at(p.name) });
            if (kind === "object" || kind === "array")
              shape(v, key + ".", depth + 1);
          }
        }
        const handler = deref(c.arguments.at(-1)!);
        walk(handler, (n) => {
          if (!ts.isCallExpression(n) || !n.arguments.length) return;
          const m = n.expression
            .getText()
            .match(/^(?:res|response)(?:\.status\((\d+)\))?\.json$/);
          if (m && (!m[1] || m[1].startsWith("2"))) {
            responses++;
            shape(n.arguments[0]);
          }
        });
        if (
          responses !== 1 ||
          (handler.getSourceFile() as any).parseDiagnostics.length
        )
          r.unknown = true;
        if (r.unknown)
          diagnostics.push("Unresolved shape " + method + " " + route);
      } else {
        const receiver = e.expression.getText().split(".").at(-1)!;
        const type = receivers.get(c.getSourceFile().fileName + "#" + receiver);
        if (type ? !httpTypes.has(type) : !/^http(client)?$/i.test(receiver))
          continue;
        let fn: ts.Node = c;
        while (fn.parent && !ts.isMethodDeclaration(fn)) fn = fn.parent;
        if (!ts.isMethodDeclaration(fn)) continue;
        methods.add(fn);
        httpCalls.set(c, {
          method,
          url: url(c.arguments[0]).split("?")[0],
          name: fn.name.getText(),
          service: ts.isClassDeclaration(fn.parent)
            ? fn.parent.name?.text
            : undefined,
          projection: "",
          steps: [at(c), at(fn.name)],
        });
      }
    }
    type Stream = Omit<Flow, "operators"> & { operators?: ts.Node[] };
    const streams: Stream[] = [];
    const issue = (node: ts.Node) => (message: string) =>
      diagnostics.push(message + " at " + at(node).file + ":" + at(node).line);
    const direct = (call: ts.CallExpression): Stream[] => {
      const flow = httpCalls.get(call);
      return flow ? [{ ...flow, operators: [] }] : [];
    };
    for (const method of methods) {
      if (!method.body) continue;
      const returns: ts.Expression[] = [];
      function scanReturn(n: ts.Node) {
        if (ts.isReturnStatement(n) && n.expression) returns.push(n.expression);
        else if (!ts.isFunctionLike(n)) ts.forEachChild(n, scanReturn);
      }
      scanReturn(method.body);
      for (const expression of returns) {
        const source = deref(expression);
        if (!ts.isExpression(source)) continue;
        const result = trace(source, direct, aliases, issue(expression));
        if (!result.length) issue(expression)("Unresolved HTTP return");
        streams.push(
          ...result.map((f) => ({ ...f, ambiguous: returns.length > 1 })),
        );
      }
    }
    const serviceCall = (call: ts.CallExpression): Stream[] => {
      const expr = call.expression;
      if (!ts.isPropertyAccessExpression(expr)) return [];
      const receiver = expr.expression.getText().split(".").at(-1);
      const type = receivers.get(
        call.getSourceFile().fileName + "#" + receiver,
      );
      const candidates = streams.filter(
        (f) =>
          f.name === expr.name.text &&
          (!type || !f.service || type === f.service),
      );
      return candidates.map((f) => ({
        ...f,
        ambiguous:
          f.ambiguous ||
          candidates.some(
            (x) =>
              x.method !== f.method ||
              x.url !== f.url ||
              (x.projection !== f.projection && x.target === f.target),
          ),
      }));
    };
    for (const s of sources) {
      const template = templates.get(s.fileName);
      if (!template) continue;
      const { file, text, offset } = template,
        tree = parseTemplate(text, file);
      if (tree.errors?.length) {
        diagnostics.push("Invalid template " + file);
        continue;
      }
      const bindings = new Map<string, Flow[]>();
      function bind(key: string, flow: Flow, n: ts.Node) {
        bindings.set(key, [
          ...(bindings.get(key) ?? []),
          { ...flow, steps: [...flow.steps, at(n)] },
        ]);
      }
      const resolveStream = (expr: ts.Expression) => {
        const source = deref(expr);
        if (!ts.isExpression(source)) return [];
        return trace(source, serviceCall, aliases, issue(expr)).map((f) => ({
          ...f,
          operators: f.operators?.map(at),
        }));
      };
      walk(s, (n) => {
        if (ts.isPropertyDeclaration(n) && n.initializer) {
          for (const f of resolveStream(n.initializer))
            bind(n.name.getText(), f, n.name);
        } else if (
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          n.left.getText().startsWith("this.")
        ) {
          for (const f of resolveStream(n.right))
            bind(n.left.getText().slice(5), f, n.left);
        } else if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === "subscribe"
        ) {
          const cb = n.arguments[0];
          if (!cb || !(ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)))
            return;
          const input = resolveStream(n.expression.expression);
          const param = cb.parameters[0]?.name;
          if (!param) return;
          const names = new Map<string, string>();
          if (ts.isIdentifier(param)) names.set(param.text, "");
          else if (ts.isObjectBindingPattern(param))
            for (const p of param.elements)
              if (
                ts.isIdentifier(p.name) &&
                !p.initializer &&
                !p.dotDotDotToken
              )
                names.set(
                  p.name.text,
                  (p.propertyName ?? p.name).getText() + ".",
                );
          walk(cb.body, (x) => {
            if (
              !ts.isBinaryExpression(x) ||
              x.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
              !x.left.getText().startsWith("this.")
            )
              return;
            const [name, ...rest] = x.right
              .getText()
              .replaceAll("?.", ".")
              .split(".");
            if (!names.has(name)) return;
            const path =
              names.get(name)! + rest.map((key) => key + ".").join("");
            for (const f of input) {
              const next = follow(f, path);
              if (next) bind(x.left.getText().slice(5), next, x.left);
            }
          });
        }
      });
      for (const m of text.matchAll(
        /(?:([\w$]+)\s*\|\s*async\s*(?:;\s*)?as\s+(\w+)|(?:let\s+|\@for\s*\(\s*)(\w+)\s+of\s+([\w$.]+))/g,
      )) {
        const [key, ...tail] = (m[1] ?? m[4]).split(".");
        bindings.set(
          m[2] ?? m[3],
          (bindings.get(key) ?? []).flatMap(
            (f) => follow(f, tail.length ? tail.join(".") + "." : "") ?? [],
          ),
        );
      }
      class Visitor extends RecursiveAstVisitor {
        record(n: PropertyRead | SafePropertyRead) {
          const a = n.sourceSpan.start,
            b = n.sourceSpan.end;
          if (/^(?:\?\.|\.|\[\d+\]\.)/.test(text.slice(b))) return;
          const [key, ...tail] = text
            .slice(a, b)
            .replaceAll("?.", ".")
            .replace(/\[\d+\]/g, "")
            .replace(/^this\./, "")
            .split(".");
          if (!tail.length && /^\s*\|\s*async/.test(text.slice(b, b + 24)))
            return;
          for (const f of bindings.get(key) ?? []) {
            const selected = follow(f, tail.length ? tail.join(".") + "." : "");
            if (!selected || selected.target || !selected.projection) continue;
            reads.push({
              ...f,
              client: app.id,
              path: selected.projection.slice(0, -1),
              steps: [
                ...f.steps,
                span(
                  app.id,
                  file,
                  files[file],
                  offset + n.nameSpan.start,
                  offset + n.nameSpan.end,
                ),
              ],
            });
          }
        }
        override visitPipe(n: BindingPipe, c: any) {
          if (
            n.name === "async" &&
            n.exp instanceof PropertyRead &&
            !/^\s*;?\s*as\s+/.test(text.slice(n.sourceSpan.end))
          ) {
            const key = n.exp.name;
            for (const f of bindings.get(key) ?? []) {
              if (f.target || !f.projection) continue;
              reads.push({
                ...f,
                client: app.id,
                path: f.projection.slice(0, -1),
                steps: [
                  ...f.steps,
                  span(
                    app.id,
                    file,
                    files[file],
                    offset + n.exp.nameSpan.start,
                    offset + n.exp.nameSpan.end,
                  ),
                ],
              });
            }
          }
          return super.visitPipe(n, c);
        }
        override visitPropertyRead(n: PropertyRead, c: any) {
          this.record(n);
          return super.visitPropertyRead(n, c);
        }
        override visitSafePropertyRead(n: SafePropertyRead, c: any) {
          this.record(n);
          return super.visitSafePropertyRead(n, c);
        }
      }
      const seen = new Set<object>();
      function visit(x: any) {
        if (!x || typeof x !== "object" || seen.has(x)) return;
        seen.add(x);
        if (x instanceof AST) {
          x.visit(new Visitor());
          return;
        }
        for (const k of [
          "value",
          "inputs",
          "children",
          "branches",
          "expression",
          "templateAttrs",
          "empty",
          "cases",
        ])
          visit(x[k]);
        if (Array.isArray(x)) x.forEach(visit);
      }
      visit(tree.nodes);
    }
  }
  return { routes, reads, diagnostics };
}
function snapshot(
  root: string,
  ref: string | undefined,
  cfg: z.infer<typeof config>,
  serverOnly: boolean,
  enabled: boolean,
  clientsOnly = false,
) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], {
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  if (
    ref &&
    (!/^[\w./@~^-]+$/.test(ref) || ref.includes("..") || ref.startsWith("-"))
  )
    throw new Invalid("Invalid ref");
  const revision = ref
    ? git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
        .toString()
        .trim()
    : "working-tree";
  const list = git(
    ...(ref
      ? ["ls-tree", "-rlz", revision]
      : ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
  )
    .toString()
    .split("\0")
    .filter(Boolean);
  const files: Record<string, string> = Object.create(null),
    skipped: string[] = [];
  let excluded = 0,
    total = 0;
  for (const row of list) {
    const [meta, p] = ref
      ? [row.slice(0, row.indexOf("\t")), row.slice(row.indexOf("\t") + 1)]
      : ["", row];
    if (
      !/\.(?:[cm]?[jt]s|html)$/.test(p) ||
      /(^|\/)(node_modules|dist|build|coverage|\.git|secrets?|\.env|generated)(\.|\/)/i.test(
        p,
      ) ||
      cfg.ignore.some((g) => matchesGlob(p, g))
    ) {
      excluded++;
      continue;
    }
    if (/^(120000|160000)/.test(meta)) {
      skipped.push("Link or submodule excluded " + p);
      continue;
    }
    try {
      if (!ref && !existsSync(resolve(root, p))) continue;
      const [, , oid, size] = meta.split(/\s+/);
      if (+size > 1048576) throw Error();
      const data = ref
        ? git("cat-file", "blob", oid).toString()
        : read(safe(root, p));
      if (data.includes("\0")) throw Error();
      files[p] = data;
      total += data.length;
    } catch {
      skipped.push("Skipped " + p);
    }
    if (total > 32000000) throw Error("Source limit exceeded");
  }
  const digest = hash(JSON.stringify(files));
  const facts = cache(
    "impactlens",
    JSON.stringify([cfg, digest, serverOnly, clientsOnly]),
    enabled,
    () => parse(files, cfg, serverOnly, clientsOnly),
  );
  return { ...facts, revision, digest, excluded, skipped };
}
function match(r: Route, c: Consumer) {
  const a = r.route.split("/"),
    b = c.url.split("/");
  return (
    r.method === c.method &&
    a.length === b.length &&
    a.every((x, i) => x.startsWith(":") || x === b[i])
  );
}
function execute(o: Options, op: string) {
  const root = resolve(o.root ?? "."),
    cfg = config.parse(JSON.parse(read(safe(root, "impactlens.json"))));
  if (op === "analyze" && (!o.base || !!o.head === !!o.workingTree))
    throw new Invalid("Specify base and exactly one target");
  const external = cfg.clients.filter((c) => c.revision);
  const roots = o.consumerRoots ?? {};
  if (Object.keys(roots).some((id) => !external.some((c) => c.id === id)))
    throw new Invalid("Unknown external consumer");
  const local = { ...cfg, clients: cfg.clients.filter((c) => !c.revision) };
  const now = snapshot(root, o.head, local, false, o.cache !== false),
    old =
      op === "analyze"
        ? snapshot(root, o.base, cfg, true, o.cache !== false)
        : now;
  const clients = cfg.clients.map((c) => {
    if (!c.revision)
      return { ...c, revision: now.revision, digest: now.digest };
    const dir = Object.hasOwn(roots, c.id) ? roots[c.id] : undefined;
    if (!dir || !isAbsolute(dir))
      throw new Invalid("Explicit absolute consumer root required for " + c.id);
    const repo = safe(resolve(dir), ".");
    if (
      execFileSync("git", ["-C", repo, "rev-parse", "--show-prefix"], {
        encoding: "utf8",
      }).trim()
    )
      throw new Invalid("Expected Git repository root");
    const facts = snapshot(
      repo,
      c.revision === "working-tree" ? undefined : c.revision,
      { ...cfg, server: { root: "." }, clients: [c] },
      false,
      o.cache !== false,
      true,
    );
    now.reads.push(...facts.reads);
    now.diagnostics.push(...facts.diagnostics);
    now.skipped.push(...facts.skipped);
    now.excluded += facts.excluded;
    return { ...c, revision: facts.revision, digest: facts.digest };
  });
  const diagnostics = [
    ...new Set([
      ...old.diagnostics,
      ...now.diagnostics,
      ...now.skipped,
      ...old.skipped,
    ]),
  ];
  const changes: {
      method: string;
      route: string;
      field: string;
      kind: string;
    }[] = [],
    findings: Finding[] = [],
    nodes = new Map<string, Hop>(),
    edges = new Map<string, { from: string; to: string; type: string }>();
  const hop = (role: string, span: Span, revision = now.revision) => ({
    role,
    span,
    revision,
  });
  for (const r of old.routes) {
    if (
      (o.route && r.route !== o.route) ||
      (o.method && r.method !== o.method.toUpperCase())
    )
      continue;
    const { method, route } = r,
      same = now.routes.filter((x) => x.method === method && x.route === route),
      current = same[0];
    for (const f of r.fields) {
      const field = f.path,
        newField = current?.fields.find((x) => x.path === field);
      if ((o.field || o.remove) && field !== (o.field ?? o.remove)) continue;
      const kind =
        op === "plan"
          ? "field_removed"
          : op !== "analyze"
            ? "consumer"
            : !current
              ? "route_removed"
              : current.unknown
                ? "unknown"
                : !newField
                  ? "field_removed"
                  : newField.optional && !f.optional
                    ? "optional_changed"
                    : f.kind !== newField.kind
                      ? "type_changed"
                      : "";
      if (kind && op !== "graph" && op !== "consumers")
        changes.push({ method, route, field, kind });
      for (const c of now.reads.filter(
        (x) => x.path === field && match(r, x),
      )) {
        const candidates = old.routes.filter((x) => match(x, c)),
          exact = candidates.filter((x) => x.route === c.url);
        if (exact.length && route !== c.url) continue;
        const ambiguous =
          (exact.length || candidates.length) > 1 ||
          same.length > 1 ||
          c.ambiguous;
        const confidence =
          r.unknown ||
          kind === "unknown" ||
          (!current && now.diagnostics.some((x) => /Dynamic|Syntax/.test(x)))
            ? "unknown"
            : ambiguous ||
                kind === "type_changed" ||
                kind === "optional_changed"
              ? "possible"
              : "confirmed";
        const evidence = [
          hop("route", r.span, old.revision),
          hop("field", f.span, old.revision),
          ...(current ? [hop("handler", current.span)] : []),
          ...c.steps.map((s, i) =>
            hop(
              ["http", "service", "property", "template"][i],
              s,
              clients.find((x) => x.id === c.client)!.revision,
            ),
          ),
        ];
        evidence.splice(
          4 + (current ? 1 : 0),
          0,
          ...(c.operators ?? []).map((s) =>
            hop("rxjs", s, clients.find((x) => x.id === c.client)!.revision),
          ),
        );
        let prev = "";
        for (const h of evidence) {
          const id = hash(
            JSON.stringify([
              method,
              route,
              h.role,
              h.role === "field" ? field : "",
              h.span,
            ]),
          ).slice(0, 20);
          nodes.set(id, h);
          if (prev) edges.set(prev + id, { from: prev, to: id, type: h.role });
          prev = id;
        }
        if (!kind) continue;
        const id = hash(
            JSON.stringify([method, route, field, c.client, c.steps.at(-1)]),
          ).slice(0, 20),
          existing = findings.find((x) => x.id === id);
        if (existing) {
          existing.alternatives++;
          continue;
        }
        const replacements = current?.fields
          .filter(
            (x) =>
              x.kind === f.kind &&
              x.kind !== "unknown" &&
              !r.fields.some((y) => y.path === x.path),
          )
          .map((x) => ({
            field: x.path,
            sharedTokens: field
              .split(/(?=[A-Z])/)
              .filter((t) => x.path.toLowerCase().includes(t.toLowerCase())),
          }));
        findings.push(
          findingSchema.parse({
            id,
            method,
            route,
            field,
            client: c.client,
            kind,
            confidence,
            evidence,
            alternatives: 0,
            reason: ambiguous
              ? "Multiple paths"
              : confidence === "unknown"
                ? "Incomplete contract"
                : "Static property read",
            replacements,
            suggestedTests:
              confidence === "confirmed"
                ? [
                    "Render " +
                      c.client +
                      " with the current " +
                      method +
                      " " +
                      route +
                      " response and assert " +
                      field,
                  ]
                : [],
          }),
        );
      }
    }
  }
  findings.sort(
    (a, b) =>
      a.client.localeCompare(b.client) ||
      a.route.localeCompare(b.route) ||
      a.evidence
        .at(-1)!
        .span.file.localeCompare(b.evidence.at(-1)!.span.file) ||
      a.evidence.at(-1)!.span.line - b.evidence.at(-1)!.span.line ||
      a.evidence.at(-1)!.span.column - b.evidence.at(-1)!.span.column,
  );
  if (op === "plan" && !changes.length)
    throw new Invalid("Unknown route or response field");
  if (!old.routes.length || (!now.routes.length && !now.reads.length))
    diagnostics.push("No resolvable contract or consumer");
  return {
    ...envelope(
      {
        base: old.revision,
        head: now.revision,
        digests: [old.digest, now.digest],
        clients,
      },
      cfg,
      diagnostics,
    ),
    tool: "ImpactLens",
    complete:
      !!old.routes.length &&
      !!(now.routes.length || now.reads.length) &&
      !diagnostics.some((x) =>
        /Syntax error|Invalid template|Missing client source|Missing template|^Skipped /.test(
          x,
        ),
      ),
    counts: {
      changes: changes.length,
      confirmed: findings.filter((x) => x.confidence === "confirmed").length,
      reads: now.reads.length,
      excluded: now.excluded,
    },
    failOn: cfg.failOn,
    changes,
    findings,
    coverage: now.routes.map((x) => ({
      route: x.route,
      unknown: x.unknown,
      clients: cfg.clients.map((a) => ({
        id: a.id,
        reads: now.reads.filter((c) => c.client === a.id && match(x, c)).length,
      })),
    })),
    graph:
      op === "graph"
        ? { nodes: Object.fromEntries(nodes), edges: [...edges.values()] }
        : undefined,
  };
}
export const analyze = (o: Options) => execute(o, "analyze"),
  planChange = (o: Options) => execute(o, "plan"),
  findConsumers = (o: Options) => execute(o, "consumers"),
  getGraph = (o: Options = {}) => execute(o, "graph");

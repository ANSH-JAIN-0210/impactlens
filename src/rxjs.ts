import ts from "typescript";

// Each branch maps a subtree of the output back to a subtree of an HTTP response.
export interface Branch {
  projection: string;
  target?: string;
  ambiguous?: boolean;
  operators?: ts.Node[];
}
export function follow<T extends Pick<Branch, "target" | "projection">>(
  flow: T,
  path: string,
): T | undefined {
  const target = flow.target ?? "";
  if (path.startsWith(target))
    return {
      ...flow,
      target: "",
      projection: flow.projection + path.slice(target.length),
    };
  if (target.startsWith(path))
    return { ...flow, target: target.slice(path.length) };
  return undefined;
}
function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  return node;
}
function callback(node: ts.Expression | undefined) {
  if (!node || !(ts.isArrowFunction(node) || ts.isFunctionExpression(node)))
    return;
  const body = node.body;
  if (!ts.isBlock(body))
    return { parameter: node.parameters[0]?.name, expression: unwrap(body) };
  if (
    body.statements.length === 1 &&
    ts.isReturnStatement(body.statements[0]) &&
    body.statements[0].expression
  )
    return {
      parameter: node.parameters[0]?.name,
      expression: unwrap(body.statements[0].expression),
    };
}
function property(
  node: ts.Expression,
  bindings: Map<string, string>,
): string | undefined {
  node = unwrap(node);
  if (ts.isIdentifier(node)) return bindings.get(node.text);
  if (ts.isPropertyAccessExpression(node)) {
    const base = property(node.expression, bindings);
    return base === undefined ? undefined : base + node.name.text + ".";
  }
  if (
    ts.isElementAccessExpression(node) &&
    (ts.isNumericLiteral(node.argumentExpression) ||
      ts.isStringLiteralLike(node.argumentExpression))
  ) {
    const base = property(node.expression, bindings);
    return base === undefined
      ? undefined
      : base +
          (ts.isNumericLiteral(node.argumentExpression)
            ? ""
            : node.argumentExpression.text + ".");
  }
}
function project<T extends Branch>(
  flows: T[],
  op: ts.CallExpression,
  diagnostic: (msg: string) => void,
): T[] {
  const fn = callback(op.arguments[0]),
    bindings = new Map<string, string>();
  if (!fn?.parameter) {
    diagnostic("Unresolved map callback");
    return [];
  }
  if (ts.isIdentifier(fn.parameter)) bindings.set(fn.parameter.text, "");
  else if (ts.isArrayBindingPattern(fn.parameter)) {
    fn.parameter.elements.forEach((element, index) => {
      if (
        ts.isBindingElement(element) &&
        ts.isIdentifier(element.name) &&
        !element.initializer &&
        !element.dotDotDotToken
      )
        bindings.set(element.name.text, "[" + index + "].");
    });
  } else if (ts.isObjectBindingPattern(fn.parameter)) {
    for (const p of fn.parameter.elements)
      if (ts.isIdentifier(p.name) && !p.dotDotDotToken && !p.initializer)
        bindings.set(p.name.text, (p.propertyName ?? p.name).getText() + ".");
  }
  const result: T[] = [];
  function descend(value: ts.Expression, target: string, depth: number) {
    if (depth > 12) {
      diagnostic("Projection depth limit");
      return;
    }
    const n = unwrap(value);
    if (ts.isArrayLiteralExpression(n)) {
      n.elements.forEach((x, i) =>
        descend(x, target + "[" + i + "].", depth + 1),
      );
      return;
    }
    if (ts.isObjectLiteralExpression(n)) {
      for (const p of n.properties) {
        if (
          (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
          ts.isIdentifier(p.name)
        )
          descend(
            ts.isPropertyAssignment(p) ? p.initializer : p.name,
            target + p.name.text + ".",
            depth + 1,
          );
        else diagnostic("Unsupported object projection");
      }
      return;
    }
    const path = property(n, bindings);
    if (path === undefined) {
      diagnostic("Unsupported map expression");
      return;
    }
    for (const f of flows) {
      const next = follow(f, path);
      if (next) result.push({ ...next, target: target + (next.target ?? "") });
    }
  }
  descend(fn.expression, "", 0);
  return result;
}
const passThrough = new Set([
  "filter",
  "tap",
  "take",
  "takeUntil",
  "takeWhile",
  "first",
  "last",
  "skip",
  "distinctUntilChanged",
  "debounceTime",
  "throttleTime",
  "delay",
  "share",
  "shareReplay",
  "retry",
  "finalize",
  "observeOn",
  "subscribeOn",
]);
const flatten = new Set(["switchMap", "mergeMap", "concatMap", "exhaustMap"]);
type Resolve<T> = (node: ts.CallExpression) => T[];
export function trace<T extends Branch>(
  input: ts.Expression,
  resolve: Resolve<T>,
  aliases: Map<string, string>,
  diagnostic: (msg: string) => void,
  depth = 0,
): T[] {
  if (depth > 24) {
    diagnostic("Pipeline depth limit");
    return [];
  }
  const node = unwrap(input);
  if (!ts.isCallExpression(node)) return [];
  const expr = node.expression;
  const name = (x: ts.Expression) =>
    ts.isIdentifier(x)
      ? (aliases.get(x.text) ?? x.text)
      : ts.isPropertyAccessExpression(x)
        ? x.name.text
        : "";
  const recurse = (n: ts.Expression) =>
    trace(n, resolve, aliases, diagnostic, depth + 1);
  const operation = name(expr);
  if (operation === "combineLatest" || operation === "forkJoin") {
    const arg = node.arguments[0];
    if (arg && ts.isArrayLiteralExpression(arg))
      return arg.elements.flatMap((item, index) =>
        recurse(item).map((f) => ({
          ...f,
          target: "[" + index + "]." + (f.target ?? ""),
          operators: [...(f.operators ?? []), node],
        })),
      );
    if (!arg || !ts.isObjectLiteralExpression(arg)) {
      diagnostic("Use a named object for " + operation);
      return [];
    }
    return arg.properties.flatMap((p) => {
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) {
        diagnostic("Unsupported " + operation + " member");
        return [];
      }
      return recurse(p.initializer).map((f) => ({
        ...f,
        target: p.name.getText() + "." + (f.target ?? ""),
        operators: [...(f.operators ?? []), node],
      }));
    });
  }
  if (operation === "merge" || operation === "concat")
    return node.arguments.flatMap(recurse).map((f) => ({
      ...f,
      ambiguous: true,
      operators: [...(f.operators ?? []), node],
    }));
  if (operation !== "pipe" || !ts.isPropertyAccessExpression(expr))
    return resolve(node);
  let flows = recurse(expr.expression);
  for (const op of node.arguments) {
    if (!ts.isCallExpression(op)) {
      diagnostic("Unresolved pipe operator");
      return [];
    }
    const kind = name(op.expression);
    if (kind === "withLatestFrom" || kind === "combineLatestWith") {
      flows = [flows, ...op.arguments.map(recurse)].flatMap((branches, index) =>
        branches.map((f) => ({
          ...f,
          target: "[" + index + "]." + (f.target ?? ""),
        })),
      );
    } else if (flatten.has(kind)) {
      const fn = callback(op.arguments[0]);
      if (!fn || op.arguments.length > 1) {
        diagnostic("Unsupported " + kind + " callback");
        return [];
      }
      flows = recurse(fn.expression);
      if (!flows.length) diagnostic("Unresolved " + kind + " result");
    } else if (kind === "map") flows = project(flows, op, diagnostic);
    else if (kind === "pluck" && op.arguments.every(ts.isStringLiteralLike)) {
      const path = op.arguments
        .map((x) => (x as ts.StringLiteralLike).text + ".")
        .join("");
      flows = flows.flatMap((f) => follow(f, path) ?? []);
    } else if (!passThrough.has(kind)) {
      diagnostic("Unsupported operator " + kind);
      return [];
    }
    flows = flows.map((f) => ({
      ...f,
      operators: [...(f.operators ?? []), op],
    }));
    if (flows.length > 128) {
      diagnostic("Branch limit");
      return [];
    }
  }
  return flows;
}

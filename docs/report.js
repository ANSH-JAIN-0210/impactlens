import {
  el,
  box,
  summary,
  figures,
  status,
  explorer,
  raw,
  badge,
} from "./viewer.js";
export const samples = [
  { file: "breaking.json", label: "Subscription API · Before migration" },
  { file: "repair.json", label: "Subscription API · After migration" },
  { file: "rxjs.json", label: "RxJS · Two joined responses" },
];
const labels = {
  route: "Express route",
  field: "Original field",
  handler: "Current handler",
  http: "HTTP request",
  service: "Service method",
  rxjs: "RxJS operator",
  property: "Component property",
  template: "Template read",
};
const location = (s) => s.file + ":" + s.line + ":" + s.column;
function repair(field) {
  const lines = {
    subscriptionId: [
      "{{ subscription.subscriptionId }}",
      "{{ subscription.subscriptionCode }}",
    ],
    isActive: [
      '[disabled]="!subscription.isActive"',
      "[disabled]=\"subscription.status !== 'ACTIVE'\"",
    ],
  }[field];
  if (!lines) return;
  const node = el("details");
  node.open = true;
  node.append(
    el("summary", "Template migration"),
    el("pre", "−  " + lines[0], "bad"),
    el("pre", "+  " + lines[1], "good"),
  );
  return node;
}
function trace({ finding: f }, index) {
  const node = box(
    "",
    el("div", f.method + "  " + f.route, "mono route"),
    el("h2", f.field),
    el("p", f.client + " · " + f.reason, "muted"),
  );
  const path = el("ol", "", "path");
  for (const h of f.evidence) {
    const item = el("li");
    const source = el("code", location(h.span));
    source.title =
      h.revision + " · ends at " + h.span.endLine + ":" + h.span.endColumn;
    item.append(el("span", labels[h.role] ?? h.role), source);
    path.append(item);
  }
  node.append(path);
  const patch = index === 0 ? repair(f.field) : null;
  if (patch) node.append(patch);
  if (f.replacements?.length) {
    const d = el("details");
    d.append(el("summary", "Replacement candidates"));
    for (const x of f.replacements)
      d.append(
        el(
          "p",
          x.field +
            (x.cosine == null ? "" : " · cosine " + x.cosine.toFixed(3)),
        ),
      );
    node.append(d);
  }
  if (f.suggestedTests?.length) {
    const d = el("details");
    d.append(el("summary", "Suggested regression checks"));
    for (const text of f.suggestedTests) d.append(el("p", text));
    node.append(d);
  }
  node.append(raw(f));
  return node;
}
export function display(r, index) {
  if (
    !Array.isArray(r.findings) ||
    !Array.isArray(r.changes) ||
    !r.input?.head ||
    r.findings.some(
      (f) => !f.evidence?.length || !f.evidence.every((h) => h.span?.file),
    )
  )
    throw Error();
  const c = r.counts;
  const title = !r.complete
    ? "Incomplete scan"
    : c.confirmed
      ? c.confirmed + " affected " + (c.confirmed === 1 ? "read" : "reads")
      : r.findings.length
        ? "Review needed"
        : "No outstanding reads";
  summary(
    r.complete ? "Analysis complete" : "Review diagnostics",
    "",
    title,
    index === 1
      ? "The UI now uses the new response fields. Both API changes remain in the comparison."
      : index === 2
        ? "Two HTTP responses feed a single view model. Select a field to trace its origin."
        : index === 0
          ? "Two removed fields are still referenced in the subscription template."
          : "Review each finding and its source locations.",
    figures([
      [c.changes, "API changes"],
      [c.reads, "Template reads"],
      [c.confirmed, "Confirmed"],
    ]),
  );
  status(
    "Base " +
      r.input.base.slice(0, 8) +
      "  →  " +
      r.input.head.slice(0, 8) +
      " · " +
      r.input.clients.length +
      " client" +
      (r.input.clients.length === 1 ? "" : "s"),
    index >= 0
      ? [
          "View fixture ↗",
          "https://github.com/ANSH-JAIN-0210/impactlens/blob/main/" +
            (index === 2 ? "rxjs.test.mjs" : "demo.mjs"),
        ]
      : null,
  );
  const rows = r.findings.map((f) => ({
    title: f.field,
    subtitle: location(f.evidence.at(-1).span),
    label: f.confidence[0].toUpperCase() + f.confidence.slice(1),
    kind: f.confidence,
    color: f.confidence === "confirmed" ? "bad" : "warn",
    search: f.route + " " + f.client,
    finding: f,
  }));
  if (rows.length)
    explorer(
      "Findings",
      rows,
      [
        ["", "All findings"],
        ["confirmed", "Confirmed"],
        ["possible", "Possible"],
        ["unknown", "Unknown"],
      ],
      (x) => trace(x, index),
      "No findings",
    );
  const changes = box("panel section", el("h2", "API changes"));
  for (const change of r.changes) {
    const row = box(
      "smallrow",
      el("code", change.method + " " + change.route),
      el("span", change.field),
    );
    row.style.marginTop = "12px";
    changes.append(box("", row, badge(change.kind.replaceAll("_", " "))));
    if (index === 1) changes.append(repair(change.field));
  }
  if (!r.changes.length)
    changes.append(el("p", "No contract changes recorded.", "muted"));
  changes.append(raw(r));
  const target = document.querySelector("#workspace .grid > .panel");
  if (target) {
    const stack = box("stack");
    target.replaceWith(stack);
    stack.append(target, changes);
  } else document.querySelector("#workspace").append(changes);
}

import { z } from "zod";
const number = z.number().int().nonnegative();
const position = number.min(1);
const span = z.strictObject({
  root: z.string(),
  file: z.string(),
  line: position,
  column: position,
  endLine: position,
  endColumn: position,
});
const evidence = z.strictObject({
  role: z.enum([
    "route",
    "field",
    "handler",
    "http",
    "service",
    "rxjs",
    "property",
    "template",
  ]),
  span,
  revision: z.string(),
});
const change = z.object({
  method: z.string(),
  route: z.string(),
  field: z.string(),
  kind: z.enum([
    "field_removed",
    "route_removed",
    "type_changed",
    "optional_changed",
    "unknown",
    "consumer",
  ]),
});
export const findingSchema = change.extend({
  id: z.string(),
  client: z.string(),
  confidence: z.enum(["confirmed", "possible", "unknown"]),
  reason: z.string(),
  evidence: z.array(evidence).min(1),
  alternatives: number,
  suggestedTests: z.array(z.string()),
  replacements: z
    .array(
      z.object({
        field: z.string(),
        sharedTokens: z.array(z.string()),
        cosine: z.number().optional(),
      }),
    )
    .optional(),
});
export type Finding = z.infer<typeof findingSchema>;
export const reportSchema = z.object({
  schemaVersion: z.literal(1),
  toolVersion: z.string(),
  runId: z.uuid(),
  timestamp: z.iso.datetime(),
  input: z.object({
    base: z.string(),
    head: z.string(),
    digests: z.array(z.string()),
    clients: z.array(
      z.object({
        id: z.string(),
        root: z.string(),
        revision: z.string(),
        digest: z.string(),
      }),
    ),
  }),
  inputDigest: z.string(),
  configurationDigest: z.string(),
  mode: z.string(),
  complete: z.boolean(),
  diagnostics: z.array(z.string()),
  tool: z.literal("ImpactLens"),
  counts: z.object({
    changes: number,
    confirmed: number,
    reads: number,
    excluded: number,
  }),
  failOn: z.enum(["confirmed", "none"]),
  changes: z.array(change),
  findings: z.array(findingSchema),
  coverage: z.array(
    z.object({
      route: z.string(),
      unknown: z.boolean(),
      clients: z.array(z.object({ id: z.string(), reads: number })),
    }),
  ),
  graph: z
    .object({
      nodes: z.record(z.string(), evidence),
      edges: z.array(
        z.object({ from: z.string(), to: z.string(), type: z.string() }),
      ),
    })
    .optional(),
});

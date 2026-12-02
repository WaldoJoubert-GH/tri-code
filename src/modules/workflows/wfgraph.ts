// Where a Workflow's nodes and arrows go: ELK's layered layout, with orthogonal (right-angle) arrows.
// Next arrows alone set the order, so a run reads from its first node at the top to its last at the bottom. Nothing is positioned by hand, so nothing about layout is stored.

import type { ELK, ElkNode } from "elkjs/lib/elk.bundled.js";
import { type Workflow, firstNode } from "./workflow";

export const NODE_W = 200;
export const NODE_H = 48;

export type Pt = { x: number; y: number };
export interface PlacedNode { id: string; x: number; y: number }
export interface PlacedEdge { from: string; to: string; fail: boolean; points: Pt[]; label?: Pt & { text: string } }
export interface Placed { width: number; height: number; nodes: PlacedNode[]; edges: PlacedEdge[] }

// ELK is ~1.5 MB: loaded the first time a Workflow is laid out, not at startup.
let elk: Promise<ELK> | undefined;
const getElk = () => (elk ??= import("elkjs/lib/elk.bundled.js").then((m) => new m.default()));

export const failLabel = (max: number) => `fail, max ${max}`;

/** Node names as a run meets them: the first and what follows it, then any not joined to it. `last` ends
 *  the run, and `loose` starts each of the rest. */
function runOrder(wf: Workflow, ids: string[], next: { from: string; to: string }[]): { order: string[]; last?: string; loose: string[] } {
  const seen = new Set<string>();
  const walk = (from: string) => {
    const stack = [from];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...next.filter((e) => e.from === id).map((e) => e.to).reverse());
    }
  };
  const first = firstNode(wf) ?? ids[0];
  if (first === undefined) return { order: [], loose: [] };
  walk(first);
  const last = [...seen].at(-1);
  // One that leads into the run already has its place above it.
  const joins = (id: string) => {
    const reach = new Set([id]);
    for (const r of reach) for (const e of next) if (e.from === r) reach.add(e.to);
    return [...reach].some((r) => main.has(r));
  };
  const main = new Set(seen);
  const roots = ids.filter((id) => !main.has(id) && !next.some((e) => e.to === id));
  const loose = roots.filter((id) => !joins(id));
  for (const id of [...roots, ...ids]) walk(id);
  return { order: [...seen], last, loose };
}

export async function layoutWorkflow(wf: Workflow): Promise<Placed> {
  const ids = new Set(wf.nodes.map((n) => n.id));
  // An arrow to a node that isn't there is a problem the inspector shows; ELK can't lay it out.
  const edges = wf.edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const { order, last, loose } = runOrder(wf, [...ids], edges.filter((e) => !e.on));
  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered", "elk.direction": "DOWN", "elk.edgeRouting": "ORTHOGONAL",
      "elk.layered.spacing.nodeNodeBetweenLayers": "36", "elk.spacing.nodeNode": "60",
      "elk.spacing.edgeNode": "20", "elk.spacing.edgeEdge": "14", "elk.spacing.edgeLabel": "4",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF", "elk.padding": "[top=28,left=40,bottom=28,right=40]",
    },
    children: order.map((id) => ({ id, width: NODE_W, height: NODE_H })),
    // A fail arrow is laid out from the node it goes back to, and turned round after: as it is, it would
    // be a loop, which ELK breaks by moving nodes out of order.
    edges: edges.map((e, i) => ({
      id: `e${i}`, sources: [e.on ? e.to : e.from], targets: [e.on ? e.from : e.to],
      labels: e.on ? [{ text: failLabel(e.max ?? 1), width: failLabel(e.max ?? 1).length * 6.2, height: 12 }] : [],
    })),
  };
  // Never drawn: what isn't joined up yet goes below the run, so the top is where it starts.
  if (last !== undefined) graph.edges!.push(...loose.map((id, i) => ({ id: `below${i}`, sources: [last], targets: [id] })));
  const res: ElkNode = await (await getElk()).layout(graph);
  return {
    width: res.width ?? 0,
    height: res.height ?? 0,
    nodes: (res.children ?? []).map((c) => ({ id: c.id, x: c.x ?? 0, y: c.y ?? 0 })),
    edges: (res.edges ?? []).filter((e) => !e.id.startsWith("below")).map((e) => {
      const src = edges[Number(e.id.slice(1))];
      const points = (e.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]);
      if (src.on) points.reverse();
      const l = e.labels?.[0];
      return { from: src.from, to: src.to, fail: src.on === "fail", points, ...(l ? { label: { x: l.x ?? 0, y: l.y ?? 0, text: l.text ?? "" } } : {}) };
    }),
  };
}

/** An arrow as an SVG path that stops at the arrowhead's base, and the head as a triangle at the end. */
export function arrowPath(points: Pt[], len = 7, half = 4): { d: string; head: string } {
  if (points.length < 2) return { d: "", head: "" };
  const end = points[points.length - 1], prev = points[points.length - 2];
  const dx = Math.sign(end.x - prev.x), dy = Math.sign(end.y - prev.y);
  const base = { x: end.x - dx * len, y: end.y - dy * len };
  const line = [...points.slice(0, -1), base];
  return {
    d: "M" + line.map((p) => `${p.x} ${p.y}`).join(" L"),
    head: `${end.x},${end.y} ${base.x - dy * half},${base.y + dx * half} ${base.x + dy * half},${base.y - dx * half}`,
  };
}

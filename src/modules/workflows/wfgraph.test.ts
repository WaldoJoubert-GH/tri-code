// bun test: Workflow layout (wfgraph.ts): ELK places every node, and arrows only turn at right angles.

import { describe, expect, test } from "bun:test";
import { arrowPath, layoutWorkflow } from "./wfgraph";
import type { Workflow } from "./workflow";

const wf: Workflow = {
  name: "t", inputs: {},
  nodes: [
    { id: "a", kind: "shell", run: "" },
    { id: "b", kind: "agent", agent: "claude", window: "new", prompt: "", returns: [] },
    { id: "c", kind: "you", ask: "", open: null, choices: null },
  ],
  edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a", on: "fail", max: 3 }, { from: "c", to: "gone" }],
};

describe("layoutWorkflow", () => {
  test("places every node top to bottom and routes every real arrow at right angles", async () => {
    const g = await layoutWorkflow(wf);
    const y = Object.fromEntries(g.nodes.map((n) => [n.id, n.y]));
    expect(Object.keys(y).sort()).toEqual(["a", "b", "c"]);
    expect(y.a).toBeLessThan(y.b);
    expect(y.b).toBeLessThan(y.c);
    // The arrow to a missing node is left out.
    expect(g.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["a>b", "b>c", "c>a"]);
    for (const e of g.edges) {
      expect(e.points.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < e.points.length; i++) {
        const [p, q] = [e.points[i - 1], e.points[i]];
        expect(p.x === q.x || p.y === q.y).toBe(true);
      }
    }
    const back = g.edges.find((e) => e.fail)!;
    expect(back.label?.text).toBe("fail, max 3");
  });
});

describe("top to bottom", () => {
  const ids = ["worktree", "design", "approve", "build", "checks", "try", "ship"];
  const next = ids.slice(1).map((to, i) => ({ from: ids[i], to }));
  const fails = [["approve", "design"], ["checks", "build"], ["try", "build"], ["ship", "worktree"]].map(([from, to]) => ({ from, to, on: "fail" as const, max: 3 }));
  const make = (names: string[], edges: Workflow["edges"]): Workflow =>
    ({ name: "t", trigger: "manual", nodes: names.map((id) => ({ id, kind: "shell", run: "" })), edges });
  const order = async (w: Workflow) => {
    const g = await layoutWorkflow(w);
    return { g, down: g.nodes.toSorted((a, b) => a.y - b.y).map((n) => n.id) };
  };

  test("a run reads downwards whatever the fail arrows, or the order nodes and arrows were made in", async () => {
    for (const names of [ids, ids.toReversed(), [...ids.slice(1), "worktree"]]) {
      for (const edges of [[...next, ...fails], [...fails, ...next]]) {
        const { g, down } = await order(make(names, edges));
        expect(down).toEqual(ids);
        expect(new Set(g.nodes.map((n) => n.y)).size).toBe(ids.length);
      }
    }
  });

  test("a fail arrow still points at the node it goes back to", async () => {
    const { g } = await order(make(ids, [...fails, ...next]));
    const at = Object.fromEntries(g.nodes.map((n) => [n.id, n.y]));
    const back = g.edges.filter((e) => e.fail);
    expect(back.map((e) => `${e.from}>${e.to}`)).toEqual(fails.map((e) => `${e.from}>${e.to}`));
    for (const e of back) {
      const [s, end] = [e.points[0], e.points.at(-1)!];
      expect(s.y).toBeCloseTo(at[e.from]);
      expect(end.y).toBeCloseTo(at[e.to] + 48);
    }
  });

  test("nodes not joined up yet go below the run, and add no arrows", async () => {
    const { g, down } = await order(make([...ids, "loose", "loose-2"], [...fails, ...next]));
    expect(down.slice(0, ids.length)).toEqual(ids);
    expect(g.edges).toHaveLength(next.length + fails.length);
  });
});

describe("arrowPath", () => {
  test("stops the line at the head's base and points the head along the last segment", () => {
    const { d, head } = arrowPath([{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 30, y: 20 }], 7, 4);
    expect(d).toBe("M0 0 L0 20 L23 20");
    expect(head).toBe("30,20 23,24 23,16");
  });
});

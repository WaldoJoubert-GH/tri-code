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

describe("arrowPath", () => {
  test("stops the line at the head's base and points the head along the last segment", () => {
    const { d, head } = arrowPath([{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 30, y: 20 }], 7, 4);
    expect(d).toBe("M0 0 L0 20 L23 20");
    expect(head).toBe("30,20 23,24 23,16");
  });
});

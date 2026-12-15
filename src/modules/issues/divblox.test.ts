// bun test: Divblox tickets in the issues panel (src/modules/issues/issues.ts): how Delivery lists
// become States, the Slug-ID, the list order, In Progress by tracking flag, and the brief Send to
// agent pastes.

import { describe, expect, test } from "bun:test";
import {
  type DevState, type DivbloxIssue, type DivbloxList, agentBrief, divbloxGroup, divbloxStates, isActive, shownIssues, slugOf, stateOf,
} from "./issues";

const list = (id: number, name: string, section: string, flags: Partial<DivbloxList> = {}): DivbloxList => ({
  id, name, section, in_progress: false, work_done: false, work_released: false, testing_failed: false, testing_passed: false, ...flags,
});

// The Demo Project board's shape: two lists named "In Progress", in different sections.
const lists = [
  list(1, "Backlog", "Planning"),
  list(2, "Current Iteration", "Execution"),
  list(3, "In Progress", "Execution", { in_progress: true }),
  list(4, "Complete", "Execution", { work_done: true }),
  list(5, "In Progress", "Internal Testing"),
  list(6, "Failed", "Internal Testing", { testing_failed: true }),
  list(7, "Released", "Release", { work_released: true }),
];

const ticket = (id: number, list_id: number, over: Partial<DivbloxIssue> = {}): DivbloxIssue => ({
  source: "divblox", id, guid: `g${id}`, title: `Ticket ${id}`, list_id, link: `https://web.divblox.app/#/delivery/g${id}`, detailed: true, ...over,
});

const state = (issues: DivbloxIssue[], over: Partial<DevState> = {}): DevState => ({
  loaded: true, loading: false, connected: true, hostToken: false,
  config: { sources: ["divblox"], divblox: { project_id: 764, project_name: "Demo Project" } },
  issues, states: [], labels: [], githubLabels: [], members: [], githubMembers: [],
  divbloxLists: lists, divbloxTags: [{ id: "1692", name: "Delivery", color: "#7aa2f7" }, { id: "1726", name: "Bug", color: "#f7768e" }],
  localNext: 1, timeEntries: [], syncing: false,
  ...over,
});

describe("Delivery lists as States", () => {
  test("tracking flags pick the State Group, not list names", () => {
    expect(lists.map(divbloxGroup)).toEqual(["backlog", "unstarted", "started", "completed", "unstarted", "started", "completed"]);
  });

  test("a list name used in two sections carries its section", () => {
    expect(divbloxStates(lists).map((s) => s.name)).toContain("Internal Testing › In Progress");
    expect(divbloxStates(lists).map((s) => s.name)).toContain("Execution › In Progress");
    expect(divbloxStates(lists).map((s) => s.name)).toContain("Backlog");
  });

  test("a ticket's State is its list, and done lists are not active", () => {
    const s = state([]);
    expect(stateOf(s, ticket(1, 3))?.group).toBe("started");
    expect(isActive(s, ticket(1, 2))).toBe(true);
    expect(isActive(s, ticket(1, 7))).toBe(false);
  });
});

describe("the list", () => {
  test("Slug-ID is DX-<id>, or the project's prefix", () => {
    expect(slugOf(state([]), ticket(41078, 1))).toBe("DX-41078");
    expect(slugOf(state([], { config: { sources: ["divblox"], divblox: { project_id: 1, prefix: "DEMO" } } }), ticket(5, 1))).toBe("DEMO-5");
  });

  test("tickets have no dates, so newest first goes by id", () => {
    const shown = shownIssues(state([ticket(10, 2), ticket(30, 2), ticket(20, 2)]), { src: "all", status: "open", sort: "newest", q: "" });
    expect(shown.map((i) => (i as DivbloxIssue).id)).toEqual([30, 20, 10]);
  });

  test("search matches tag and assignee names", () => {
    const t = ticket(1, 2, { labels: ["1726"], assignees: [{ id: "101", name: "Tyrique de Bruin" }] });
    const v = { src: "all" as const, status: "open" as const, sort: "newest" as const };
    expect(shownIssues(state([t]), { ...v, q: "bug" })).toHaveLength(1);
    expect(shownIssues(state([t]), { ...v, q: "tyrique" })).toHaveLength(1);
    expect(shownIssues(state([t]), { ...v, q: "nope" })).toHaveLength(0);
  });
});

describe("agentBrief", () => {
  test("heading, facts, link, description, checklists as task items, then the instruction", () => {
    const t = ticket(40547, 3, {
      title: "Archive the whole list",
      points: 8,
      actual: 2.5,
      labels: ["1692", "1726"],
      assignees: [{ id: "101", name: "Tyrique de Bruin" }],
      description: "## Why\nOps asked for it.",
      checklists: [
        { name: "Acceptance", items: [{ text: "Archive button on the list menu", checked: true }, { text: "Undo for 10s", checked: false }] },
        { name: "Empty", items: [] },
      ],
    });
    expect(agentBrief(state([t]), t)).toBe([
      "# DX-40547 · Archive the whole list",
      "",
      "List: Execution › In Progress · Points: 8 · Actual: 2.5 · Tags: Delivery, Bug · Assignees: Tyrique de Bruin",
      "Divblox: https://web.divblox.app/#/delivery/g40547",
      "",
      "## Description",
      "",
      "## Why\nOps asked for it.",
      "",
      "## Checklists",
      "",
      "### Acceptance",
      "- [x] Archive button on the list menu",
      "- [ ] Undo for 10s",
      "",
      "Work on this ticket. Use the Divblox MCP for anything else on it (project 764, ticket guid g40547).",
    ].join("\n"));
  });

  test("a bare ticket says it has no description and leaves out empty facts", () => {
    const brief = agentBrief(state([]), ticket(7, 1));
    expect(brief).toContain("List: Planning › Backlog\nDivblox:");
    expect(brief).toContain("_No description._");
    expect(brief).not.toContain("Checklists");
  });
});

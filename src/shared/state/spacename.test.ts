// bun test: naming a workspace (state.setSpaceName) keeps the name until it is cleared, and
// migrate carries it across a restart.

import { beforeEach, describe, expect, test } from "bun:test";
import { type Project, SPACE_NAME_MAX, app, migrate, setApp, setSpaceName, spaceLabel } from "./state";

const space = () => ({ layout: "master", ratio: 0.55 });
const project = () =>
  ({ id: "p", name: "p", host: "local", path: "~", tabs: [], ws: 0, spaces: [space(), space(), space(), space()] }) as unknown as Project;
const p = () => app.projects[0];

beforeEach(() => setApp("projects", [project()]));

describe("workspace names", () => {
  test("a name is trimmed, labelled after the number, and only on its workspace", () => {
    setSpaceName("p", 1, "  web ");
    expect(p().spaces[1].name).toBe("web");
    expect(spaceLabel(p(), 1)).toBe("2 · web");
    expect(spaceLabel(p(), 0)).toBe("1");
  });

  test("blank or only spaces clears it", () => {
    setSpaceName("p", 0, "api");
    setSpaceName("p", 0, "   ");
    expect(p().spaces[0].name).toBeUndefined();
    expect(spaceLabel(p(), 0)).toBe("1");
  });

  test("a long name is cut", () => {
    setSpaceName("p", 0, "x".repeat(40));
    expect(p().spaces[0].name).toHaveLength(SPACE_NAME_MAX);
  });

  test("it survives a save and load", () => {
    setSpaceName("p", 2, "infra");
    const back = migrate(JSON.parse(JSON.stringify({ projects: app.projects })));
    expect(back.projects[0].spaces[2].name).toBe("infra");
  });
});

import { describe, expect, test } from "bun:test";
import { namesWindows, parseNames, pickName } from "./agentnames";

describe("pickName", () => {
  test("takes the first name no window has", () => {
    expect(pickName(["Ada", "Grace", "Linus"], [], "claude", 0)).toBe("Ada");
    expect(pickName(["Ada", "Grace", "Linus"], ["Ada", "pi"], "claude", 1)).toBe("Grace");
  });
  test("a closed window's name is free again", () => {
    expect(pickName(["Ada", "Grace", "Linus"], ["Grace"], "claude", 1)).toBe("Ada");
  });
  test("ignores case", () => {
    expect(pickName(["Ada", "Grace"], ["ada"], "claude", 1)).toBe("Grace");
  });
  test("numbers the Command once the list is used up", () => {
    expect(pickName(["Ada", "Grace"], ["Ada", "Grace"], "claude", 2)).toBe("claude 3");
    expect(pickName(["Ada"], ["Ada", "claude 2"], "claude", 1)).toBe("claude 3");
    expect(pickName([], [], "claude", 0)).toBe("claude");
    expect(pickName([], ["claude"], "claude", 1)).toBe("claude 2");
  });
});

describe("namesWindows", () => {
  test("claude and pi by default, not shells or web apps", () => {
    expect(namesWindows({ id: "claude", command: "claude" })).toBe(true);
    expect(namesWindows({ id: "pi", command: "pi --continue" })).toBe(true);
    expect(namesWindows({ id: "shell", command: "" })).toBe(false);
    expect(namesWindows({ id: "dev", command: "bun dev" })).toBe(false);
    expect(namesWindows({ id: "web", command: "claude", url: "" })).toBe(false);
  });
  test("a tick overrides the default", () => {
    expect(namesWindows({ id: "shell", command: "" }, { shell: true })).toBe(true);
    expect(namesWindows({ id: "claude", command: "claude" }, { claude: false })).toBe(false);
  });
});

describe("parseNames", () => {
  test("splits on commas and lines, trims, drops blanks and repeats", () => {
    expect(parseNames("Ada, Grace,\n Linus ,, ada\n")).toEqual(["Ada", "Grace", "Linus"]);
  });
  test("keeps names with spaces", () => {
    expect(parseNames("Big Bird, frontend")).toEqual(["Big Bird", "frontend"]);
  });
});

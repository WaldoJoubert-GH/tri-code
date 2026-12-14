import { describe, expect, test } from "bun:test";
import { quotePath } from "./quotepath";

describe("quotePath", () => {
  test("a plain path stays bare", () => {
    expect(quotePath("C:\\Users\\me\\spec.pdf")).toBe("C:\\Users\\me\\spec.pdf");
  });
  test("a path with a space or shell character is quoted", () => {
    expect(quotePath("C:\\My Docs\\spec.pdf")).toBe('"C:\\My Docs\\spec.pdf"');
    expect(quotePath("C:\\a&b\\x.pdf")).toBe('"C:\\a&b\\x.pdf"');
  });
});

import { describe, expect, test } from "bun:test";
import { type Msg, dayOf, firstUnread, initials, partsOf, placeOf, quoted, said, sizeOf, titleFrom, whenOf } from "./whatsappdata";

const msg = (o: Partial<Msg> = {}): Msg => ({
  id: "a", chat: "c", seq: 1, me: false, who: "Priya", from: "p", at: new Date(2026, 11, 28, 9, 5).getTime(), kind: "text", text: "hi", file: null, size: null,
  secs: null, width: null, height: null, thumb: null, quote: null, status: 2, edited: false, ...o,
});

describe("WhatsApp messages", () => {
  test("one line says the text, else what it is", () => {
    expect(said(msg())).toBe("hi");
    expect(said(msg({ kind: "image", text: "" }))).toBe("Photo");
    expect(said(msg({ kind: "file", text: "", file: "a.pdf" }))).toBe("a.pdf");
  });

  test("names and sizes", () => {
    expect(initials("Checkout launch team")).toBe("CL");
    expect(initials("+27 82")).toBe("28");
    expect(initials("...")).toBe("?");
    expect([sizeOf(900), sizeOf(214_000), sizeOf(2_500_000)]).toEqual(["900 B", "214 KB", "2.5 MB"]);
  });

  test("days count midnights, not 24 hours", () => {
    const now = new Date(2026, 11, 28, 0, 30).getTime();
    expect(dayOf(new Date(2026, 11, 28, 0, 1).getTime(), now)).toBe("Today");
    expect(dayOf(new Date(2026, 11, 27, 23, 59).getTime(), now)).toBe("Yesterday");
    expect(dayOf(new Date(2026, 11, 24).getTime(), now)).toBe("Thursday");
    expect(dayOf(new Date(2026, 10, 2).getTime(), now)).toBe("November 2");
    expect(dayOf(new Date(2025, 10, 2).getTime(), now)).toBe("November 2, 2025");
    expect(whenOf(new Date(2026, 11, 27).getTime(), now)).toBe("Yesterday");
  });

  test("a message carries on the one before from the same person, the same day", () => {
    const a = msg();
    expect(placeOf(a, undefined)).toEqual({ day: true, cont: false });
    expect(placeOf(msg({ id: "b" }), a)).toEqual({ day: false, cont: true });
    expect(placeOf(msg({ id: "b", who: "Marco" }), a).cont).toBe(false);
    expect(placeOf(msg({ id: "b", at: a.at + 86_400_000 }), a)).toEqual({ day: true, cont: false });
  });

  test("the first unread message skips your own", () => {
    const list = [msg({ id: "1" }), msg({ id: "2" }), msg({ id: "3", me: true }), msg({ id: "4" })];
    expect(firstUnread(list, 2)).toBe("2");
    expect(firstUnread(list, 0)).toBeUndefined();
    expect(firstUnread(list, 9)).toBe("1");
  });

  test("links and WhatsApp's formatting", () => {
    expect(partsOf("see https://a.co/x_y_z. *now* ok")).toEqual([
      { text: "see " }, { text: "https://a.co/x_y_z", url: "https://a.co/x_y_z" }, { text: ". " }, { text: "now", as: "b" }, { text: " ok" },
    ]);
    expect(partsOf("2*3*4 and snake_case_name")).toEqual([{ text: "2*3*4 and snake_case_name" }]);
    expect(partsOf("`a *b*` ```c\nd```")).toEqual([{ text: "a *b*", as: "code" }, { text: " " }, { text: "c\nd", as: "code" }]);
    expect(partsOf("javascript:alert(1)")).toEqual([{ text: "javascript:alert(1)" }]);
  });

  test("what goes to an agent is quoted and can't press keys", () => {
    const out = quoted({ name: "Launch", group: true }, [msg({ text: "one\x1b[201~\rtwo" }), msg({ me: true, text: "ok" })]);
    expect(out).toBe("WhatsApp messages in Launch:\n> Priya: one [201~\n> two\n> Me: ok");
    expect(quoted({ name: "Priya", group: false }, [msg()])).toBe("WhatsApp from Priya:\n> hi");
  });

  test("an issue's title is the first line, cut at a word", () => {
    expect(titleFrom(msg({ text: "Pay button broken\nmore" }))).toBe("Pay button broken");
    const long = titleFrom(msg({ text: "word ".repeat(40) }));
    expect(long.length).toBeLessThanOrEqual(81);
    expect(long.endsWith("word…")).toBe(true);
  });
});

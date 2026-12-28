import { describe, expect, test } from "bun:test";
import { type Account, type Msg, type Status, accountOf, colorOf, canEdit, canRevoke, doingText, matches, presenceText, spanOf, mentionAt, mentionable, toLink, dayOf, firstUnread, initials, partsOf, placeOf, quoted, said, sizeOf, titleFrom, whenOf } from "./whatsappdata";

const msg = (o: Partial<Msg> = {}): Msg => ({
  id: "a", chat: "c", seq: 1, me: false, who: "Priya", from: "p", at: new Date(2026, 11, 28, 9, 5).getTime(), kind: "text", text: "hi", file: null, size: null,
  secs: null, width: null, height: null, thumb: null, quote: null, status: 2, edited: false, tag: null, mentions: [], reactions: [], starred: false, pinned: false, ask: null, ...o,
});

const status = (o: Partial<Status> = {}): Status => ({ phase: "online", qr: null, code: null, error: null, syncing: null, ...o });
const account = (id: string, o: Partial<Account> = {}): Account => ({ id, name: id, icon: "house", color: "moss", hide: false, linked: true, number: null, status: status(), ...o });

describe("WhatsApp accounts", () => {
  test("a chat says which account it is in", () => {
    expect(accountOf("work/123-456@g.us")).toBe("work");
    expect(accountOf("main/2782@s.whatsapp.net\n3EB0")).toBe("main");
  });

  test("a colour is one of the theme's or any other", () => {
    expect([colorOf("moss"), colorOf("#aabbcc")]).toEqual(["var(--p-moss)", "#aabbcc"]);
  });

  test("the linking screen shows for an account being added, until the phone links it", () => {
    const main = account("main");
    const added = (s: Partial<Status>) => account("work", { linked: false, status: status(s) });
    expect(toLink([main], null)).toBeUndefined();
    expect(toLink([main, added({ phase: "connecting" })], null)?.id).toBe("work");
    expect(toLink([main, added({ phase: "ended", error: "no" })], null)?.id).toBe("work");
    expect(toLink([main, added({ phase: "connecting", syncing: 0 })], null)).toBeUndefined();
  });

  test("an account that lost its link leaves the others usable", () => {
    const lost = account("work", { status: status({ phase: "ended" }) });
    expect(toLink([account("main"), lost], null)).toBeUndefined();
    expect(toLink([account("main"), lost], "work")?.id).toBe("work");
    expect(toLink([lost], null)?.id).toBe("work");
    expect(toLink([account("main", { linked: false, status: status({ phase: "off" }) })], null)).toBeUndefined();
    expect(toLink([account("main", { linked: false, status: status({ phase: "linking" }) })], null)?.id).toBe("main");
  });

  test("a hidden message is found by its chat's name only", () => {
    const chat = { id: "main/c", name: "Priya", group: false, members: null, unread: 1, muted: false, archived: false, pinned: false, last: msg({ kind: "hidden", text: "" }) };
    expect(said(chat.last)).toBe("Message hidden");
    expect([matches(chat, "pri"), matches(chat, "hidden")]).toEqual([true, false]);
  });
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

  test("mentions stand out in the text, the longest name first", () => {
    expect(partsOf("hi @Ann B, @Ann https://a.co/@Ann @Bob", ["Ann", "Ann B"])).toEqual([
      { text: "hi " }, { text: "@Ann B", as: "at" }, { text: ", " }, { text: "@Ann", as: "at" }, { text: " " },
      { text: "https://a.co/@Ann", url: "https://a.co/@Ann" }, { text: " @Bob" },
    ]);
    expect(partsOf("@You", ["You"])).toEqual([{ text: "@You", as: "at" }]);
  });

  test("what can still be edited and deleted for everyone", () => {
    const now = 1e12, ago = (min: number, o: Partial<Msg> = {}) => msg({ me: true, at: now - min * 60_000, ...o });
    expect([ago(14), ago(16), ago(1, { me: false }), ago(1, { status: 1 }), ago(1, { kind: "image" })].map((m) => canEdit(m, now))).toEqual([true, false, false, false, false]);
    expect([ago(60), ago(61 * 60), ago(1, { me: false }), ago(1, { kind: "deleted" })].map((m) => canRevoke(m, false, now))).toEqual([true, false, false, false]);
    expect(canRevoke(ago(1, { me: false }), true, now)).toBe(true);
  });

  test("who is online and typing", () => {
    const ann = { who: "Ann", doing: "typing" as const };
    expect([doingText([], true), doingText([ann], false), doingText([ann], true), doingText([ann, { who: "Bo", doing: "recording" }], true), doingText([{ who: "Bo", doing: "recording" }], true)])
      .toEqual(["", "typing…", "Ann is typing…", "Ann and 1 more are typing…", "Bo is recording…"]);
    const now = new Date(2026, 5, 10, 12).getTime();
    expect([presenceText(undefined), presenceText({ online: true, seen: null }), presenceText({ online: false, seen: null })]).toEqual(["", "online", ""]);
    expect(presenceText({ online: false, seen: now - 3_600_000 }, now)).toStartWith("last seen today at ");
    expect(spanOf(now + 86_400_000, null, now)).toStartWith("Tomorrow at ");
    expect(spanOf(now, now + 3_600_000, now)).toMatch(/^Today at .+ to [^T]+$/);
  });

  test("a poll in one line", () => {
    expect([said(msg({ kind: "poll", text: "Lunch?" })), said(msg({ kind: "call", text: "" }))]).toEqual(["Poll: Lunch?", "Missed call"]);
  });

  test("an @ being typed offers members", () => {
    expect(mentionAt("hey @pr and", 7)).toEqual({ from: 4, q: "pr" });
    expect([mentionAt("@", 1), mentionAt("me@pr", 5), mentionAt("@pr done", 8)]).toEqual([{ from: 0, q: "" }, null, null]);
    const m = (name: string, tag: string | null = null) => ({ id: name, jid: name, name, tag, admin: false });
    const all = [m("Priya Nair"), m("+27 82"), m("Marco", "Treasurer")];
    expect(["na", "27", "tre", "x", ""].map((q) => mentionable(all, q).length)).toEqual([1, 1, 1, 0, 3]);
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

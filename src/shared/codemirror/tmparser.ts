// A TextMate grammar as a CodeMirror StreamParser: each line is tokenized by vscode-textmate and
// handed to CodeMirror one TextMate token at a time, styled by grammars.ts `styleOf`. Pure (no
// Tauri, no WASM loading), so tmparser.test.ts runs it on real grammars.

import type { StreamParser } from "@codemirror/language";
import { INITIAL, type IGrammar, type StateStack } from "vscode-textmate";
import { type Lang, styleOf } from "./grammars";

/** Longer lines are tokenized only this far. Some grammars take far longer per character on a long line
    (Zig: 70 ms for 2,000, seconds for 10,000), and LINE_MS can't stop the scan of one token. */
const MAX_LINE = 2_000;
/** A line that takes longer than this is left partly unstyled rather than freezing the editor. */
const LINE_MS = 200;

type State = { stack: StateStack; ends: number[]; styles: (string | null)[]; i: number };

/** `lineMs` 0 is no limit, for tests: a grammar's first lines are slow on a busy machine. */
export function parser(grammar: IGrammar, lang: Lang, lineMs = LINE_MS): StreamParser<State> {
  return {
    name: lang.id,
    startState: () => ({ stack: INITIAL, ends: [], styles: [], i: 0 }),
    copyState: (s) => ({ ...s }),
    blankLine: (s) => {
      s.stack = grammar.tokenizeLine("", s.stack, lineMs).ruleStack;
    },
    token(stream, s) {
      if (stream.sol()) {
        const line = stream.string.length > MAX_LINE ? stream.string.slice(0, MAX_LINE) : stream.string;
        const r = grammar.tokenizeLine(line, s.stack, lineMs);
        // A line cut short may end inside a string that closes further on. The state it started in is the
        // better guess for the next line.
        if (line.length === stream.string.length) s.stack = r.ruleStack;
        s.ends = r.tokens.map((_, k) => r.tokens[k + 1]?.startIndex ?? line.length);
        s.styles = r.tokens.map((t) => styleOf(t.scopes));
        s.i = 0;
      }
      while (s.i < s.ends.length && s.ends[s.i] <= stream.pos) s.i++;
      if (s.i >= s.ends.length) {
        stream.skipToEnd();
        return null;
      }
      stream.pos = s.ends[s.i];
      return s.styles[s.i++];
    },
    languageData: lang.comment ? { commentTokens: lang.comment } : {},
  };
}

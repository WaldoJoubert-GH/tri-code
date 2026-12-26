// Files dropped on a terminal window type their paths into it, as in other terminals: how an agent
// is handed a PDF or a screenshot. Where they live is asked in shared/filedrop.ts.

import { carriesFiles, canReadDrops, readDrop, startDropReader } from "../../shared/filedrop";
import { onDocuments } from "../../shared/screens";
import { quotePath } from "./quotepath";
import { focusSession, sendText } from "./terms";

/** The terminal window under a drag that carries files, or null. */
function termUnder(e: DragEvent): string | null {
  if (!carriesFiles(e)) return null;
  const win = (e.target as Element | null)?.closest?.<HTMLElement>('.win[data-kind="term"]');
  return win?.dataset.tab ?? null;
}

export function startFileDrop(): void {
  if (!canReadDrops()) return;
  startDropReader();
  // On document, so they run before App's guard on window, which then leaves them be.
  onDocuments("dragover", (e) => {
    if (!termUnder(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
  });
  onDocuments("drop", (e) => {
    const tab = termUnder(e);
    if (!tab) return;
    e.preventDefault();
    readDrop(e, (paths) => {
      if (sendText(tab, paths.map(quotePath).join(" ") + " ")) focusSession(tab);
    });
  });
}

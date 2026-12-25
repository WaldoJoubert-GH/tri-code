// Sending a window to another workspace, by key, menu, palette or a drag, or going there with it, and
// saying where it went.

import { type Project, type Tab, app, isShared, sendTo, spaceLabel, tabName, takeTo } from "../shared/state/state";
import { flash } from "../shared/ui/ui";

/** `follow`: go to the workspace with the window, rather than stay here. */
export function sendWindow(p: Project, f: Tab, i: number, follow = false) {
  if (f.space === i) return flash(`already on workspace ${spaceLabel(p, i)}`);
  // Leaving a Shared Workspace, a window about its project's folder goes back to that project, on screen or not.
  const now = (follow ? takeTo : sendTo)(p.id, f.id, i) ?? p;
  flash(`${tabName(f)} → ${isShared(i) || now.id === app.activeProject ? "" : `${now.name}, `}workspace ${spaceLabel(now, i)}`);
}

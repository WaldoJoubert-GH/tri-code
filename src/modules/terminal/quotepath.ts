/** A path as typed at a prompt: quoted when it has a space or a character a shell would read. */
export function quotePath(p: string): string {
  return /[\s"'`$&|;<>()^%!]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p;
}

import { readFileSync } from "node:fs";

/** The files inside an asar archive: header JSON after 16 bytes of sizes, file data after the header. */
export function asarEntries(
  file: string,
): { path: string; unpacked: boolean; bytes: () => Buffer }[] {
  const buf = readFileSync(file);
  const dataStart = 8 + buf.readUInt32LE(4);
  const jsonLength = buf.readUInt32LE(12);
  type Node = { files?: Record<string, Node>; offset?: string; size?: number; unpacked?: boolean };
  const tree = JSON.parse(buf.subarray(16, 16 + jsonLength).toString("utf8")) as Node;
  const entries: { path: string; unpacked: boolean; bytes: () => Buffer }[] = [];
  const visit = (node: Node, prefix: string): void => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      if (child.files) {
        visit(child, `${prefix}${name}/`);
        continue;
      }
      const start = dataStart + Number(child.offset ?? 0);
      entries.push({
        path: `${prefix}${name}`,
        unpacked: Boolean(child.unpacked),
        bytes: () => buf.subarray(start, start + (child.size ?? 0)),
      });
    }
  };
  visit(tree, "");
  return entries;
}

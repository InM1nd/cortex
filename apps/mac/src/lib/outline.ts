export interface OutlineItem {
  level: number;
  text: string;
  /** 1-based line in the Markdown source. */
  line: number;
  /** Position among headings (matches the n-th rendered heading). */
  index: number;
}

/** ATX headings (`#`…`######`) outside fenced code blocks. */
export function outline(markdown: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  let fence: string | null = null;
  markdown.split("\n").forEach((raw, i) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
    if (marker) {
      if (fence === null) fence = marker[0]!;
      else if (marker[0] === fence) fence = null;
      return;
    }
    if (fence !== null) return;
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (heading) items.push({ level: heading[1]!.length, text: heading[2]!, line: i + 1, index: items.length });
  });
  return items;
}

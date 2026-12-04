import { Linking, StyleSheet, Text, View } from "react-native";
import { colors, font, radius, space } from "../theme";

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "paragraph"; text: string };

/** Small block-level parser: headings, fenced code, lists, quotes, paragraphs. No HTML, no images. */
export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.trimStart().startsWith("```")) {
      flush();
      const code: string[] = [];
      for (i += 1; i < lines.length && !(lines[i] ?? "").trimStart().startsWith("```"); i += 1) code.push(lines[i] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]?.length ?? 1, text: heading[2] ?? "" });
    } else if (item) {
      flush();
      const ordered = item[2] !== undefined;
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[3] ?? "");
      else blocks.push({ kind: "list", ordered, items: [item[3] ?? ""] });
    } else if (line.startsWith(">")) {
      flush();
      blocks.push({ kind: "quote", text: line.replace(/^>\s?/, "") });
    } else if (line.trim() === "") {
      flush();
    } else {
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g;

function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(INLINE).map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
          return <Text key={index} style={styles.inlineCode}>{part.slice(1, -1)}</Text>;
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 3) {
          return <Text key={index} style={{ fontWeight: "700" }}>{part.slice(2, -2)}</Text>;
        }
        const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
        if (link && /^https?:\/\//.test(link[2] ?? "")) {
          return (
            <Text key={index} style={styles.link} onPress={() => void Linking.openURL(link[2] ?? "")}>
              {link[1]}
            </Text>
          );
        }
        return part;
      })}
    </>
  );
}

export function Markdown({ source }: { source: string }) {
  return (
    <View style={{ gap: space.sm }}>
      {parseMarkdown(source).map((block, index) => {
        switch (block.kind) {
          case "heading":
            return (
              <Text key={index} style={[font.heading, block.level === 1 && { fontSize: 20 }]} accessibilityRole="header">
                <Inline text={block.text} />
              </Text>
            );
          case "code":
            return (
              <View key={index} style={styles.codeBlock}>
                <Text style={font.mono} selectable>{block.text}</Text>
              </View>
            );
          case "list":
            return (
              <View key={index} style={{ gap: 2 }}>
                {block.items.map((item, n) => (
                  <View key={n} style={{ flexDirection: "row", gap: space.sm }}>
                    <Text style={[font.body, { color: colors.textMuted }]}>{block.ordered ? `${n + 1}.` : "•"}</Text>
                    <Text style={[font.body, { flex: 1 }]} selectable><Inline text={item} /></Text>
                  </View>
                ))}
              </View>
            );
          case "quote":
            return (
              <Text key={index} style={[font.body, styles.quote]} selectable><Inline text={block.text} /></Text>
            );
          case "paragraph":
            return (
              <Text key={index} style={font.body} selectable><Inline text={block.text} /></Text>
            );
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  inlineCode: { fontFamily: "monospace", backgroundColor: colors.surfaceRaised, color: colors.accent },
  link: { color: colors.accent, textDecorationLine: "underline" },
  codeBlock: { backgroundColor: colors.surfaceRaised, borderRadius: radius.sm, padding: space.md },
  quote: { borderLeftWidth: 3, borderLeftColor: colors.border, paddingLeft: space.md, color: colors.textMuted },
});

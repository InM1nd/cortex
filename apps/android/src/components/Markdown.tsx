import { useMemo } from "react";
import { Linking, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { inlineText, parseInline, parseMarkdown, type Block, type Inline as InlineNode, type ListItem } from "../lib/markdown";
import { makeStyles, useTheme } from "../state/uiStyle";
import { cardRadius, mix, monoFamily, radius, space, type Palette } from "../theme";
import { Icon } from "./ui";

function InlineNodes({ nodes }: { nodes: InlineNode[] }) {
  const styles = useStyles();
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return node.text;
      case "code":
        return <Text key={index} style={styles.inlineCode}>{node.text}</Text>;
      case "wikilink":
        return <Text key={index} style={styles.inlineCode}>{`⟦${node.text}⟧`}</Text>;
      case "strong":
        return <Text key={index} style={{ fontWeight: "700" }}><InlineNodes nodes={node.children} /></Text>;
      case "em":
        return <Text key={index} style={{ fontStyle: "italic" }}><InlineNodes nodes={node.children} /></Text>;
      case "strike":
        return <Text key={index} style={{ textDecorationLine: "line-through" }}><InlineNodes nodes={node.children} /></Text>;
      case "link":
        return (
          <Text key={index} style={styles.link} accessibilityRole="link" onPress={() => void Linking.openURL(node.url)}>
            <InlineNodes nodes={node.children} />
          </Text>
        );
    }
  });
}

function Inline({ text }: { text: string }) {
  return <InlineNodes nodes={parseInline(text)} />;
}

type ToggleTask = (taskIndex: number) => void;

function List({ items, quoted, onToggleTask }: { items: ListItem[]; quoted: boolean; onToggleTask?: ToggleTask | undefined }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={{ gap: 3 }}>
      {items.map((item, n) => (
        <View key={n} style={[styles.item, { paddingLeft: Math.min(item.depth, MAX_DEPTH) * INDENT }]}>
          {item.number !== null || !item.task ? (
            <Text style={[font.body, styles.bullet, item.task && onToggleTask && styles.taskText]}>{item.number !== null ? `${item.number}.` : "•"}</Text>
          ) : null}
          {item.task ? <Checkbox checked={item.task.checked} index={item.task.index} label={inlineText(item.text)} onToggle={onToggleTask} /> : null}
          <Text style={[font.body, { flex: 1 }, quoted && styles.quoted, item.task && onToggleTask && styles.taskText, item.task?.checked && styles.done]} selectable>
            <Inline text={item.text} />
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The box is centred on the first text line; the touch area spans the whole height of the item. */
function Checkbox({ checked, index, label, onToggle }: { checked: boolean; index: number; label: string; onToggle?: ToggleTask | undefined }) {
  const { colors, font } = useTheme();
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const box = (
    <View style={{ height: font.body.lineHeight * fontScale, justifyContent: "center" }}>
      <View style={[styles.box, checked && styles.boxChecked]}>{checked ? <Icon name="check" size={13} color={colors.accentText} /> : null}</View>
    </View>
  );
  const a11y = { accessibilityRole: "checkbox", accessibilityLabel: label || "Task", accessibilityState: { checked, disabled: !onToggle } } as const;
  if (!onToggle) {
    return (
      <View accessible {...a11y}>
        {box}
      </View>
    );
  }
  return (
    <Pressable {...a11y} onPress={() => onToggle(index)} hitSlop={TASK_SLOP} style={({ pressed }) => [styles.taskText, styles.taskTouch, pressed && { opacity: 0.5 }]}>
      {box}
    </Pressable>
  );
}

/**
 * React Native has no table layout, so each column gets one width estimated from its longest cell.
 * ponytail: average glyph width, not measured text; a cell that runs wider simply wraps.
 */
function Table({ table }: { table: Extract<Block, { kind: "table" }> }) {
  const { font } = useTheme();
  const styles = useStyles();
  const { fontScale } = useWindowDimensions();
  const rows = [table.header, ...table.rows];
  const glyph = font.bodySoft.fontSize * 0.62;
  const widths = table.align.map((_, column) => {
    const chars = Math.max(...rows.map((row) => inlineText(row[column] ?? "").length));
    return Math.ceil(Math.min(MAX_COLUMN, Math.max(MIN_COLUMN, chars * glyph + CELL_PADDING * 2 + 2)) * fontScale);
  });
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator persistentScrollbar keyboardShouldPersistTaps="handled" contentContainerStyle={styles.tableScroll}>
      <View style={styles.table} role="table">
        {rows.map((row, r) => (
          <View key={r} role="row" style={[styles.row, r === 0 ? styles.headerRow : styles.bodyRow, r > 0 && r % 2 === 0 && styles.zebra]}>
            {row.map((cell, column) => (
              <View key={column} role={r === 0 ? "columnheader" : "cell"} style={[styles.cell, { width: widths[column] }, column > 0 && styles.cellDivider]}>
                <Text style={[font.bodySoft, r === 0 && styles.headerCell, { textAlign: table.align[column] }]} selectable>
                  <Inline text={cell} />
                </Text>
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const INDENT = 20;
/** Deeper levels stop moving right, so text keeps a readable width on a phone. */
const MAX_DEPTH = 5;
const TASK_SLOP = { top: 4, bottom: 4, left: 12 };
const MIN_COLUMN = 64;
const MAX_COLUMN = 240;
const CELL_PADDING = 10;

const HEADING_SIZE = [18, 16, 14.5] as const;

/** `onToggleTask` makes task checkboxes tappable; pair it with `toggleMarkdownTask`. Without it they are read-only. */
export function Markdown({ source, onToggleTask }: { source: string; onToggleTask?: ToggleTask | undefined }) {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return <Blocks blocks={blocks} onToggleTask={onToggleTask} />;
}

function Blocks({ blocks, quoted = false, onToggleTask }: { blocks: Block[]; quoted?: boolean; onToggleTask?: ToggleTask | undefined }) {
  const { font } = useTheme();
  const styles = useStyles();
  return (
    <View style={{ gap: 10 }}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "heading":
            return (
              <Text
                key={index}
                style={[styles.heading, { fontSize: HEADING_SIZE[Math.min(block.level, 3) - 1] }, index > 0 && { marginTop: 6 }]}
                accessibilityRole="header"
              >
                <Inline text={block.text} />
              </Text>
            );
          case "code":
            return (
              <View key={index} style={styles.codeBlock}>
                <Text style={styles.code} selectable>
                  {block.text}
                </Text>
              </View>
            );
          case "list":
            return <List key={index} items={block.items} quoted={quoted} onToggleTask={onToggleTask} />;
          case "table":
            return <Table key={index} table={block} />;
          case "quote":
            return (
              <View key={index} style={styles.quote}>
                <Blocks blocks={block.blocks} quoted onToggleTask={onToggleTask} />
              </View>
            );
          case "rule":
            return <View key={index} style={styles.rule} />;
          case "paragraph":
            return (
              <Text key={index} style={[font.body, quoted && styles.quoted]} selectable>
                <Inline text={block.text} />
              </Text>
            );
        }
      })}
    </View>
  );
}

/** `border` nearly vanishes on the dark Console surface; a grid has to stay readable. */
const gridColor = (colors: Palette) => mix(colors.textFaint, colors.surface, 0.35);

const useStyles = makeStyles((colors) => ({
  heading: { fontWeight: "600", color: colors.text, lineHeight: 23, letterSpacing: -0.2 },
  inlineCode: { fontFamily: monoFamily, fontSize: 13, backgroundColor: colors.surfaceRaised, color: colors.textSoft, borderRadius: 4 },
  link: { color: colors.accent, textDecorationLine: "underline" },
  codeBlock: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingVertical: 10,
    paddingHorizontal: space.md,
  },
  code: { fontFamily: monoFamily, fontSize: 12.5, lineHeight: 18, color: colors.textSoft },
  item: { flexDirection: "row", gap: space.sm },
  bullet: { color: colors.textFaint, minWidth: 12 },
  taskText: { paddingVertical: 6 },
  // The gap before the text belongs to the touch area.
  taskTouch: { paddingRight: space.sm, marginRight: -space.sm },
  done: { color: colors.textMuted, textDecorationLine: "line-through" },
  box: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: colors.textMuted,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  boxChecked: { backgroundColor: colors.accent, borderColor: colors.accent },
  // Room for the scrollbar below the last row.
  tableScroll: { paddingBottom: 6 },
  table: { borderWidth: 1, borderColor: gridColor(colors), borderRadius: Math.min(cardRadius(colors), radius.lg), backgroundColor: colors.surface, overflow: "hidden" },
  row: { flexDirection: "row" },
  headerRow: { backgroundColor: colors.rowActive },
  bodyRow: { borderTopWidth: 1, borderTopColor: gridColor(colors) },
  zebra: { backgroundColor: colors.rowHover },
  cell: { paddingHorizontal: CELL_PADDING, paddingVertical: 7 },
  cellDivider: { borderLeftWidth: 1, borderLeftColor: gridColor(colors) },
  headerCell: { fontWeight: "600", color: colors.text },
  quote: { borderLeftWidth: 2, borderLeftColor: colors.input, paddingLeft: space.md },
  quoted: { color: colors.textMuted },
  rule: { height: 1, marginVertical: 6, backgroundColor: gridColor(colors) },
}));

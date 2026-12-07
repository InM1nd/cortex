import type { ReactNode } from "react";
import { ScrollView, type StyleProp, type ViewStyle } from "react-native";

export interface HorizontalScrollProps {
  children: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

/** Chip bar: plain horizontal ScrollView on Android; `HorizontalScroll.web.tsx` adds mouse wheel and drag panning. */
export function HorizontalScroll({ children, contentContainerStyle }: HorizontalScrollProps) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={contentContainerStyle} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

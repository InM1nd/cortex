import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import { CortexWidget } from "./CortexWidget";

/** Static widget: taps are OPEN_URI deep links handled natively, so only rendering is needed here. */
export async function widgetTaskHandler({ widgetAction, renderWidget }: WidgetTaskHandlerProps): Promise<void> {
  if (widgetAction === "WIDGET_ADDED" || widgetAction === "WIDGET_UPDATE" || widgetAction === "WIDGET_RESIZED") {
    renderWidget(<CortexWidget />);
  }
}

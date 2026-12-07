import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { applyUiStyle } from "./state/uiStyle.ts";
import { CaptureApp } from "./views/CaptureApp.tsx";
import "./styles.css";

applyUiStyle();
const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
  <StrictMode>
    <CaptureApp />
  </StrictMode>,
);

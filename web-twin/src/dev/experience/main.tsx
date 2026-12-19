import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { PreviewApp } from "./PreviewApp";

const rootEl = document.getElementById("experience-preview-root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <PreviewApp />
    </StrictMode>
  );
}

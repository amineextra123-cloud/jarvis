import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { PublicWebsitePage } from "./components/PublicWebsitePage";

createRoot(document.getElementById("website-root")!).render(
  <StrictMode>
    <PublicWebsitePage />
  </StrictMode>
);

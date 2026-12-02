import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { setLanguage, startingLanguage } from "./lib/i18n";

// The language is loaded first, so every text is right from the first paint.
await setLanguage(startingLanguage());
const { default: App } = await import("./App");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

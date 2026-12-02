import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { installLaunchFeel } from "./launch-feel";

installLaunchFeel();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* No title bar on macOS (tauri.macos.conf.json): this strip along the top moves the window. */}
    <div data-tauri-drag-region aria-hidden className="fixed inset-x-0 top-0 z-50 h-9" />
    <App />
  </StrictMode>,
);

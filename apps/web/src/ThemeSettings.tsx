import { useState } from "react";
import { THEME_OPTIONS, useTheme, DisplayMode } from "./ThemeProvider";

export default function ThemeSettings() {
  const [open, setOpen] = useState(false);
  const { theme, mode, setTheme, setMode } = useTheme();

  return (
    <div className="theme-settings">
      <button
        type="button"
        className="theme-settings-trigger"
        aria-expanded={open}
        aria-controls="appearance-settings"
        onClick={() => setOpen(value => !value)}
      >
        <span className="theme-trigger-swatch" aria-hidden="true" />
        <span>Appearance</span>
        <span className="theme-trigger-chevron" aria-hidden="true">{open ? "⌃" : "⌄"}</span>
      </button>

      {open && (
        <section className="theme-settings-popover" id="appearance-settings" aria-label="Appearance settings">
          <div className="theme-settings-heading">
            <div>
              <strong>Appearance</strong>
              <p>Personalise your FutureChange workspace.</p>
            </div>
            <button type="button" className="theme-settings-close" aria-label="Close appearance settings" onClick={() => setOpen(false)}>×</button>
          </div>

          <div className="theme-setting-group">
            <span className="theme-setting-label">Colour theme</span>
            <div className="theme-choice-grid">
              {THEME_OPTIONS.map(option => (
                <button
                  type="button"
                  key={option.id}
                  className={`theme-choice ${theme === option.id ? "selected" : ""}`}
                  aria-pressed={theme === option.id}
                  onClick={() => setTheme(option.id)}
                >
                  <span className="theme-choice-dot" style={{ backgroundColor: option.accent }} />
                  <span>{option.name}</span>
                  {theme === option.id && <span className="theme-choice-check" aria-hidden="true">✓</span>}
                </button>
              ))}
            </div>
          </div>

          <div className="theme-setting-group">
            <span className="theme-setting-label">Display mode</span>
            <div className="theme-mode-options">
              {(["light", "dark", "system"] as DisplayMode[]).map(option => (
                <button
                  type="button"
                  key={option}
                  className={mode === option ? "selected" : ""}
                  aria-pressed={mode === option}
                  onClick={() => setMode(option)}
                >
                  {option === "light" ? "☀ Light" : option === "dark" ? "☾ Dark" : "◐ System"}
                </button>
              ))}
            </div>
          </div>
          <p className="theme-settings-footnote">Your appearance preference is saved on this device and synchronised across open tabs.</p>
        </section>
      )}
    </div>
  );
}

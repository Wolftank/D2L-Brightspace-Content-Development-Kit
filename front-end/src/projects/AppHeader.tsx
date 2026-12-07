import { useRef, useState } from 'react';
import type { FocusEvent } from 'react';
import { SettingsPanel } from '../settings/SettingsPanel';

/** Keeps the home link on screen when it gets focus, which Firefox skips when Tab wraps into the page from its toolbar. */
function keepInView(event: FocusEvent<HTMLElement>) {
  event.currentTarget.scrollIntoView({ block: 'nearest' });
}

export function AppHeader() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);

  function closeSettings() {
    setSettingsOpen(false);

    requestAnimationFrame(() => {
      settingsButtonRef.current?.focus();
    });
  }

  return (
    <header className="topbar">
      <a
        className="brand"
        href="/"
        aria-label="D2L Content Development Kit home"
        onFocus={keepInView}
      >
        <span aria-hidden="true">C</span>
        D2L Content Development Kit
      </a>

      <nav
        className="settings-navigation"
        aria-label="Project navigation"
      >
        <a className="projects-link" href="/">
          My projects
        </a>

        <button
          ref={settingsButtonRef}
          type="button"
          className="settings-trigger"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(true)}
        >
          Settings
        </button>
      </nav>

      {settingsOpen && (
        <SettingsPanel onClose={closeSettings} />
      )}
    </header>
  );
}
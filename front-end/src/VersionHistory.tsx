import { useEffect, useRef, useState } from 'react';
import type { Build } from '@cdk/contract';
import { ApiError } from './api/client';
import { ErrorNotice } from './ErrorNotice';
import { BUILD_STATES } from './buildStatus';

export function VersionHistory({ builds, selected, latest, disabled, restoring, onSelect, onRestore, onNewProject, onAskForFix, onSignIn, onEdit }: {
  onNewProject: () => void; onAskForFix: () => void; onSignIn: () => void; onEdit: () => void;
  builds: Build[]; selected: Build | null; latest: Build | null; disabled: boolean; restoring: boolean;
  onSelect: (id: string) => void; onRestore: (build: Build) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const menu = useRef<HTMLSelectElement>(null);
  const focusAfterRestore = useRef(false);
  useEffect(() => {
    if (!restoring && focusAfterRestore.current) {
      menu.current?.focus(); focusAfterRestore.current = false;
    }
  }, [restoring]);
  if (builds.length < 2 || !selected || !latest) return null;
  const earlier = selected.id !== latest.id;
  function choose(id: string) { setConfirming(null); setError(null); onSelect(id); }
  async function restore() {
    if (!selected || disabled) return;
    setError(null); setConfirming(null); focusAfterRestore.current = true;
    try { await onRestore(selected); }
    catch (caught) { setError(caught instanceof ApiError ? caught : new ApiError('restore_failed', 'Unable to restore this version.')); }
  }
  return <div className="version-history">
    <label htmlFor="build-version">Version</label>
    <select ref={menu} id="build-version" value={selected.id} disabled={restoring} onChange={event => choose(event.target.value)}>
      {[...builds].sort((a, b) => b.version - a.version).map(build => <option key={build.id} value={build.id}>
        {'Version ' + build.version + (build.id === latest.id ? ' (latest)' : '') + ' · ' + BUILD_STATES[build.status] + (build.restoredFromVersion !== null ? ' · restored from version ' + build.restoredFromVersion : '')}
      </option>)}
    </select>
    <p role="status" aria-live="polite" aria-atomic="true">{earlier ? "You're viewing version " + selected.version + '. The latest is version ' + latest.version + '.' : 'Viewing latest version ' + latest.version + '.'}</p>
    {earlier && <>
      <button type="button" disabled={restoring} onClick={() => { choose(latest.id); menu.current?.focus(); }}>Back to latest</button>
      {selected.status === 'ready' && <button type="button" aria-expanded={confirming === selected.id} disabled={disabled} onClick={() => setConfirming(selected.id)}>Restore this version</button>}
    </>}
    {confirming === selected.id && earlier && <div className="version-confirm" role="group" aria-label="Restore version">
      <p id="restore-version-warning">{"Restore version " + selected.version + "? It's saved as a new version, and your other versions stay. Changes made since version " + latest.version + ", for example by a request that was stopped, are lost."}</p>
      <button type="button" aria-describedby="restore-version-warning" disabled={disabled} onClick={() => void restore()}>Restore version {selected.version}</button>
      <button type="button" className="version-cancel" disabled={restoring} onClick={() => { setConfirming(null); menu.current?.focus(); }}>Cancel</button>
    </div>}
    {restoring && <p role="status">Restoring version…</p>}
    {error && <ErrorNotice onNewProject={onNewProject} onAskForFix={onAskForFix} onSignIn={onSignIn} onEdit={onEdit} failure={error} disabled={disabled} onSendAgain={() => setConfirming(selected.id)} />}
  </div>;
}

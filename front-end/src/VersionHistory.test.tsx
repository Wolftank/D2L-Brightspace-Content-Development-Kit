import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { Build } from '@cdk/contract';
import { VersionHistory } from './VersionHistory';

it('describes the confirmation with the full unsaved-work warning before restoring', () => {
  const earlier: Build = { id: 'one', projectId: 'project', version: 1, avenue: 'scorm', status: 'ready', qa: null, error: null, outputHash: 'one', suggestions: [], restoredFromVersion: null, turnId: null, createdAt: 1 };
  const latest = { ...earlier, id: 'two', version: 2 };
  const restore = vi.fn();
  render(<VersionHistory builds={[earlier, latest]} selected={earlier} latest={latest} disabled={false} restoring={false}
    onSelect={vi.fn()} onRestore={restore} onNewProject={vi.fn()} onAskForFix={vi.fn()} onSignIn={vi.fn()} onEdit={vi.fn()} />);
  const opener = screen.getByRole('button', { name: 'Restore this version' });
  expect(opener).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(opener);
  expect(opener).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: 'Restore version 1' })).toHaveAccessibleDescription("Restore version 1? It's saved as a new version, and your other versions stay. Changes made since version 2, for example by a request that was stopped, are lost.");
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(restore).not.toHaveBeenCalled();
  expect(opener).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('combobox', { name: 'Version' })).toHaveFocus();
});

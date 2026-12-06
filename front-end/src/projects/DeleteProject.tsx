import { useId, useRef, useState } from 'react';
import { ApiError } from '../api/client';

/**
 * A project's Delete button and the dialog that asks first, naming the
 * project. Focus starts on Cancel, and Esc or Cancel closes the dialog and
 * returns focus to the Delete button. While the project has a request
 * running, the dialog says to stop it first and nothing is deleted.
 */
export function DeleteProject({ title, titleId, onDelete }: {
  title: string;
  /** The id of the project's title heading, which describes the Delete button. */
  titleId: string;
  /** Deletes the project. Rejects to keep the dialog open with the reason. */
  onDelete: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const id = useId();

  function open() {
    setError('');
    dialog.current?.showModal();
    cancel.current?.focus();
  }

  async function confirm() {
    setDeleting(true);
    setError('');
    try {
      await onDelete();
    } catch (caught) {
      setError(caught instanceof ApiError && caught.code === 'turn_active'
        ? 'A request is running for this project. Open the project and select Stop request, then delete it.'
        : 'Unable to delete the project. ' + (caught instanceof ApiError ? caught.message : 'Try again.'));
      setDeleting(false);
    }
  }

  return <>
    <button ref={opener} type="button" className="delete-project" aria-describedby={titleId} onClick={open}>Delete</button>
    <dialog ref={dialog} className="delete-dialog" aria-labelledby={id + '-question'} aria-describedby={id + '-detail'}
      onCancel={event => { if (deleting) event.preventDefault(); }}
      onClose={() => { if (opener.current?.isConnected) opener.current.focus(); }}>
      <h2 id={id + '-question'}>{`Delete "${title}"?`}</h2>
      <p id={id + '-detail'}>Its chat, uploaded files and every version are removed from this computer. This can't be undone.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="delete-actions">
        <button ref={cancel} type="button" className="delete-cancel" disabled={deleting} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" disabled={deleting} onClick={() => void confirm()}>{deleting ? 'Deleting…' : 'Delete project'}</button>
      </div>
    </dialog>
  </>;
}

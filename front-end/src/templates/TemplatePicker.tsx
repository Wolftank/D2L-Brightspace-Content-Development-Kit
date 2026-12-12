import { useEffect, useId, useRef, useState } from 'react';
import { STARTER_TEMPLATES } from './templates';
import './templates.css';

export function TemplatePicker({ disabled, requestText, onChoose }: {
  disabled: boolean;
  requestText: string;
  onChoose: (request: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector('button')?.focus();
    function dismiss() {
      setOpen(false);
      trigger.current?.focus();
    }
    function outside(event: MouseEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) dismiss();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
    document.addEventListener('click', outside);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('click', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  function choose(request: string) {
    if (disabled) return;
    if (requestText.trim() && !window.confirm('Replace the text in your request with this template? Your attached files will stay.')) return;
    setOpen(false);
    onChoose(request);
  }

  /** Closes the panel when Tab moves focus past it, so the panel never hides the focused control. */
  function leave(event: React.FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (next instanceof Node && !event.currentTarget.contains(next) && !next.contains(event.currentTarget)) setOpen(false);
  }

  return <div className="template-picker" ref={root} onBlur={leave}>
    <button ref={trigger} className="templates-button" type="button" disabled={disabled}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>Templates</button>
    {open && <div ref={panel} id={id} className="template-panel" role="dialog" aria-label="Starter templates">
      <ul>{STARTER_TEMPLATES.map((template, index) => <li key={template.name}>
        <button type="button" disabled={disabled} aria-labelledby={id + '-name-' + index}
          aria-describedby={id + '-description-' + index} onClick={() => choose(template.request)}>
          <span id={id + '-name-' + index} className="template-name">{template.name}</span>
          <span id={id + '-description-' + index} className="template-description">{template.description}</span>
        </button>
      </li>)}</ul>
    </div>}
  </div>;
}

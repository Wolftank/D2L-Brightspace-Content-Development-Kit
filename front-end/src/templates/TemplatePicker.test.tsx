import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TemplatePicker } from './TemplatePicker';
import { STARTER_TEMPLATES } from './templates';

afterEach(() => vi.unstubAllGlobals());

it('opens a compact named dialog and chooses a template without submitting', () => {
  const onChoose = vi.fn();
  const submit = vi.fn(event => event.preventDefault());
  render(<form onSubmit={submit}><TemplatePicker disabled={false} requestText="" onChoose={onChoose} /></form>);
  const trigger = screen.getByRole('button', { name: 'Templates' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const choices = within(screen.getByRole('dialog', { name: 'Starter templates' })).getAllByRole('button');
  expect(choices).toHaveLength(5);
  expect(choices[0]).toHaveFocus();
  expect(choices[0]).toHaveAccessibleDescription(STARTER_TEMPLATES[0].description);
  fireEvent.click(screen.getByRole('button', { name: 'Practice quiz' }));
  expect(onChoose).toHaveBeenCalledWith(STARTER_TEMPLATES[0].request);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

it('requires confirmation before replacing a typed request', () => {
  const onChoose = vi.fn();
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal('confirm', confirm);
  render(<TemplatePicker disabled={false} requestText="My existing request" onChoose={onChoose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Templates' }));
  const choice = screen.getByRole('button', { name: 'Flashcards' });
  fireEvent.click(choice);
  expect(confirm).toHaveBeenCalledOnce();
  expect(onChoose).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeVisible();
  fireEvent.click(choice);
  expect(onChoose).toHaveBeenCalledWith(STARTER_TEMPLATES[1].request);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('dismisses with Escape or an outside click and returns focus to Templates', () => {
  render(<><TemplatePicker disabled={false} requestText="" onChoose={vi.fn()} /><button>Outside</button></>);
  const trigger = screen.getByRole('button', { name: 'Templates' });
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Practice quiz' }), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Outside' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it('cannot open while the composer is sending', () => {
  render(<TemplatePicker disabled requestText="" onChoose={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: 'Templates' });
  expect(trigger).toBeDisabled();
  fireEvent.click(trigger);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

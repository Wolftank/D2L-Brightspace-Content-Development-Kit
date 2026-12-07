import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, ProjectListResponse } from '@cdk/contract';
import { App } from '../App';

const project: Project = { id: 'p1', title: 'Cell division', ownerId: 'u1', avenue: 'scorm', targetCourse: null, sessionId: null, createdAt: 1, updatedAt: 1700000000000 };
const list: ProjectListResponse = { items: [
  { project, latestBuild: { id: 'b1', version: 2, status: 'ready', createdAt: 2 } },
  { project: { ...project, id: 'p2', title: 'Older project', avenue: null, updatedAt: 1 }, latestBuild: null },
] };

beforeEach(() => { window.history.replaceState(null, '', '/'); sessionStorage.clear(); });
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

it('shows the server order, metadata, project links and one-click new project link', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json(list));
  vi.stubGlobal('fetch', fetch);
  render(<App />);
  const rows = await screen.findAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(within(rows[0]!).getByRole('link', { name: project.title })).toHaveAttribute('href', '/?project=p1');
  expect(rows[0]).toHaveTextContent('SCORM');
  expect(rows[0]).toHaveTextContent('Ready · Version 2');
  expect(rows[0]!.querySelector('time')).toHaveAttribute('datetime', new Date(project.updatedAt).toISOString());
  expect(rows[1]).toHaveTextContent('Not selected');
  expect(rows[1]).toHaveTextContent('No build yet');
  expect(screen.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/?new=1');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('opens creation when the instructor has no projects', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ items: [] })));
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Create an activity' })).toBeVisible();
  expect(screen.getByLabelText('Project title')).toBeEnabled();
});

it('keeps loading failures distinct from an empty list and allows retry', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json(list)));
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load your projects');
  expect(screen.queryByLabelText('Project title')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try loading projects again' }));
  expect(await screen.findByRole('link', { name: project.title })).toBeVisible();
});

it('opens an explicit new project without fetching the list or reusing another project draft', () => {
  window.history.replaceState(null, '', '/?new=1');
  sessionStorage.setItem('request-draft-p1', 'Draft for an existing project');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<App />);
  expect(screen.getByLabelText('What should students learn or do?')).toHaveValue('');
  expect(fetch.mock.calls.map(([url]) => url)).not.toContain('/api/projects');
});

it('retries opening a project using fresh server metadata and its own draft', async () => {
  window.history.replaceState(null, '', '/?project=p1');
  sessionStorage.setItem('request-draft-p1', 'Keep this draft');
  class Stream extends EventTarget { close() {} }
  vi.stubGlobal('EventSource', Stream);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async (url: string) =>
    Response.json(url === '/api/projects/p1' ? { project, builds: [] } : { items: [] })));
  render(<App />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to open this project');
  fireEvent.click(screen.getByRole('button', { name: 'Try opening again' }));
  expect(await screen.findByRole('heading', { name: project.title })).toBeVisible();
  await waitFor(() => expect(screen.getByLabelText('Describe a change')).toHaveValue('Keep this draft'));
  expect(screen.getByRole('link', { name: 'My projects' })).toHaveAttribute('href', '/');
});

describe('renaming from the list', () => {
  it('renames one project in place, from its own row, and sends only its title', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'PATCH'
      ? Response.json({ project: { ...project, title: JSON.parse(init.body as string).title, updatedAt: 1700000100000 } })
      : Response.json(list));
    vi.stubGlobal('fetch', fetch);
    render(<App />);
    const rows = await screen.findAllByRole('listitem');

    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Rename project' }));
    const field = within(rows[0]!).getByRole('textbox', { name: 'Project title' });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'Mitosis review' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    const link = await within(rows[0]!).findByRole('link', { name: 'Mitosis review' });
    expect(link).toHaveAttribute('href', '/?project=p1');
    expect(within(rows[0]!).getByRole('button', { name: 'Rename project' })).toHaveFocus();
    expect(within(rows[0]!).getByText('Title saved.')).toHaveAttribute('role', 'status');
    expect(rows[1]).toHaveTextContent('Older project');
    expect(fetch).toHaveBeenCalledWith('/api/projects/p1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ title: 'Mitosis review' }) }));
  });

  it('gives each row its own rename button, described by that row title', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(list)));
    render(<App />);
    const buttons = await screen.findAllByRole('button', { name: 'Rename project' });
    expect(buttons.map(button => button.getAttribute('aria-describedby') && document.getElementById(button.getAttribute('aria-describedby')!)?.textContent))
      .toEqual(['Cell division', 'Older project']);
  });

  it('cancels with Esc and keeps the old title in the row', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(list));
    vi.stubGlobal('fetch', fetch);
    render(<App />);
    const rows = await screen.findAllByRole('listitem');
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Rename project' }));
    const field = within(rows[1]!).getByRole('textbox', { name: 'Project title' });
    fireEvent.change(field, { target: { value: 'Something else' } });
    fireEvent.keyDown(field, { key: 'Escape' });

    expect(within(rows[1]!).getByRole('link', { name: 'Older project' })).toBeVisible();
    expect(within(rows[1]!).getByRole('button', { name: 'Rename project' })).toHaveFocus();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('deleting from the list', () => {
  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  beforeEach(() => {
    // jsdom has no modal dialogs: open them, and make Esc fire `cancel` and then close unless it is prevented, as browsers do.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
      this.onkeydown = (event) => {
        if (event.key !== 'Escape') return;
        if (this.dispatchEvent(new Event('cancel', { cancelable: true }))) this.close();
      };
    } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    } });
  });
  afterEach(() => {
    for (const [name, original] of [['showModal', originalShow], ['close', originalClose]] as const) {
      if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
    }
  });

  function stubFetch(deleted: () => Response = () => new Response(null, { status: 204 })) {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'DELETE' ? deleted() : Response.json(list));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  async function openDialog(row = 0) {
    const rows = await screen.findAllByRole('listitem');
    const button = within(rows[row]!).getByRole('button', { name: 'Delete' });
    fireEvent.click(button);
    return { rows, button, dialog: screen.getByRole('dialog') };
  }

  it('asks first, naming the project, with focus on Cancel', async () => {
    stubFetch();
    render(<App />);
    const { dialog } = await openDialog();

    expect(dialog).toHaveAccessibleName('Delete "Cell division"?');
    expect(dialog).toHaveAccessibleDescription("Its chat, uploaded files and every version are removed from this computer. This can't be undone.");
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('describes each Delete button by its row title', async () => {
    stubFetch();
    render(<App />);
    const buttons = await screen.findAllByRole('button', { name: 'Delete' });
    expect(buttons.map(button => button.getAttribute('aria-describedby') && document.getElementById(button.getAttribute('aria-describedby')!)?.textContent))
      .toEqual(['Cell division', 'Older project']);
  });

  it.each([
    ['Cancel', (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))],
    ['Esc', (dialog: HTMLElement) => fireEvent.keyDown(dialog, { key: 'Escape' })],
  ])('closes on %s, deletes nothing, and returns focus to the Delete button', async (_case, dismiss) => {
    const fetch = stubFetch();
    render(<App />);
    const { rows, button, dialog } = await openDialog();

    dismiss(dialog);

    expect(dialog).not.toHaveAttribute('open');
    expect(button).toHaveFocus();
    expect(within(rows[0]!).getByRole('link', { name: 'Cell division' })).toBeVisible();
    expect(fetch.mock.calls.map(([, init]) => init?.method)).not.toContain('DELETE');
  });

  it('deletes only that project, removes its row, and moves focus to the My projects heading', async () => {
    const fetch = stubFetch();
    render(<App />);
    const { dialog } = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));

    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(screen.queryByRole('link', { name: 'Cell division' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Older project' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'My projects', level: 1 })).toHaveFocus();
    expect(fetch).toHaveBeenCalledWith('/api/projects/p1', { method: 'DELETE' });
  });

  it('says to stop the request first while one is running, and deletes nothing', async () => {
    stubFetch(() => Response.json({ error: { code: 'turn_active', message: 'A request is already running for this project.', nextStep: 'wait', details: { turnId: 't1' } } }, { status: 409 }));
    render(<App />);
    const { rows, dialog } = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A request is running for this project. Open the project and select Stop request, then delete it.');
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByRole('button', { name: 'Delete project' })).toBeEnabled();
    expect(within(rows[0]!).getByRole('link', { name: 'Cell division' })).toBeVisible();
  });

  it("shows the service's message when the delete fails for another reason", async () => {
    stubFetch(() => Response.json({ error: { code: 'not_found', message: "This project doesn't exist.", nextStep: 'new_project' } }, { status: 404 }));
    render(<App />);
    const { dialog } = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Unable to delete the project. This project doesn't exist.");
  });

  it('keeps the list page after the last project is deleted, saying there are none', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'DELETE'
      ? new Response(null, { status: 204 })
      : Response.json({ items: [list.items[0]] })));
    render(<App />);
    const { dialog } = await openDialog();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete project' }));

    expect(await screen.findByText('You have no projects yet.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'My projects', level: 1 })).toHaveFocus();
    expect(screen.getByRole('link', { name: 'New project' })).toBeVisible();
    expect(screen.queryByLabelText('Project title')).not.toBeInTheDocument();
  });
});

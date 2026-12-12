import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  Menu: { buildFromTemplate: vi.fn((template: unknown) => template) },
  shell: { openPath: vi.fn(async (_path: string) => '') },
  dialog: { showErrorBox: vi.fn() },
}));
vi.mock('electron', () => electron);

const { appMenu } = await import('./menu.js');

type Template = { label: string; submenu: { label: string; role?: string; click?: () => void }[] }[];

/** The submenu labelled `label` in a menu for `logsDir`. */
function submenu(label: string, logsDir = 'C:\\logs'): Template[number]['submenu'] {
  const menu = (appMenu(Promise.resolve(logsDir)) as unknown as Template).find((entry) => entry.label === label);
  expect(menu, `${label} menu`).toBeDefined();
  return menu!.submenu;
}

/** Clicks Help > Open logs folder in a menu for `logsDir`, and waits for the click to finish. */
async function clickOpenLogsFolder(logsDir: string): Promise<void> {
  const item = submenu('Help', logsDir).find((entry) => entry.label === 'Open logs folder')!;
  item.click!();
  await vi.waitFor(() => expect(electron.shell.openPath).toHaveBeenCalled());
}

describe('appMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('puts View before Help', () => {
    expect((appMenu(Promise.resolve('C:\\logs')) as unknown as Template).map((entry) => entry.label)).toEqual(['View', 'Help']);
  });

  it('zooms from View with Electron\'s zoom roles', () => {
    expect(submenu('View').map(({ label, role }) => ({ label, role }))).toEqual([
      { label: 'Zoom in', role: 'zoomIn' },
      { label: 'Zoom out', role: 'zoomOut' },
      { label: 'Actual size', role: 'resetZoom' },
    ]);
  });

  it('opens the logs folder from Help > Open logs folder', async () => {
    await clickOpenLogsFolder('C:\\Users\\pat\\AppData\\Local\\CDK\\logs');

    expect(electron.shell.openPath).toHaveBeenCalledWith('C:\\Users\\pat\\AppData\\Local\\CDK\\logs');
    expect(electron.dialog.showErrorBox).not.toHaveBeenCalled();
  });

  it('says why when the folder cannot be opened', async () => {
    electron.shell.openPath.mockResolvedValueOnce('The system cannot find the path specified.');

    await clickOpenLogsFolder('C:\\missing');

    await vi.waitFor(() =>
      expect(electron.dialog.showErrorBox).toHaveBeenCalledWith('Could not open the logs folder', 'The system cannot find the path specified.'),
    );
  });
});

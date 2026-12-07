import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Avenue, BuildSummary, ProjectListItem } from '@cdk/contract';
import { deleteProject, listProjects, updateProject } from '../api/client';
import { ProjectWorkspace } from '../ProjectWorkspace';
import { AppHeader } from './AppHeader';
import { DeleteProject } from './DeleteProject';
import { ProjectTitle } from './ProjectTitle';
import { usePageTitle } from '../usePageTitle';
import './projects.css';

const FORMATS: Record<Avenue, string> = { scorm: 'SCORM', topic: 'Content topic', widget: 'Widget', external: 'External activity' };
const BUILD_STATES: Record<BuildSummary['status'], string> = { checking: 'Being checked', ready: 'Ready', failed: 'QA needs attention' };

export function ProjectList() {
  const [items, setItems] = useState<ProjectListItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [deletedAny, setDeletedAny] = useState(false);
  const [focusHeading, setFocusHeading] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let cancelled = false;
    void listProjects().then(result => { if (!cancelled) setItems(result.items); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [attempt]);
  usePageTitle('My projects');

  // A layout effect, so focus reaches the heading in the same commit that removes the deleted project's row.
  useLayoutEffect(() => {
    if (!focusHeading) return;
    setFocusHeading(false);
    heading.current?.focus();
  }, [focusHeading]);

  async function remove(projectId: string) {
    await deleteProject(projectId);
    setItems(current => current && current.filter(item => item.project.id !== projectId));
    setDeletedAny(true);
    setFocusHeading(true);
  }

  async function rename(projectId: string, title: string) {
    const { project } = await updateProject(projectId, { title });
    setItems(current => current && current.map(item => item.project.id === projectId ? { ...item, project } : item));
  }

  if (items?.length === 0 && !deletedAny) return <ProjectWorkspace />;
  return <div className="app-shell"><AppHeader /><main>
    <section className="intro projects-intro" aria-labelledby="page-title">
      <div><p className="workspace-eyebrow">Course material workspace</p><h1 ref={heading} id="page-title" tabIndex={-1}>My projects</h1></div>
      <a className="new-project" href="/?new=1">New project</a>
    </section>
    <section className="project-list" aria-label="Saved projects">
      {failed ? <div className="card"><p role="alert">Unable to load your projects. Check the service and try again.</p>
        <button onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Try loading projects again</button></div>
        : items === null ? <p role="status">Loading your projects…</p>
        : items.length === 0 ? <p>You have no projects yet.</p>
        : <ul>{items.map(({ project, latestBuild }) => <li className="card project-row" key={project.id}>
          <ProjectTitle level={2} id={'project-title-' + project.id} title={project.title} href={'/?project=' + encodeURIComponent(project.id)} onRename={title => rename(project.id, title)} />
          <dl>
            <div><dt>Format</dt><dd>{project.avenue ? FORMATS[project.avenue] : 'Not selected'}</dd></div>
            <div><dt>Latest build</dt><dd>{latestBuild ? `${BUILD_STATES[latestBuild.status]} · Version ${latestBuild.version}` : 'No build yet'}</dd></div>
            <div><dt>Last used</dt><dd><time dateTime={new Date(project.updatedAt).toISOString()}>{new Date(project.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></dd></div>
          </dl>
          <DeleteProject title={project.title} titleId={'project-title-' + project.id} onDelete={() => remove(project.id)} />
        </li>)}</ul>}
    </section>
  </main></div>;
}

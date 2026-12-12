import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, restoreBuild, cancelTurn, createProject, listProjectFiles, sendMessage, updateProject, uploadProjectFile } from './api/client';
import type { Build, BuildableAvenue, ContentBlock, Message, Project, ProjectFile } from '@cdk/contract';
import { useAgentSignIn } from './hooks/useAgentSignIn';
import { useProjectEvents } from './hooks/useProjectEvents';
import type { ConnectionStatus } from './WorkingIndicator';
import type { ProjectEventState } from './hooks/useProjectEvents';
import { WorkingIndicator } from './WorkingIndicator';
import { StatusFeed } from './StatusFeed';
import './App.css';
import { AttachmentLabels, AttachmentPicker } from './attachments/Attachments';
import { attachmentProblem, MAX_ATTACHMENTS, type Attachment } from './attachments/validation';
import { AppHeader } from './projects/AppHeader';
import { ProjectTitle } from './projects/ProjectTitle';
import { readFailure } from './api/failure';
import { BuildDownload } from './d2l/BuildDownload';
import { ErrorNotice } from './ErrorNotice';
import { PreviewPanel } from './preview/PreviewPanel';
import { VersionHistory } from './VersionHistory';
import { QaFindings } from './QaFindings';
import { ReplyText } from './ReplyText';
import { TemplatePicker } from './templates/TemplatePicker';
import { usePageTitle } from './usePageTitle';

function messageText(message: Message) {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

function messageFiles(message: Message) {
  return message.content.filter(block => block.type === 'file');
}

/** Each format as a sentence names it. */
const A_FORMAT: Record<BuildableAvenue, string> = { scorm: 'a SCORM package', topic: 'a content topic' };

function BuildPanel({ build, history, projectAvenue, turn, statusLines, connection, outcome, disabled, onAskForFix, onSendAgain, onEdit, onNewProject }: {
  build: Build | null;
  history: React.ReactNode;
  /** The project's format, which a build made before a format change differs from. */
  projectAvenue: BuildableAvenue | null;
  turn: ProjectEventState['turn'];
  statusLines: ProjectEventState['statusLines'];
  connection: ConnectionStatus;
  outcome?: string;
  disabled: boolean;
  onAskForFix: () => void;
  onSendAgain: () => void;
  onEdit: () => void;
  onNewProject: () => void;
}) {
  return <section className="card build-panel" aria-labelledby="build-title" tabIndex={0}>
    <h2 className="panel-heading" id="build-title">Build</h2>
    {history}
    {turn.status === 'running' && turn.startedAt !== null && <WorkingIndicator startedAt={turn.startedAt} step={turn.currentStep} connection={connection} />}
    {statusLines.length > 0 && <StatusFeed lines={statusLines} turnId={turn.id} />}
    {turn.status !== 'running' && turn.status !== 'idle' && <p className="turn-summary">{turn.status === 'completed' ? 'Request complete' : turn.status === 'cancelled' ? 'Request stopped.' : outcome}</p>}
    {!build ? <p className="empty">No build yet.</p> :
      <article className={`build-result build-${build.status}`} aria-labelledby="build-result-title">
        <p className="result-label">Version {build.version}</p>
        {build.restoredFromVersion !== null && <p>Restored from version {build.restoredFromVersion}</p>}
        <h3 id="build-result-title">{build.status === 'ready' ? 'Ready to download' : build.status === 'failed' ? 'QA needs attention' : 'Build is being checked'}</h3>
        {projectAvenue && (build.avenue === 'scorm' || build.avenue === 'topic') && build.avenue !== projectAvenue &&
          <p>{`This version is ${A_FORMAT[build.avenue]}. Send a request to rebuild it as ${A_FORMAT[projectAvenue]}.`}</p>}
        {build.error && <ErrorNotice failure={readFailure(build.error)} disabled={disabled} onAskForFix={onAskForFix} onSendAgain={onSendAgain} onEdit={onEdit} onNewProject={onNewProject} />}
        {!!build.qa?.findings.length && <QaFindings findings={build.qa.findings} />}
        {build.suggestions.length > 0 && <section aria-labelledby="build-suggestions-title" className="build-suggestions">
          <h4 id="build-suggestions-title">Suggestions</h4>
          <p>These suggestions are optional and do not affect the download.</p>
          <ul className="findings">{build.suggestions.map(({ framework, principle, suggestion, reason }, index) =>
            <li key={index}><strong>{framework.toUpperCase()} · {principle}</strong> {suggestion}<p>{reason}</p></li>)}</ul>
        </section>}
        {build.status === 'ready' && <BuildDownload key={build.id} build={build} />}
      </article>}
  </section>;
}

/** The formats a project can be created in: the name shown, and what sets the format apart. */
type FormatChoice = 'auto' | BuildableAvenue;

const FORMATS: Record<FormatChoice, { name: string; description: string }> = {
  auto: { name: 'Let CDK choose', description: 'CDK picks the format from your request.' },
  scorm: { name: 'SCORM package', description: 'Can record a grade in D2L.' },
  topic: { name: 'Content topic', description: 'Can show students and instructors different views.' },
};

const BUILDABLE_AVENUES: BuildableAvenue[] = ['scorm', 'topic'];

/** The open project's format, as a menu that changes it. Changing a format that is set asks first. */
function FormatSetting({ avenue, disabled, onChange }: {
  avenue: BuildableAvenue | null;
  disabled: boolean;
  onChange: (avenue: BuildableAvenue) => Promise<void>;
}) {
  const [asking, setAsking] = useState<BuildableAvenue | null>(null);
  const [error, setError] = useState('');
  const menu = useRef<HTMLSelectElement>(null);

  async function change(next: BuildableAvenue) {
    setAsking(null); setError('');
    try {
      await onChange(next);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Try again.');
    }
  }

  function choose(next: string) {
    if (next !== 'scorm' && next !== 'topic') return;
    if (next === avenue) setAsking(null);
    else if (avenue) setAsking(next);
    else void change(next);
  }

  return <div className="format-setting">
    <label htmlFor="project-format">Format</label>
    <select ref={menu} id="project-format" value={asking ?? avenue ?? 'auto'} disabled={disabled} onChange={event => choose(event.target.value)}>
      {!avenue && <option value="auto">{FORMATS.auto.name}</option>}
      {BUILDABLE_AVENUES.map(value => <option key={value} value={value}>{FORMATS[value].name}</option>)}
    </select>
    {asking && <div className="format-confirm" role="group" aria-label="Change format">
      <p role="status">{`Change to ${FORMATS[asking].name}? The activity starts over in that format. Work that isn't in a version yet is lost. Your earlier versions stay.`}</p>
      <button type="button" disabled={disabled} onClick={() => void change(asking)}>Change format</button>
      <button type="button" className="format-keep" onClick={() => { setAsking(null); menu.current?.focus(); }}>Cancel</button>
    </div>}
    {error && <p className="error" role="alert">Unable to change the format. {error}</p>}
  </div>;
}

export function ProjectWorkspace({ initialProject = null, initialTurnId }: { initialProject?: Project | null; initialTurnId?: string }) {
  const [project, setProject] = useState<Project | null>(initialProject);
  const draftKey = 'request-draft-' + (project?.id ?? 'new');
  const [title, setTitle] = useState('');
  const [avenue, setAvenue] = useState<FormatChoice>('auto');
  const [requestText, setRequestText] = useState(() => sessionStorage.getItem(draftKey) ?? '');
  const [error, setError] = useState<ApiError | null>(null);
  const [sending, setSending] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [fileNames, setFileNames] = useState<Record<string, string>>({});
  const [fileListError, setFileListError] = useState(false);
  const [fileListAttempt, setFileListAttempt] = useState(0);
  const nextAttachment = useRef(0);
  const uploaded = useRef(new Map<number, ProjectFile>());
  const submitLock = useRef(false);
  const [pendingTurn, setPendingTurn] = useState<string | null>(initialTurnId ?? null);
  const [stopAttempt, setStopAttempt] = useState<{ turnId: string; error?: string } | null>(null);
  const messageBox = useRef<HTMLTextAreaElement>(null);
  const agent = useAgentSignIn();
  const { statusLines, streamingMessages, messages, outcomes, builds, turn, connection, historyError, reconnect, addMessage, addBuild, updatedProject } = useProjectEvents(project?.id ?? null);
  const pendingStatus = pendingTurn ? outcomes[pendingTurn]?.status : undefined;
  const awaitingTurn = !pendingStatus || pendingStatus === 'queued' || pendingStatus === 'running';
  const activeTurnId = pendingTurn !== null && turn.id !== pendingTurn && awaitingTurn
    ? pendingTurn : turn.status === 'running' ? turn.id : null;
  const isBuilding = sending || activeTurnId !== null;
  const [savingFormat, setSavingFormat] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const cannotSend = isBuilding || savingFormat || restoring || !agent.ready;
  const activeStop = stopAttempt?.turnId === activeTurnId ? stopAttempt : null;
  const stopping = activeStop !== null && !activeStop.error;
  const latestBuild = [...builds].sort((a, b) => b.version - a.version)[0] ?? null;
  const readyBuild = [...builds].filter(build => build.status === 'ready').sort((a, b) => b.version - a.version)[0] ?? null;
  const [selection, setSelection] = useState<{ id: string; latestId: string } | null>(null);
  const selectedBuild = selection?.latestId === latestBuild?.id ? builds.find(build => build.id === selection?.id) ?? latestBuild : latestBuild;
  const viewingEarlier = selectedBuild !== null && selectedBuild.id !== latestBuild?.id;
  const latestAgent = messages.filter(message => message.role === 'agent').at(-1);
  const hasMessages = messages.length > 0 || streamingMessages.length > 0;
  const chatHistory = useRef<HTMLDivElement>(null);
  const latestProject = updatedProject && project && updatedProject.id === project.id && updatedProject.updatedAt >= project.updatedAt ? updatedProject : project;
  const projectAvenue = latestProject?.avenue === 'scorm' || latestProject?.avenue === 'topic' ? latestProject.avenue : null;
  const format = projectAvenue ? FORMATS[projectAvenue].name : null;
  usePageTitle(latestProject?.title ?? 'Create an activity');

  useEffect(() => { sessionStorage.setItem(draftKey, requestText); }, [draftKey, requestText]);
  useEffect(() => { if (agent.confirmed) messageBox.current?.focus(); }, [agent.confirmed]);
  const sentFailedForSignIn = pendingStatus === 'failed' && outcomes[pendingTurn ?? '']?.failure?.nextStep === 'sign_in';
  const { signedOut } = agent;
  useEffect(() => { if (sentFailedForSignIn) signedOut(); }, [sentFailedForSignIn, signedOut]);
  useEffect(() => { const element = chatHistory.current; if (element) element.scrollTop = element.scrollHeight; }, [messages, streamingMessages]);

  const projectId = project?.id;
  const needsFileNames = messages.some(message => messageFiles(message).some(block => !Object.hasOwn(fileNames, block.fileId)));
  useEffect(() => {
    if (!projectId || !needsFileNames) return;
    let current = true;
    listProjectFiles(projectId).then(({ items }) => {
      if (!current) return;
      setFileNames(names => ({ ...names, ...Object.fromEntries(items.map(file => [file.id, file.name])) }));
      setFileListError(false);
    }).catch(() => { if (current) setFileListError(true); });
    return () => { current = false; };
  }, [projectId, needsFileNames, fileListAttempt]);

  const addAttachments = useCallback((files: File[]) => {
    if (submitLock.current || !files.length) return;
    const next = [...attachments];
    const refused: string[] = [];
    for (const file of files) {
      const problem = attachmentProblem(file) ?? (next.length >= MAX_ATTACHMENTS ? 'you can attach up to 10 files.' : undefined);
      if (problem) refused.push(file.name + ': ' + problem);
      else next.push({ id: ++nextAttachment.current, file });
    }
    setAttachments(next);
    setAttachmentNotice(refused.length ? 'Could not attach ' + refused.join(' ') : '');
  }, [attachments]);

  function removeAttachment(id: number) {
    if (submitLock.current) return;
    setAttachments(items => items.filter(item => item.id !== id));
    uploaded.current.delete(id);
    setAttachmentNotice('');
    setUploadError('');
    messageBox.current?.focus();
  }

  function startNewProject() {
    setAttachments([]); uploaded.current.clear(); setAttachmentNotice(''); setUploadError('');
    setFileNames({}); setFileListError(false);
    setProject(null); setTitle(''); setPendingTurn(null); setError(null);
    window.history.replaceState(null, '', '/?new=1');
    messageBox.current?.focus();
  }

  async function stopRequest() {
    if (!activeTurnId || stopping) return;
    const turnId = activeTurnId;
    setStopAttempt({ turnId });
    messageBox.current?.focus();
    try {
      await cancelTurn(turnId);
    } catch (caught) {
      const message = caught instanceof ApiError ? caught.message : 'Try again.';
      setStopAttempt(current => current?.turnId === turnId ? { turnId, error: message } : current);
    }
  }

  async function changeFormat(next: BuildableAvenue) {
    if (!project) return;
    const startsOver = projectAvenue !== null;
    setSavingFormat(true);
    try {
      setProject((await updateProject(project.id, { avenue: next })).project);
    } finally {
      setSavingFormat(false);
    }
    if (!startsOver) return;
    setRequestText(current => current.trim() ? current : 'Rebuild this activity as ' + A_FORMAT[next] + '.');
    messageBox.current?.focus();
  }

  async function renameProject(next: string) {
    if (!project) return;
    setProject((await updateProject(project.id, { title: next })).project);
  }

  function askForFix() {
    setRequestText(current => current.trim() ? current : 'Please fix the problems reported by the QA check' + (selectedBuild ? ' in build ' + selectedBuild.version : '') + '.');
    messageBox.current?.focus();
  }

  async function handleSend(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitRequest(requestText, attachments);
  }

  async function submitRequest(request: string, draftFiles: Attachment[] = [], existingFiles: Extract<ContentBlock, { type: 'file' }>[] = []) {
    if (cannotSend || submitLock.current) return;
    const text = request.trim();
    if (!text || (!project && !title.trim())) {
      setError(new ApiError('invalid_request', 'Enter a project title and a request before building.')); return;
    }
    submitLock.current = true;
    setError(null); setUploadError(''); setSending(true);
    try {
      const currentProject = project ?? (await createProject({ title: title.trim(), avenue: avenue === 'auto' ? undefined : avenue })).project;
      if (!project) sessionStorage.removeItem('request-draft-new');
      setProject(currentProject);
      window.history.replaceState(null, '', '/?project=' + encodeURIComponent(currentProject.id));
      const fileBlocks = [...existingFiles];
      for (const item of draftFiles) {
        let file = uploaded.current.get(item.id);
        if (file?.projectId !== currentProject.id) {
          try {
            file = (await uploadProjectFile(currentProject.id, item.file)).file;
            uploaded.current.set(item.id, file);
          } catch (caught) {
            const reason = caught instanceof ApiError ? caught.message : 'Try again.';
            setUploadError('Could not upload ' + item.file.name + '. ' + reason + ' Your message was not sent.');
            return;
          }
        }
        setFileNames(names => ({ ...names, [file.id]: file.name }));
        fileBlocks.push({ type: 'file', fileId: file.id });
      }
      const result = await sendMessage(currentProject.id, { content: [{ type: 'text', text }, ...fileBlocks] });
      if (draftFiles.length) {
        setAttachments([]);
        uploaded.current.clear();
        setAttachmentNotice('');
      }
      addMessage(result.message);
      setPendingTurn(result.turn.id);
      setRequestText(current => current.trim() === text ? '' : current);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : new ApiError('request_failed', 'Unable to send your request.'));
    } finally {
      submitLock.current = false;
      setSending(false);
      messageBox.current?.focus();
    }
  }

  return <div className="app-shell">
    <AppHeader />
    <main>
    <section className="intro" aria-labelledby="page-title">
      <p className="workspace-eyebrow">{!project ? 'Course material workspace' : format ? `Project · ${format}` : 'Project'}</p>
      <div className="title-row">
        {project
          ? <ProjectTitle level={1} id="page-title" title={(latestProject ?? project).title} onRename={renameProject} />
          : <h1 id="page-title">Create an activity</h1>}
        {project && <FormatSetting key={project.id} avenue={projectAvenue} disabled={isBuilding || savingFormat || restoring} onChange={changeFormat} />}
      </div>
    </section>
    <div className="workspace">
      <section className="card chat-panel" aria-labelledby="chat-title" tabIndex={0}>
        <h2 className="panel-heading" id="chat-title">Design</h2>
        <div ref={chatHistory} className="chat-history" hidden={!hasMessages} role="group" tabIndex={0} aria-label="Conversation history">
          {messages.map(message => <article className={`chat-message message-${message.role}`} key={message.id}>
            <p className="speaker">{message.role === 'instructor' ? 'You' : 'CDK'}</p>
            {message.role === 'agent' ? <ReplyText text={messageText(message)} /> : <p className="message-text">{messageText(message)}</p>}
            <AttachmentLabels items={Array.from(new Set(messageFiles(message).map(block => block.fileId)), id => ({ id, name: fileNames[id] ?? 'Attachment' }))} />
            {message.role === 'instructor' && message.turnId && outcomes[message.turnId]?.status === 'cancelled' &&
              <p className="stopped-request">Request stopped.</p>}
            {message.role === 'instructor' && message.turnId && outcomes[message.turnId]?.status === 'failed' &&
              <ErrorNotice failure={outcomes[message.turnId]?.failure ?? { message: 'This request could not be completed.', nextStep: 'try_later' }} announce={false} disabled={cannotSend} onSignIn={() => void agent.start()}
                onSendAgain={() => void submitRequest(messageText(message), [], messageFiles(message))}
                onEdit={() => { setRequestText(message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')); messageBox.current?.focus(); }}
                onNewProject={startNewProject} onAskForFix={askForFix} />}
          </article>)}
          {streamingMessages.map(message => <article key={message.id} className="chat-message message-agent"><p className="speaker">CDK</p><ReplyText text={message.text} /></article>)}
        </div>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{latestAgent && <>CDK: <ReplyText text={messageText(latestAgent)} /></>}</div>
        {project && connection !== 'connected' && <div className="connection-notice"><p role="status">{connection === 'reconnecting' ? 'Reconnecting to your request…' : 'Connection lost. Try connecting again.'}</p>{connection === 'lost' && <button type="button" onClick={reconnect}>Try again</button>}</div>}
        {historyError && <div><p className="error" role="alert">Unable to load the conversation.</p><button type="button" onClick={reconnect}>Try loading the conversation again</button></div>}
        <div className={agent.ready ? 'sr-only' : 'sign-in-notice'} role="group" aria-label="Claude sign-in">
          <p role="status">{agent.notice}</p>
          {!agent.ready && <>
            <button type="button" disabled={agent.busy} onClick={() => void agent.start()}>Sign in to Claude</button>
            <button type="button" disabled={agent.busy} onClick={() => void agent.checkAgain()}>Check again</button>
          </>}
        </div>
        {fileListError && needsFileNames && <div><p className="error" role="alert">Unable to load attachment names.</p><button type="button" onClick={() => setFileListAttempt(attempt => attempt + 1)}>Try loading attachment names again</button></div>}
        <form onSubmit={handleSend} className={hasMessages ? 'composer' : 'composer composer-empty'}>
          {!project && <>
            <label htmlFor="project-title">Project title</label>
            <input id="project-title" value={title} onChange={event => setTitle(event.target.value)} placeholder="e.g., Cell division practice" maxLength={160} disabled={sending} />
            <fieldset className="format-choice" disabled={sending}>
              <legend>Format</legend>
              <div className="format-options">
                {(Object.keys(FORMATS) as FormatChoice[]).map(value => <label key={value} className="format-option">
                  <input type="radio" name="project-format" value={value} checked={avenue === value} onChange={() => setAvenue(value)} aria-labelledby={`format-${value}-name`} aria-describedby={`format-${value}-description`} />
                  <span id={`format-${value}-name`} className="format-name">{FORMATS[value].name}</span>
                  <span id={`format-${value}-description`} className="format-description">{FORMATS[value].description}</span>
                </label>)}
              </div>
            </fieldset>
          </>}
          <label htmlFor="request-text" className={project ? 'sr-only' : undefined}>{project ? 'Describe a change' : 'What should students learn or do?'}</label>
          <AttachmentLabels items={attachments.map(({ id, file }) => ({ id, name: file.name }))} onRemove={removeAttachment} disabled={sending} />
          <textarea ref={messageBox} id="request-text" value={requestText} onChange={event => setRequestText(event.target.value)} placeholder={project ? 'Describe a change or ask a question…' : 'Create a ten-question practice quiz on cell division…'} rows={3} maxLength={20000} />
          <div className="composer-footer">
            <div className="composer-tools">
              <AttachmentPicker disabled={sending} onAdd={addAttachments} />
              {!hasMessages && <TemplatePicker disabled={sending || savingFormat} requestText={requestText}
                onChoose={request => { setRequestText(request); messageBox.current?.focus(); }} />}
            </div>
            {activeTurnId && <button className="stop-request" type="button" disabled={stopping} onClick={() => void stopRequest()}>{stopping ? 'Stopping…' : 'Stop request'}</button>}
            <button disabled={cannotSend} type="submit">{sending ? 'Sending…' : isBuilding ? 'Working…' : 'Send'}</button>
          </div>
          <div className="sr-only" role="status">{stopping ? 'Stopping request.' : ''}</div>
          {attachmentNotice && <p role="alert" className="error">{attachmentNotice}</p>}
          {uploadError && <p className="error" role="alert">{uploadError}</p>}
          {activeStop?.error && <p className="error" role="alert">Unable to stop the request. {activeStop.error}</p>}
          {error && <ErrorNotice failure={error} disabled={cannotSend} onSendAgain={() => void submitRequest(requestText, attachments)} onEdit={() => messageBox.current?.focus()} onNewProject={startNewProject} onAskForFix={askForFix} onSignIn={() => void agent.start()} />}
        </form>
      </section>
      <BuildPanel build={selectedBuild} history={<VersionHistory key={project?.id} builds={builds} selected={selectedBuild} latest={latestBuild}
        disabled={isBuilding || savingFormat || restoring} restoring={restoring}
        onNewProject={startNewProject} onAskForFix={askForFix} onSignIn={() => void agent.start()} onEdit={() => messageBox.current?.focus()}
        onSelect={id => setSelection(latestBuild ? { id, latestId: latestBuild.id } : null)}
        onRestore={async build => {
          if (isBuilding || savingFormat || submitLock.current) return;
          submitLock.current = true; setRestoring(true);
          try { const result = await restoreBuild(build.id); addBuild(result.build); setSelection(null); }
          finally { submitLock.current = false; setRestoring(false); }
        }} />} projectAvenue={projectAvenue} turn={turn} statusLines={statusLines} connection={connection} outcome={outcomes[turn.id ?? '']?.message} disabled={cannotSend} onAskForFix={askForFix}
        onSendAgain={() => { const original = messages.find(message => message.role === 'instructor' && message.turnId === selectedBuild?.turnId); if (original) void submitRequest(messageText(original), [], messageFiles(original)); }}
        onEdit={() => messageBox.current?.focus()} onNewProject={startNewProject} />
      <PreviewPanel build={viewingEarlier ? selectedBuild?.status === 'ready' ? selectedBuild : null : readyBuild} />
    </div>
    </main>
  </div>;
}

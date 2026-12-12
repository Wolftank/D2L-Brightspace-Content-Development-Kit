import { useLayoutEffect, useRef, useState } from 'react';
import type { StatusLine } from './hooks/useProjectEvents';

/** How far above the latest line the log is scrolled, in pixels, before Jump to latest is offered: about two lines. */
const JUMP_DISTANCE = 72;

function distanceFromLatest(element: HTMLElement): number {
  return element.scrollHeight - element.clientHeight - element.scrollTop;
}

export function StatusFeed({ lines, turnId }: { lines: StatusLine[]; turnId: string | null }) {
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const previousTurn = useRef(turnId);
  const [details, setDetails] = useState(false);
  const visibleLines = details ? lines : lines.reduce<StatusLine[]>((summary, line) => {
    if (!line.failed && (line.category === 'reading' || line.category === 'searching')) return summary;
    if (!line.failed && line.category === 'writing') {
      const previous = summary.at(-1);
      if (previous?.category === 'writing' && !previous.failed) return summary;
      summary.push({ ...line, text: 'Updating the activity' });
    } else summary.push(line);
    return summary;
  }, []);
  const [away, setAway] = useState(false);

  useLayoutEffect(() => {
    if (previousTurn.current !== turnId) {
      previousTurn.current = turnId;
      following.current = true;
    }
    const element = viewport.current;
    if (!element) return;
    if (following.current) element.scrollTop = element.scrollHeight;
    setAway(distanceFromLatest(element) > JUMP_DISTANCE);
  }, [lines, turnId, details]);

  function jumpToLatest() {
    following.current = true;
    setAway(false);
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }

  return (
    <div className="status-feed-panel">
      <button type="button" aria-expanded={details} aria-controls="progress-steps" onClick={() => setDetails(value => !value)}>{details ? 'Hide details' : 'Show details'}</button>
      <div id="progress-steps" className="status-feed-viewport" ref={viewport} role="log" aria-label="Build progress"
        aria-live="polite" aria-relevant="additions text" tabIndex={0}
        onWheel={(event) => {
          if (event.deltaY < 0) following.current = false;
        }}
        onKeyDown={(event) => {
          if (event.key === 'End') {
            event.preventDefault();
            jumpToLatest();
            return;
          }
          if (['Home', 'PageUp', 'ArrowUp'].includes(event.key)) {
            following.current = false;
            if (event.key === 'Home') {
              event.preventDefault();
              event.currentTarget.scrollTop = 0;
            }
          }
        }}
        onScroll={(event) => {
          const distance = distanceFromLatest(event.currentTarget);
          following.current = distance <= 4;
          setAway(distance > JUMP_DISTANCE);
        }}>
        <ol className="status-feed">
          {visibleLines.map((line) => <li key={line.seq}>{line.text}</li>)}
        </ol>
      </div>
      {away && <button type="button" className="jump-to-latest" onClick={jumpToLatest}>Jump to latest</button>}
    </div>
  );
}

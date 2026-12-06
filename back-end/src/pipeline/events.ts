import type { EventKind, EventPayloads } from '@cdk/contract';
import type { EventsRepo } from '../db/events.js';
import type { Event } from '../db/schema.js';

/** An event to store and push. Its `payload` is the contract's payload for its `kind`. */
export interface AppendEventInput<K extends EventKind = EventKind> {
  projectId: string;
  turnId?: string;
  kind: K;
  payload: EventPayloads[K];
}

export type EventListener = (event: Event) => void;

interface Subscriber {
  listener: EventListener;
  onEnd?: () => void;
}

/**
 * The event service: stores every event and notifies a project's live
 * subscribers. Per docs/architecture.md's "Event stream", the server always
 * persists before pushing, so replay and the live feed can never disagree
 * about what happened.
 */
export interface EventService {
  /** Persists the event, then notifies `projectId`'s live subscribers with the stored, seq-assigned row. */
  append<K extends EventKind>(input: AppendEventInput<K>): Event;
  /** Stored events for `projectId` after `seq`, ascending — for replay. */
  after(projectId: string, seq: number): Event[];
  /**
   * Registers `listener` for `projectId`'s live events, and `onEnd` for when
   * the project's events end. Returns a function that unregisters both.
   */
  subscribe(projectId: string, listener: EventListener, onEnd?: () => void): () => void;
  /** Ends `projectId`'s live events: unregisters its subscribers and calls their `onEnd`. For a deleted project. */
  end(projectId: string): void;
}

export function createEventService(eventsRepo: EventsRepo): EventService {
  const subscribers = new Map<string, Set<Subscriber>>();

  return {
    append(input) {
      const event = eventsRepo.insert(input);
      for (const { listener } of subscribers.get(input.projectId) ?? []) {
        listener(event);
      }
      return event;
    },
    after(projectId, seq) {
      return eventsRepo.listAfter(projectId, seq);
    },
    subscribe(projectId, listener, onEnd) {
      let listeners = subscribers.get(projectId);
      if (!listeners) {
        listeners = new Set();
        subscribers.set(projectId, listeners);
      }
      const subscriber = { listener, onEnd };
      listeners.add(subscriber);
      return () => {
        listeners.delete(subscriber);
        if (listeners.size === 0 && subscribers.get(projectId) === listeners) subscribers.delete(projectId);
      };
    },
    end(projectId) {
      const listeners = subscribers.get(projectId);
      subscribers.delete(projectId);
      for (const { onEnd } of listeners ?? []) onEnd?.();
    },
  };
}

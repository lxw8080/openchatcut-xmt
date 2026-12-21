import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AbsoluteFill, useDelayRender } from 'remotion';
import { loadTimelineFonts } from '../fonts/projectFonts';
import { prepareTemplate } from '../template-host';
import type { TimelineState } from './types';

interface TimelineReadinessGateProps {
  state: TimelineState;
  dependencies?: readonly TimelineState[];
  children: () => ReactNode;
}

function prepareTimelineTemplates(state: TimelineState): Promise<void> {
  const templates = state.items.filter((item) => item.kind === 'motion-graphic' && item.code);
  return Promise.all(templates.map(async (item) => {
    try {
      await prepareTemplate(item.code as string);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${item.name} — compile error:\n${message}`);
    }
  })).then(() => undefined);
}

export function TimelineReadinessGate({ state, dependencies = [], children }: TimelineReadinessGateProps) {
  const [readinessStates] = useState(() => [state, ...dependencies]);
  // Browser renders have a private scope. Holding window.delayRender would
  // encode empty frames while templates load and even encode the error UI.
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => delayRender('Preparing project fonts and templates'));
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const released = useRef(false);
  useEffect(() => {
    // Wait for the children to commit and register their own media handles.
    if (ready && !released.current) {
      released.current = true;
      continueRender(handle);
    }
  }, [ready, continueRender, handle]);
  useEffect(() => {
    let active = true;
    const release = () => {
      if (released.current) return;
      released.current = true;
      continueRender(handle);
    };
    const fail = (reason: unknown) => {
      if (!active) return;
      const readinessError = reason instanceof Error ? reason : new Error(String(reason));
      setError(readinessError.message);
      if (released.current) return;
      released.current = true;
      try {
        cancelRender(readinessError);
      } catch {
        // The Player keeps the explicit error UI above; headless rendering is already cancelled.
      }
    };
    Promise.resolve()
      .then(() => Promise.all(readinessStates.flatMap((entry) => [loadTimelineFonts(entry), prepareTimelineTemplates(entry)])))
      .then(
      () => { if (active) setReady(true); },
      (reason: unknown) => fail(reason),
    );
    return () => { active = false; release(); };
  }, [handle, readinessStates]);

  if (error) return <AbsoluteFill style={{ color: '#f88', fontFamily: 'monospace', fontSize: 20, padding: 40, whiteSpace: 'pre-wrap' }}>{error}</AbsoluteFill>;
  return ready ? children() : null;
}

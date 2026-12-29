import { useState, useEffect } from 'react';
import { useApp } from './workbench-context.ts';
import { useTaskCatalog } from './use-task-catalog.ts';
import { workBoard, type Job } from './companion-activity.ts';
import { rpc } from './client.ts';

// Only the selected detail page loads a job's evidence, attempts and source-specific data.
export function useWorkBoard() {
  const { data } = useApp();
  const { catalog, error, ready } = useTaskCatalog(undefined, true);
  const enabled = data.plugins.some(
    (p: { id: string; enabled: boolean }) => p.enabled && p.id === 'delegation',
  );
  const [jobs, update] = useState<Job[]>();
  const [issue, fail] = useState(false);
  useEffect(() => {
    if (!enabled) {
      update([]);
      fail(false);
      return;
    }
    let rev = 0;
    const load = () => {
      const ticket = ++rev;
      void rpc<Job[]>('delegation.list', { brief: true })
        .then((v) => {
          if (ticket === rev) {
            update(v);
            fail(false);
          }
        })
        .catch(() => {
          if (ticket === rev) {
            fail(true);
            update([]);
          }
        });
    };
    const listener = (ev: Event) => {
      if (/^(delegation\.updated|connection.ready)/.test((ev as CustomEvent).detail.type)) load();
    };
    load();
    window.addEventListener('echo-event', listener);
    return () => {
      rev++;
      window.removeEventListener('echo-event', listener);
    };
  }, [enabled]);
  return {
    ready: ready && (!enabled || jobs !== undefined),
    issue: Boolean(issue || error || catalog.unavailable.length),
    rows: workBoard(data, catalog.types, enabled ? (jobs ?? []) : []),
  };
}

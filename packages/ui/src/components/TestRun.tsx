import { Check, X } from 'lucide-react';
import type { TaskTestResult } from '../api/types';

/**
 * A result stays visible. Expand it for counts, command and commit. Greys only: green
 * and red mean Done and Blocked, so the mark and the word say the result.
 */
export function TestRun({ run }: { run: TaskTestResult }) {
  const passed = run.result === 'passed';
  const counts = [
    run.passed === undefined ? null : `${run.passed} passed`,
    run.failed === undefined ? null : `${run.failed} failed`,
  ].filter((count) => count !== null);
  return (
    <details className="m-0 mt-1.5 text-meta text-ink-3" data-test-run={run.result}>
      <summary className="w-fit cursor-pointer font-medium text-ink-2">
        <span className="inline-flex items-center gap-1 align-middle">
          {passed ? <Check aria-hidden className="size-3.5" /> : <X aria-hidden className="size-3.5" />}
          {passed ? 'Tests passed' : 'Tests failed'}
        </span>
      </summary>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        {counts.length > 0 ? <span className="nums">{counts.join(', ')}</span> : null}
        <code className="font-mono [overflow-wrap:anywhere]">{run.command}</code>
        {run.commit === undefined ? null : (
          <span>
            on <code className="font-mono">{run.commit.slice(0, 7)}</code>
          </span>
        )}
      </div>
    </details>
  );
}

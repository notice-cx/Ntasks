import type { ReactNode } from 'react';
import { formatInt } from '../../lib/format';
import { cn } from '../../lib/utils';
import { Tooltip } from './tooltip';

/** A smaller figure inside a chip: how many of its count are live, or were created the same day. */
export interface ChipPart {
  readonly count: number;
  /** The words after the figure; none when its symbol says what it counts. */
  readonly label: string;
  /** A 12 px symbol before the figure. */
  readonly icon?: ReactNode;
  /** The figure's colour; Text 3 when left out. */
  readonly className?: string;
}

/**
 * A count at a glance: a 14 px symbol, the number in Text and one or two
 * words in Text 2, in a round 28 px chip on Surface ringed in Border, and,
 * when given, a smaller figure in a 20 px pill of its own at its end. With
 * `words`, the count's whole meaning, it is a button whose accessible name
 * and tooltip say them, so a mouse, a keyboard, a touch screen and a screen
 * reader all reach them. Without, it is only drawn, beside words that say the
 * same for a screen reader.
 */
export function StatChip({
  icon,
  count,
  label,
  part,
  words,
  kind,
  className,
}: {
  icon: ReactNode;
  count: number;
  label: string;
  part?: ChipPart | null;
  words?: string;
  /** Names the chip for tests and styles, as `data-stat`. */
  kind?: string;
  className?: string;
}) {
  const look = cn(
    'inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface ps-2 text-meta text-ink-2 inset-ring inset-ring-border',
    part ? 'pe-1' : 'pe-2.5',
    className,
  );
  const body = (
    <>
      <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="nums font-semibold text-ink">{formatInt(count)}</span>
      <span>{label}</span>
      {part ? (
        <span
          className={cn(
            'nums ms-0.5 inline-flex h-5 items-center gap-1 rounded-full bg-background px-1.5 text-chip font-medium inset-ring inset-ring-border',
            part.className ?? 'text-ink-3',
          )}
          data-stat-part=""
        >
          {part.icon ? (
            <span aria-hidden className="flex shrink-0">
              {part.icon}
            </span>
          ) : null}
          {formatInt(part.count)}
          {part.label === '' ? null : ` ${part.label}`}
        </span>
      ) : null}
    </>
  );
  if (words === undefined) {
    return (
      <span aria-hidden className={look} data-stat={kind}>
        {body}
      </span>
    );
  }
  return (
    <Tooltip content={words} repeatsName>
      <button
        type="button"
        aria-label={words}
        className={cn(look, 'cursor-default outline-accent focus-visible:outline-2 focus-visible:outline-offset-2')}
        data-stat={kind}
      >
        {body}
      </button>
    </Tooltip>
  );
}

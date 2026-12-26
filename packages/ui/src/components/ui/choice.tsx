import { Check, Star } from 'lucide-react';
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { TASK_CHOICE_KEYS, type TaskChoiceKey } from '../../api/types';
import { choiceName } from '../../lib/task-model';
import { cn } from '../../lib/utils';
import { Kbd } from './kbd';
import { roveFocus } from './rove';

/**
 * Choosing among a decision's options, each named by its letter. `Segmented`
 * answers in place on a row: one press is the answer. `OptionList` is the
 * decision card's list: a press or the letter selects an option, and the
 * card's Answer sends it. `Tabs` switches the view of a page.
 */

export interface ChoiceOption {
  key: TaskChoiceKey;
  label: string;
  detail?: string;
  recommended?: boolean;
}

/** The option a key press names: its letter, either case, among the options offered. */
export function choiceForKey(key: string, options: readonly Pick<ChoiceOption, 'key'>[]): TaskChoiceKey | null {
  const letter = TASK_CHOICE_KEYS.find((candidate) => candidate === key.toLowerCase());
  return letter !== undefined && options.some((option) => option.key === letter) ? letter : null;
}

function optionName(option: ChoiceOption): string {
  return `${choiceName(option.key, option.label)}${option.recommended ? ', recommended' : ''}`;
}

const RecommendedStar = ({ size = 12 }: { size?: number }) => (
  <Star aria-hidden size={size} strokeWidth={2} className="shrink-0 fill-current" />
);

/**
 * A row's answer: the options side by side in one ringed strip, each its key,
 * its label and a star when recommended. On a phone the options wrap, each in
 * its own ring.
 */
export function Segmented({
  question,
  options,
  onChoose,
  disabled = false,
  describedBy,
  className,
}: {
  /** What the options answer; the group's name for a screen reader. */
  question: string;
  options: readonly ChoiceOption[];
  onChoose: (key: TaskChoiceKey) => void;
  disabled?: boolean;
  /** The id of what says more about the options, such as why they are disabled. */
  describedBy?: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={question}
      className={cn(
        'inline-flex max-w-full overflow-hidden rounded-md bg-accent-soft inset-ring inset-ring-accent/60',
        'max-sm:flex-wrap max-sm:gap-1.5 max-sm:overflow-visible max-sm:bg-transparent max-sm:inset-ring-0',
        className,
      )}
    >
      {options.map((option, index) => (
        <button
          key={option.key}
          type="button"
          disabled={disabled}
          aria-label={optionName(option)}
          aria-describedby={describedBy}
          data-choice-option={option.key}
          className={cn(
            'inline-flex h-6.5 items-center gap-1.5 whitespace-nowrap ps-1.25 pe-2.25 text-meta font-semibold text-accent-text outline-none',
            'transition-colors duration-120 hover:bg-accent hover:text-on-accent focus-visible:inset-ring-2 focus-visible:inset-ring-accent',
            'disabled:pointer-events-none disabled:opacity-45',
            index > 0 && 'shadow-[inset_1px_0_0_var(--accent)]',
            'max-sm:rounded-md max-sm:bg-accent-soft max-sm:shadow-none max-sm:inset-ring max-sm:inset-ring-accent/60',
            // On a phone a long label takes more lines rather than running past the screen.
            'max-sm:h-auto max-sm:min-h-7.5 max-sm:max-w-full max-sm:whitespace-normal max-sm:py-1 max-sm:text-start',
          )}
          onClick={() => onChoose(option.key)}
        >
          <Kbd size="sm" className="text-accent-text">
            {option.key.toUpperCase()}
          </Kbd>
          {option.label}
          {option.recommended ? <RecommendedStar /> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * Each answer is a radio button with a letter shortcut. Inside the list, a
 * letter selects its option and ↑ ↓ move between them. `readOnly` draws the
 * options as the record of a choice already made: nothing to press, the
 * chosen one ringed and ticked.
 */
export function OptionList({
  question,
  options,
  value,
  onChange,
  disabled = false,
  readOnly = false,
  describedBy,
  className,
}: {
  question: string;
  options: readonly ChoiceOption[];
  value: TaskChoiceKey | null;
  onChange?: (key: TaskChoiceKey) => void;
  disabled?: boolean;
  readOnly?: boolean;
  /** The id of what says more about the options, such as why they are disabled. */
  describedBy?: string | undefined;
  className?: string;
}) {
  const listId = useId();
  if (readOnly) {
    return (
      <ul aria-label={question} className={cn('m-0 flex list-none flex-col gap-2 p-0', className)}>
        {options.map((option) => {
          const chosen = option.key === value;
          return (
            <li
              key={option.key}
              className={cn(
                OPTION_BOX,
                chosen ? 'bg-accent-soft inset-ring-2 inset-ring-accent' : 'inset-ring inset-ring-border',
              )}
              data-choice-option={option.key}
              data-choice-chosen={chosen ? '' : undefined}
              aria-current={chosen ? 'true' : undefined}
            >
              <OptionFace option={option} chosen={chosen} />
            </li>
          );
        })}
      </ul>
    );
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (roveFocus(event, '[role="radio"]:not([disabled])')) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = choiceForKey(event.key, options);
    if (key === null || disabled) return;
    event.preventDefault();
    onChange?.(key);
  }
  return (
    <div role="radiogroup" aria-label={question} className={cn('flex flex-col gap-2', className)} onKeyDown={onKeyDown}>
      {options.map((option, index) => {
        const selected = option.key === value;
        const detailId = option.detail ? `${listId}-${option.key}` : undefined;
        const description = [detailId, describedBy].filter(Boolean).join(' ') || undefined;
        return (
          <button
            key={option.key}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={optionName(option)}
            aria-describedby={description}
            tabIndex={selected || (value === null && index === 0) ? 0 : -1}
            disabled={disabled}
            data-choice-option={option.key}
            className={cn(
              OPTION_BOX,
              'cursor-pointer shadow-raise transition-colors duration-120',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              'disabled:pointer-events-none disabled:opacity-45',
              selected
                ? 'bg-accent text-on-accent'
                : 'bg-accent-soft/70 text-accent-text inset-ring inset-ring-accent/60 hover:bg-accent-soft hover:inset-ring-2 hover:inset-ring-accent',
            )}
            onClick={() => onChange?.(option.key)}
          >
            <span
              aria-hidden
              className={cn(
                'mt-0.5 grid size-5 place-items-center rounded-full border-2 border-current',
                selected && 'border-on-accent bg-on-accent text-accent',
              )}
            >
              {selected ? <Check size={14} strokeWidth={3} /> : null}
            </span>
            <OptionFace option={option} detailId={detailId} selected={selected} />
          </button>
        );
      })}
    </div>
  );
}

const OPTION_BOX =
  'grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1 rounded-lg px-3.5 py-3 text-start';

function OptionFace({
  option,
  chosen,
  selected = false,
  detailId,
}: {
  option: ChoiceOption;
  /** Only the read-only list marks a recorded choice. */
  chosen?: boolean;
  selected?: boolean;
  detailId?: string | undefined;
}) {
  const readOnly = chosen !== undefined;
  return (
    <>
      <Kbd className={cn('mt-0.5', readOnly ? 'text-ink-2' : 'col-start-3 row-start-1 text-accent-text inset-ring-0')}>
        {option.key.toUpperCase()}
      </Kbd>
      <span className="col-start-2 row-start-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body font-semibold [overflow-wrap:anywhere]">
        {option.label}
        {chosen ? (
          <span className="inline-flex items-center gap-1 text-chip text-accent-text">
            <Check aria-hidden size={14} /> Chosen
          </span>
        ) : option.recommended ? (
          <span className="inline-flex items-center gap-1 text-chip">
            <RecommendedStar /> Recommended
          </span>
        ) : null}
      </span>
      {option.detail ? (
        <span
          id={detailId}
          className={cn(
            'col-span-2 col-start-2 text-label font-normal [overflow-wrap:anywhere]',
            !selected && 'text-ink-2',
          )}
        >
          {option.detail}
        </span>
      ) : null}
    </>
  );
}

/** A tab of `Tabs` or `TabLinks`: the current one ringed on Surface, the others in Text 3. */
function tabClass(on: boolean): string {
  return cn(
    'inline-flex h-6.5 shrink-0 items-center rounded-md px-2.25 text-label font-medium whitespace-nowrap no-underline pointer-coarse:h-10',
    'transition-colors duration-120 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
    on ? 'bg-surface text-ink inset-ring inset-ring-border' : 'text-ink-3 hover:text-ink',
  );
}

/**
 * A page's sections, each at an address of its own, drawn as `Tabs` are: the
 * current one is the page. In a row too narrow for them all, the current one
 * is scrolled into view.
 */
export function TabLinks({
  label,
  items,
  className,
}: {
  label: string;
  items: readonly { to: string; label: ReactNode; current: boolean }[];
  className?: string;
}) {
  const current = useRef<HTMLAnchorElement>(null);
  const shown = items.find((item) => item.current)?.to;
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [shown]);
  return (
    <nav aria-label={label} className={cn('flex gap-0.5', className)}>
      {items.map((item) => (
        <Link
          key={item.to}
          ref={item.current ? current : undefined}
          to={item.to}
          aria-current={item.current ? 'page' : undefined}
          className={tabClass(item.current)}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/** A page's views, such as All, Active and Done: the current one is ringed on Surface. */
export function Tabs<T extends string>({
  label,
  items,
  value,
  onChange,
  className,
}: {
  label: string;
  items: readonly { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn('flex gap-0.5', className)}>
      {items.map((item) => {
        const on = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={on}
            className={tabClass(on)}
            onClick={() => onChange(item.value)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

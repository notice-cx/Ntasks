import {
  RULE_AREA_LIMIT,
  RULE_CATALOG,
  type AreaId,
  type CreateRuleInput,
  type Rule,
  type RuleAction,
  type RuleEffect,
} from '@ntasks/domain';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { refusedField } from '../../api/client';
import type { TaskArea } from '../../api/types';
import { Button } from '../../components/ui/button';
import { Field, FieldError, Input, Select } from '../../components/ui/field';
import { EFFECT_LABELS, ruleTitle, enforcementNote, RuleIcon, PermissionIcon } from './rule-display';

export function RuleComposer({
  initial,
  areaKey = null,
  areas,
  busy,
  error,
  focus = false,
  onCancel,
  onSubmit,
}: {
  initial?: Rule;
  areaKey?: string | null;
  areas: readonly TaskArea[];
  busy: boolean;
  error: Error | null;
  focus?: boolean;
  onCancel?: () => void;
  onSubmit: (draft: CreateRuleInput) => void;
}) {
  const reviewArea = initial?.status === 'draft' ? initial.areaIds[0] : undefined;
  const [instruction, setInstruction] = useState(initial?.instruction ?? '');
  const [action, setAction] = useState<RuleAction>(initial?.action ?? 'guidance');
  const [effect, setEffect] = useState<RuleEffect>(initial?.effect ?? 'ask');
  const [selection, setSelection] = useState<readonly string[] | undefined>(initial?.areaIds);
  const [repository, setRepository] = useState(initial?.repository ?? '');
  const field = useRef<HTMLTextAreaElement>(null);
  const catalog = useRef<HTMLDetailsElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const repo = useRef<HTMLInputElement>(null);
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const areaErrorId = `${id}-areas-error`;
  const areaNames = new Map(areas.map((area) => [area.areaId, area.name]));
  const enabledAreaIds = new Set(areas.filter((area) => area.disabled !== true).map((area) => area.areaId));
  const requiresRepo = action === 'dismiss_stale_review';
  const permission = action === 'release' ? 'deny' : effect;
  const fixedWording = requiresRepo && permission === 'allow';
  const enabled = [...enabledAreaIds];
  // A missing Area in a shared link must never widen the rule to the whole workspace.
  const defaults =
    areaKey !== null
      ? areas.filter((area) => area.key === areaKey && enabledAreaIds.has(area.areaId)).map((area) => area.areaId)
      : (fixedWording && enabled.length > 1) || enabled.length > RULE_AREA_LIMIT
        ? []
        : enabled;
  const selected = selection ?? defaults;

  const shownAreaIds = new Set([...enabled, ...(initial?.areaIds ?? []), ...selected]);
  const hasUnavailableArea = selected.some((id) => !enabledAreaIds.has(id));
  const allSelected = selected.length === enabled.length && !hasUnavailableArea;
  const firstArea = selected[0] !== undefined ? areaNames.get(selected[0]) : undefined;
  const scope =
    selected.length === 0
      ? 'Choose Areas'
      : selected.length === 1
        ? (firstArea ?? 'Unavailable Area')
        : allSelected
          ? `All current Areas (${enabled.length})`
          : `${selected.length} Areas`;
  const displayed = fixedWording
    ? (RULE_CATALOG.find((entry) => entry.action === 'dismiss_stale_review')?.instruction ?? instruction)
    : instruction;
  const words = displayed.trim();
  const effects: readonly RuleEffect[] = requiresRepo
    ? ['allow', 'ask', 'deny']
    : action === 'release'
      ? ['deny']
      : ['ask', 'deny'];
  const canSave =
    words !== '' &&
    selected.length > 0 &&
    selected.length <= RULE_AREA_LIMIT &&
    !hasUnavailableArea &&
    (!requiresRepo || repository.trim() !== '');
  const refused = refusedField(
    error,
    requiresRepo ? ['instruction', 'areaIds', 'effect', 'repository'] : ['instruction', 'areaIds', 'effect'],
  );
  const instructionError = refused === 'instruction' ? error?.message : undefined;
  const areaError =
    reviewArea && !enabledAreaIds.has(reviewArea)
      ? 'Enable the Area that holds the open review before editing this draft.'
      : selected.length > RULE_AREA_LIMIT
        ? `Choose up to ${RULE_AREA_LIMIT} Areas.`
        : hasUnavailableArea
          ? 'Clear unavailable Areas to save your changes.'
          : refused === 'areaIds'
            ? error?.message
            : undefined;

  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);

  useEffect(() => {
    if (options.current && (areaError || refused === 'effect' || selected.length === 0)) options.current.open = true;
  }, [areaError, refused, selected.length]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSave) return;
    onSubmit({
      instruction: words,
      action,
      effect: permission,
      areaIds: selected.map((id) => id as AreaId),
      ...(requiresRepo ? { repository: repository.trim() } : {}),
    });
  }

  function toggleAllAreas() {
    const fixed = reviewArea ? [reviewArea] : [];
    setSelection(allSelected ? fixed : [...fixed, ...enabled.filter((id) => id !== reviewArea)]);
  }

  function chooseRule(example: (typeof RULE_CATALOG)[number]) {
    setInstruction(example.instruction);
    setAction(example.action);
    setEffect(example.effect);
    if (catalog.current) catalog.current.open = false;
    if (example.action === 'dismiss_stale_review') {
      if (selection && selection.length > 1) setSelection(undefined);
      requestAnimationFrame(() => repo.current?.focus());
    } else if (example.action === 'guidance') field.current?.focus();
    else catalog.current?.querySelector('summary')?.focus();
  }

  function changePermission(next: RuleEffect) {
    const preset = RULE_CATALOG.find((entry) => entry.action === action);
    if (preset && action !== 'guidance') {
      const ownerOnly = {
        production_access: 'Only I can read or change live systems.',
        release: preset.instruction,
        retire_duplicate: 'Only I can close tasks as duplicates.',
        database_migration: 'Only I can run database migrations or merge changes that run them.',
        dismiss_stale_review: 'Only I can dismiss outdated CodeRabbit reviews.',
      }[action];
      const ask = requiresRepo ? 'Ask me before dismissing an outdated CodeRabbit review.' : preset.instruction;
      if (instruction === preset.instruction || instruction === ownerOnly || instruction === ask)
        setInstruction(next === 'deny' ? ownerOnly : ask);
    }
    if (!initial && next === 'allow' && selected.length > 1) setSelection([]);
    setEffect(next);
  }

  const editing = onCancel !== undefined;
  return (
    <form onSubmit={save} className="grid min-w-0 gap-3" data-rule-composer="">
      <div className="min-w-0 rounded-xl bg-surface inset-ring inset-ring-border">
        <label className="sr-only" htmlFor={id}>
          {editing ? 'Edit wording' : 'Your instruction'} <span aria-hidden>*</span>
        </label>
        <textarea
          id={id}
          ref={field}
          required={!fixedWording}
          aria-required={!fixedWording}
          readOnly={fixedWording}
          aria-invalid={instructionError ? true : undefined}
          aria-describedby={`${hintId}${instructionError ? ` ${errorId}` : ''}`}
          maxLength={4096}
          rows={fixedWording ? 5 : 3}
          placeholder={editing ? 'Write your rule' : 'Write a rule or choose one below'}
          className="block min-h-20 max-h-80 w-full [field-sizing:content] resize-y rounded-t-xl border-0 bg-transparent px-4 py-4 text-base font-medium text-ink outline-none placeholder:text-ink-3 focus-visible:inset-ring-1 focus-visible:inset-ring-accent sm:px-5"
          value={displayed}
          onChange={(event) => setInstruction(event.target.value)}
        />
        {instructionError ? (
          <div className="px-3 pb-2 sm:px-4" role="alert">
            <FieldError id={errorId}>{instructionError}</FieldError>
          </div>
        ) : null}
        <div className="grid min-w-0 gap-2 border-t border-border px-3 py-3 sm:px-4">
          {editing ? null : (
            <details ref={catalog} className="group min-w-0">
              <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-label font-medium text-accent-text focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                <ChevronRight className="shrink-0 group-open:rotate-90" aria-hidden />
                {action === 'guidance' ? 'Choose a common rule' : ruleTitle(action)}
              </summary>
              <ul className="m-0 mt-1 grid min-w-0 list-none gap-1 p-0 sm:grid-cols-2">
                {RULE_CATALOG.map((example) => (
                  <li key={example.action} className="min-w-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => chooseRule(example)}
                      className="grid min-h-11 w-full min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md bg-background px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <RuleIcon action={example.action} />
                      <span className="min-w-0 text-label text-ink">
                        {example.action === 'guidance' ? 'Write my own' : example.title}
                      </span>
                      {example.action !== 'guidance' ? (
                        <span className="text-meta text-ink-2">{EFFECT_LABELS[example.effect]}</span>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {requiresRepo ? (
            <Field
              label="GitHub repository"
              required
              className="w-full max-w-80"
              error={refused === 'repository' ? error?.message : undefined}
            >
              <Input
                className="max-sm:text-base"
                ref={repo}
                placeholder="owner/repository"
                value={repository}
                onChange={(event) => setRepository(event.target.value)}
              />
            </Field>
          ) : null}

          <details ref={options} className="group min-w-0">
            <summary className="flex min-h-8 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-sm text-label text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
              <PermissionIcon effect={permission} />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {EFFECT_LABELS[permission]} · {scope}
              </span>
              <ChevronRight className="shrink-0 text-ink-3 group-open:rotate-90" size={14} aria-hidden />
            </summary>
            <div className="grid min-w-0 gap-3 pt-3">
              <fieldset
                className="m-0 min-w-0 border-0 p-0"
                aria-invalid={areaError ? true : undefined}
                aria-describedby={`${hintId}${areaError ? ` ${areaErrorId}` : ''}`}
              >
                <legend className="p-0 text-label font-medium text-ink-2">
                  Areas{' '}
                  <span aria-hidden className="text-ink-3">
                    *
                  </span>
                </legend>
                {enabled.length > 3 && !hasUnavailableArea && !fixedWording && enabled.length <= RULE_AREA_LIMIT ? (
                  <button
                    type="button"
                    className="mt-1 text-label text-accent-text hover:underline"
                    onClick={toggleAllAreas}
                  >
                    {allSelected ? (reviewArea ? 'Clear other Areas' : 'Clear all') : 'Select all'}
                  </button>
                ) : null}
                {shownAreaIds.size === 0 ? (
                  <p className="m-0 pt-1 text-label text-ink-3">Add or enable an Area before writing a rule.</p>
                ) : (
                  <div className="mt-1 flex max-h-36 min-w-0 flex-wrap gap-x-4 overflow-auto">
                    {[...shownAreaIds].map((id) => {
                      const checked = selected.includes(id);
                      const available = enabledAreaIds.has(id);
                      const name = areaNames.get(id);
                      return (
                        <label key={id} className="flex min-h-8 min-w-0 items-center gap-2 text-label text-ink">
                          <input
                            type="checkbox"
                            disabled={id === reviewArea || (!available && !checked)}
                            checked={checked}
                            className="size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-accent"
                            onChange={(event) => {
                              const next = event.target.checked;
                              setSelection(next ? [...selected, id] : selected.filter((other) => other !== id));
                            }}
                          />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            {name ?? `Area ${id}`}
                            {available ? '' : ' (unavailable)'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {areaError ? (
                  <div className="mt-1" role="alert">
                    <FieldError id={areaErrorId}>{areaError}</FieldError>
                  </div>
                ) : null}
              </fieldset>

              {effects.length > 1 ? (
                <Field
                  label="Permission"
                  className="w-full max-w-64"
                  error={refused === 'effect' ? error?.message : undefined}
                >
                  <Select
                    className="max-sm:text-base"
                    value={permission}
                    onChange={(event) => changePermission(event.target.value as RuleEffect)}
                  >
                    {effects.map((option) => (
                      <option key={option} value={option}>
                        {EFFECT_LABELS[option]}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
            </div>
          </details>
          {action !== 'guidance' && <p className="m-0 text-meta text-ink-2">{enforcementNote(action)}</p>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 pb-3 sm:px-4">
          <p id={hintId} className="m-0 min-w-0 flex-1 basis-48 text-meta text-ink-2">
            {reviewArea && firstArea ? (
              <>
                The review stays in <strong>{firstArea}</strong>.
              </>
            ) : (
              'An agent reviews your draft before it takes effect.'
            )}
          </p>
          {editing ? (
            <Button variant="ghost" type="button" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          ) : null}
          <Button variant="primary" type="submit" disabled={busy || !canSave}>
            {busy ? 'Saving…' : 'Send for review'}
            <ArrowRight aria-hidden />
          </Button>
        </div>
      </div>
      {editing && initial?.status === 'active' ? (
        <p className="m-0 text-label text-ink-2">
          {initial.effect === 'allow'
            ? 'Saving this edit pauses automatic permission during review.'
            : 'The current restriction stays in force until an agent approves your changes.'}
        </p>
      ) : null}
      {error && refused === null ? (
        <div role="alert">
          <FieldError id={errorId}>{error.message}</FieldError>
        </div>
      ) : null}
    </form>
  );
}

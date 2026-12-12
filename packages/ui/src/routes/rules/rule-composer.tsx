import { RULE_CATALOG, type AreaId, type CreateRuleInput, type RuleAction, type RuleEffect } from '@ntasks/domain';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { TaskArea } from '../../api/types';
import { Button } from '../../components/ui/button';
import { Field, FieldError, Input, Select } from '../../components/ui/field';
import { EFFECT_LABELS, ruleTitle, enforcementNote } from './rule-words';

export function RuleComposer({
  initial,
  areas,
  busy,
  error,
  focus = false,
  reviewArea,
  onCancel,
  onSubmit,
}: {
  initial?: CreateRuleInput;
  areas: readonly TaskArea[];
  busy: boolean;
  error: Error | null;
  focus?: boolean;
  reviewArea?: AreaId;
  onCancel?: () => void;
  onSubmit: (draft: CreateRuleInput) => void;
}) {
  const [instruction, setInstruction] = useState(initial?.instruction ?? '');
  const [action, setAction] = useState<RuleAction>(initial?.action ?? 'guidance');
  const [effect, setEffect] = useState<RuleEffect>(initial?.effect ?? 'ask');
  const [selected, setSelected] = useState<readonly string[]>(initial?.areaIds ?? []);
  const [repository, setRepository] = useState(initial?.repository ?? '');
  const field = useRef<HTMLTextAreaElement>(null);
  const catalog = useRef<HTMLDetailsElement>(null);
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const selectedAreas = selected.flatMap((id) => areas.find((area) => area.areaId === id) ?? []);
  const requiresRepo = action === 'dismiss_stale_review';
  const fixedWording = requiresRepo && effect === 'allow';
  const displayed = fixedWording
    ? (RULE_CATALOG.find((entry) => entry.action === 'dismiss_stale_review')?.instruction ?? instruction)
    : instruction;
  const words = displayed.trim();
  const effects: readonly RuleEffect[] = requiresRepo
    ? ['allow', 'ask', 'deny']
    : action === 'release'
      ? ['deny']
      : ['ask', 'deny'];
  const canSave = words !== '' && selectedAreas.length > 0 && (!requiresRepo || repository.trim() !== '');

  useEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSave) return;
    onSubmit({
      instruction: words,
      action,
      effect,
      areaIds: selectedAreas.map((area) => area.areaId as AreaId),
      ...(requiresRepo ? { repository: repository.trim() } : {}),
    });
  }

  function useRule(example: (typeof RULE_CATALOG)[number]) {
    setInstruction(example.instruction);
    setAction(example.action);
    setEffect(example.effect);
    if (catalog.current) catalog.current.open = false;
    field.current?.focus();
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
          aria-invalid={error ? true : undefined}
          aria-describedby={`${hintId}${error ? ` ${errorId}` : ''}`}
          maxLength={4096}
          rows={3}
          placeholder="What should agents do on your behalf?"
          className="block min-h-24 w-full resize-y rounded-t-xl border-0 bg-transparent px-4 py-4 text-base font-medium text-ink outline-none placeholder:text-ink-3 focus-visible:inset-ring-1 focus-visible:inset-ring-accent sm:px-5"
          value={displayed}
          onChange={(event) => setInstruction(event.target.value)}
        />
        <div className="grid gap-3 border-t border-border px-3 py-3 sm:px-4">
          {editing ? null : (
            <details ref={catalog} className="group min-w-0">
              <summary className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-label font-medium text-accent-text focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                <ChevronRight className="shrink-0 group-open:rotate-90" aria-hidden />
                Choose a common rule
              </summary>
              <ul className="m-0 mt-1 grid min-w-0 list-none gap-1 p-0 sm:grid-cols-2">
                {RULE_CATALOG.map((example) => (
                  <li key={example.action} className="min-w-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => useRule(example)}
                      className="flex min-h-11 w-full min-w-0 flex-wrap items-baseline justify-between gap-x-2 rounded-lg bg-background px-3 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <span className="min-w-0 text-label text-ink">{example.title}</span>
                      <span className="text-meta text-ink-3">{EFFECT_LABELS[example.effect]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <fieldset className="m-0 min-w-0 border-0 p-0" aria-describedby={hintId}>
            <legend className="p-0 text-label font-medium text-ink-2">
              Areas{' '}
              <span aria-hidden className="text-ink-3">
                *
              </span>
            </legend>
            {areas.length === 0 ? (
              <p className="m-0 pt-1 text-label text-ink-3">Add an Area before writing a rule.</p>
            ) : (
              <div className="mt-1 flex max-h-36 min-w-0 flex-wrap gap-x-4 overflow-auto">
                {areas.map((area) => (
                  <label key={area.areaId} className="flex min-h-8 min-w-0 items-center gap-2 text-label text-ink">
                    <input
                      type="checkbox"
                      disabled={area.areaId === reviewArea}
                      checked={selected.includes(area.areaId)}
                      className="size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-accent"
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((before) =>
                          checked ? [...before, area.areaId] : before.filter((id) => id !== area.areaId),
                        );
                      }}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{area.name}</span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="m-0 mb-1.5 text-label font-medium text-ink-2">Action</p>
              <p className="m-0 min-h-7.5 rounded-md bg-background px-2.25 py-1.25 text-label text-ink">
                {ruleTitle(action)}
              </p>
            </div>
            <Field label="Agent permission">
              <Select
                className="max-sm:text-base"
                value={effect}
                onChange={(event) => setEffect(event.target.value as RuleEffect)}
              >
                {effects.map((option) => (
                  <option key={option} value={option}>
                    {EFFECT_LABELS[option]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {requiresRepo ? (
            <Field label="GitHub repository" required className="w-full max-w-80">
              <Input
                className="max-sm:text-base"
                placeholder="owner/repository"
                value={repository}
                onChange={(event) => setRepository(event.target.value)}
              />
            </Field>
          ) : null}
          <p className="m-0 text-meta text-ink-2">{enforcementNote(action, effect)}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 px-3 pb-3 sm:px-4">
          {editing ? (
            <Button variant="ghost" type="button" onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
          ) : null}
          <Button variant="primary" type="submit" disabled={busy || !canSave}>
            {busy ? 'Saving…' : 'Save draft'}
            <ArrowRight aria-hidden />
          </Button>
        </div>
      </div>
      <p id={hintId} className="m-0 text-label text-ink-2">
        {reviewArea && selectedAreas[0] ? (
          <>
            The open review task stays in <strong>{selectedAreas[0].name}</strong>.{' '}
          </>
        ) : selectedAreas[0] ? (
          <>
            A review task opens in <strong>{selectedAreas[0].name}</strong>.{' '}
          </>
        ) : (
          'Choose at least one Area. '
        )}
        Agents tailor the rule to each Area. Approved drafts become active automatically.
      </p>
      {editing && initial?.effect === 'allow' ? (
        <p className="m-0 text-label text-ink-2">Saving this edit pauses automatic permission during review.</p>
      ) : null}
      {error ? (
        <div role="alert">
          <FieldError id={errorId}>{error.message}</FieldError>
        </div>
      ) : null}
    </form>
  );
}

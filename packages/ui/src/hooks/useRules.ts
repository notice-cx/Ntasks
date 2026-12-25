import type { ChangeRuleInput, CreateRuleInput, Rule } from '@ntasks/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTasksApi } from '../api/context';
import type { NamesActors } from '../api/types';
import { useAccount, useIsOwner, useWorkspace } from './useWorkspace';
import { useCapabilities } from './useTasks';

export function useCanManageRules(): boolean {
  const rules = useCapabilities().rules === true;
  const owner = useIsOwner();
  const account = useAccount(rules).data;
  return rules && owner && account?.session === 'browser';
}

function useRuleKey() {
  return ['rules', useWorkspace().workspace.workspaceId] as const;
}

export function useRules() {
  const api = useTasksApi();
  return useQuery({
    queryKey: [...useRuleKey(), 'list'],
    queryFn: ({ signal }) => api.rules!(signal),
    refetchInterval: (query) => (query.state.data?.some((rule) => rule.status === 'draft') ? 15_000 : 60_000),
  });
}

export function useRule(id: string) {
  const api = useTasksApi();
  return useQuery({
    queryKey: [...useRuleKey(), id],
    queryFn: ({ signal }) => api.rule!(id, signal),
    refetchInterval: (query) => (query.state.data?.status === 'draft' ? 15_000 : 60_000),
  });
}

export function useRuleActivity(enabled = true) {
  const api = useTasksApi();
  return useQuery({
    queryKey: [...useRuleKey(), 'activity'],
    queryFn: ({ signal }) => api.ruleActivity!(signal),
    enabled: enabled && api.ruleActivity !== undefined,
    refetchInterval: 60_000,
  });
}

export function useSaveRule() {
  const api = useTasksApi();
  const key = useRuleKey();
  const client = useQueryClient();

  return useMutation({
    mutationFn: (input: { id: string; change: ChangeRuleInput } | { draft: CreateRuleInput }) =>
      'id' in input ? api.changeRule!(input.id, input.change) : api.createRule!(input.draft),
    onSuccess: async (rule) => {
      await client.cancelQueries({ queryKey: [...key, rule.id] });
      client.setQueryData<Rule & NamesActors>([...key, rule.id], (previous) => ({
        ...(previous?.actors === undefined ? {} : { actors: previous.actors }),
        ...rule,
        history: rule.history.length > 0 ? rule.history : (previous?.history ?? []),
      }));
      void client.invalidateQueries({ queryKey: [...key, rule.id] });
      void client.invalidateQueries({ queryKey: [...key, 'list'] });
      void client.invalidateQueries({ queryKey: [...key, 'activity'] });
      void client.invalidateQueries({ queryKey: ['tasks'] });
      void client.invalidateQueries({ queryKey: ['task'] });
    },
  });
}

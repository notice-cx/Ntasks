import { RULE_ACTIONS, RULE_AREA_LIMIT, RULE_CATALOG, RULE_ID } from '@ntasks/domain';
import { booleanArg, modelArg, textArg, type Args } from '../args.ts';
import { SCOPES } from '../auth.ts';
import { areaOf } from '../lookup.ts';
import {
  RULE_INPUT_LIMITS,
  checkRulesInput,
  reviewRule,
  reviewRuleInput,
  ruleAccess,
  ruleArg,
  ruleOperation,
  ruleView,
} from '../rules.ts';
import { READ, schema, type TaskTool, type ToolContext } from './read-tools.ts';
import { MODEL, WRITE } from './write-tools.ts';

const AREA = { type: 'string', description: 'The Area ID, key or task prefix from list_areas.' };
const REPOSITORY = { type: 'string', description: 'The GitHub repository as owner/repository.' };
const RULE = { type: 'string', pattern: RULE_ID.source, description: 'The Rule ID, for example rule-1.' };
const VERSION = { type: 'integer', minimum: 1, description: 'The exact version returned by get_rule or check_rules.' };

async function areaId(context: ToolContext, args: Args) {
  return (await areaOf(context, textArg(args, 'area', 128, true)!, 'name')).id;
}

export const RULE_TOOLS: readonly TaskTool[] = [
  {
    name: 'list_rules',
    description:
      'List workspace Rules and their current states within your accessible Areas. Request the catalog to see supported actions and instructions. A stale review dismissal allow rule uses the catalog instruction verbatim and names the repository.',
    scope: SCOPES.read,
    annotations: READ,
    inputSchema: schema({ include_catalog: { type: 'boolean' } }),
    async run(context, args) {
      const includeCatalog = booleanArg(args, 'include_catalog');
      const rules = await ruleOperation(async () => context.engine.listRules(await ruleAccess(context)));
      return {
        rules: rules.map(({ id, version, status, action, effect, areaIds, repository, taskId }) => ({
          id,
          version,
          status,
          action,
          effect,
          areaIds,
          ...(repository === undefined ? {} : { repository }),
          taskId,
        })),
        ...(includeCatalog ? { catalog: RULE_CATALOG } : {}),
      };
    },
  },
  {
    name: 'get_rule',
    description:
      'Read a Rule’s current version, written instruction, review task and history. When canReview is true, you have write access in all its Areas and can claim the review task if it is ready.',
    scope: SCOPES.read,
    annotations: READ,
    inputSchema: schema({ rule: RULE }, ['rule']),
    async run(context, args) {
      return ruleView(context, ruleArg(args.rule));
    },
  },
  {
    name: 'check_rules',
    description:
      'Check standing Rules for the exact Area, action and, for a GitHub action, repository. The enforcement field says whether Ntasks enforces the action, a connected tool enforces it, or the rule provides guidance. The connected tool verifies the exact target and current evidence before acting. Call before relying on standing permission or asking again.',
    scope: SCOPES.read,
    annotations: READ,
    inputSchema: schema({ area: AREA, action: { type: 'string', enum: RULE_ACTIONS }, repository: REPOSITORY }, [
      'area',
      'action',
    ]),
    async run(context, args) {
      const input = checkRulesInput({ ...args, areaId: await areaId(context, args) });
      const scope = await ruleAccess(context);
      return ruleOperation(() => context.engine.checkRules(scope, input));
    },
  },
  {
    name: 'review_rule',
    description:
      'Activate the exact Rule draft you verified. Read it with get_rule and confirm canReview before claiming its linked task. Check the action and conditions and supply evidence and an adaptation for each Area. Use the Why, Purpose, Scope and Execution headings in order. Get any missing choice through a linked decision answered directly in Ntasks. Use a separate task for missing integration setup.',
    scope: SCOPES.write,
    annotations: WRITE,
    inputSchema: schema(
      {
        rule: RULE,
        version: VERSION,
        summary: {
          type: 'string',
          maxLength: RULE_INPUT_LIMITS.summary,
          description: 'Markdown with nonempty ## Why, ## Purpose, ## Scope and ## Execution sections, in order.',
        },
        evidence: { type: 'string', maxLength: RULE_INPUT_LIMITS.evidence },
        adaptations: {
          type: 'array',
          minItems: 1,
          maxItems: RULE_AREA_LIMIT,
          items: schema(
            {
              areaId: { type: 'string', description: 'The exact Area ID from get_rule.' },
              details: {
                type: 'string',
                maxLength: RULE_INPUT_LIMITS.details,
                description:
                  'When this rule applies, the actual tools and safeguards. Include only details visible in this Area.',
              },
            },
            ['areaId', 'details'],
          ),
        },
        model: MODEL,
      },
      ['rule', 'version', 'summary', 'evidence', 'adaptations'],
    ),
    async run(context, args) {
      return reviewRule(context, ruleArg(args.rule), reviewRuleInput(args), modelArg(args));
    },
  },
];

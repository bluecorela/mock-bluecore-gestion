import type { StoryLoadItemDto } from './story-load.dto';
import { planStoryLoad, type StoryLoadContext } from './story-load.planner';
import {
  mapLoadStory,
  type StoryLoadRepository,
} from './story-load.repository';

export async function buildStoryLoadPlan(
  repository: StoryLoadRepository,
  sprint: StoryLoadContext['sprint'] & { startDate: string; endDate: string },
  rows: StoryLoadItemDto[],
  knownStories: StoryLoadContext['stories'] = [],
  options?: Parameters<typeof planStoryLoad>[2],
) {
  const sourcedKeys = (source: 'jira' | 'azure') => [
    ...new Set(
      rows.flatMap((row) =>
        row.externalSource === source && row.externalKey
          ? [row.externalKey]
          : [],
      ),
    ),
  ];
  const jiraKeys = sourcedKeys('jira');
  const azureKeys = sourcedKeys('azure');
  const codes = [
    ...new Set([
      ...rows.flatMap(({ code }) =>
        code && !knownStories.some((story) => story.code === code)
          ? [code]
          : [],
      ),
      ...jiraKeys.filter(
        (key) => !knownStories.some(({ code }) => code === key),
      ),
    ]),
  ];
  const [matches, jira, azure, members] = await Promise.all([
    codes.length ? repository.findStoriesByCodes(codes) : [],
    jiraKeys.length
      ? repository.findStoriesByReferences(sprint.teamId, 'jira', jiraKeys)
      : [],
    azureKeys.length
      ? repository.findStoriesByReferences(sprint.teamId, 'azure', azureKeys)
      : [],
    repository.findAssigneeMembers(
      sprint.teamId,
      sprint.startDate,
      sprint.endDate,
    ),
  ]);
  const stories = new Map(
    [...matches, ...jira, ...azure].map((match) => [
      match.id,
      mapLoadStory(match),
    ]),
  );
  for (const story of knownStories) stories.set(story.id, story);
  const context = {
    sprint,
    stories: [...stories.values()],
    team: members,
  };
  const plan = planStoryLoad(rows, context, options);
  if (!plan.needsDirectory) return plan;
  const directory = await repository.findAssigneeDirectory();
  return planStoryLoad(rows, { ...context, directory }, options);
}

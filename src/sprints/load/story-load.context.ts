import type { OrganizationService } from '../../organization/services/organization.service';
import type { StoryLoadItemDto } from './story-load.dto';
import { planStoryLoad, type StoryLoadContext } from './story-load.planner';
import {
  mapLoadStory,
  type StoryLoadRepository,
} from './story-load.repository';

export async function buildStoryLoadPlan(
  repository: StoryLoadRepository,
  organization: OrganizationService,
  sprint: StoryLoadContext['sprint'],
  rows: StoryLoadItemDto[],
  knownStories: StoryLoadContext['stories'] = [],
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
  const [matches, jira, azure, members, leaders] = await Promise.all([
    codes.length ? repository.findStoriesByCodes(codes) : [],
    jiraKeys.length
      ? repository.findStoriesByReferences(sprint.teamId, 'jira', jiraKeys)
      : [],
    azureKeys.length
      ? repository.findStoriesByReferences(sprint.teamId, 'azure', azureKeys)
      : [],
    repository.findAssigneeMembers(sprint.teamId),
    organization.findTeamLeaders(sprint.teamId),
  ]);
  const people = new Map(members.map((member) => [member.id, member]));
  for (const leader of [leaders.architect, leaders.scrumMaster]) {
    if (leader)
      people.set(leader.id, {
        id: leader.id,
        name: leader.fullName ?? null,
        email: leader.email?.trim().toLowerCase() || null,
      });
  }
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
    team: [...people.values()],
  };
  const plan = planStoryLoad(rows, context);
  if (!plan.needsDirectory) return plan;
  const directory = await repository.findAssigneeDirectory();
  return planStoryLoad(rows, { ...context, directory });
}

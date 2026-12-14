import { type SkillRef, skillNameKey } from "@tishu/shared";

/** A skill in a form: one from the team's list has an id; a new one has only its name until it's saved. */
export type PickedSkill = { id?: string; name: string };

/** What the API takes: ids for skills from the list, names for new ones. */
export const skillRefsOf = (picked: readonly PickedSkill[]): SkillRef[] =>
  picked.map((skill) => (skill.id ? { id: skill.id } : { name: skill.name }));

/** Whether two lists hold the same skills, in any order and any case. */
export const sameSkills = (a: readonly PickedSkill[], b: readonly PickedSkill[]) =>
  a.length === b.length &&
  a.every((skill) => b.some((other) => skillNameKey(other.name) === skillNameKey(skill.name)));

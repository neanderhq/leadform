// Bounded linear email validation shared by the browser and authoritative server.
export function validEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /\s/.test(value)) return false;
  const at = value.indexOf('@');
  if (at < 1 || at !== value.lastIndexOf('@')) return false;
  const domain = value.slice(at + 1), dot = domain.indexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

export const defaultFollowUpQueue = 'General';
export const maxFollowUpRules = 10;
export const maxQueueNameLength = 80;

export function routingChoices(question) {
  if (question?.type === 'multiple') return question.options ?? [];
  if (question?.type === 'yesno') return ['Yes', 'No'];
  return [];
}

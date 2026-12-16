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

export const campaignFields = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
export const maxCampaignValueLength = 200;

export function campaignValue(input) {
  if (typeof input !== 'string' || input.length > maxCampaignValueLength || /[\x00-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(input)) return '';
  return input.trim();
}

export function readCampaign(input) {
  const campaign = {};
  for (const field of campaignFields) {
    const value = campaignValue(input?.[field]);
    if (value) campaign[field] = value;
  }
  return campaign;
}

export function routingChoices(question) {
  if (question?.type === 'multiple') return question.options ?? [];
  if (question?.type === 'yesno') return ['Yes', 'No'];
  return [];
}

export const maxEstimateInput = 100_000;
export const maxEstimateUnitLength = 40;
export const maxEstimateAssumptionsLength = 400;

function estimateText(value, limit) {
  return typeof value === 'string' && value.length <= limit
    && !/[\x00-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(value) ? value.trim() : '';
}

function estimateHundredths(value) {
  if (!['number', 'string'].includes(typeof value)) return null;
  const decimal = String(value).trim();
  if (!/^(?:\d{1,6}(?:\.\d{0,2})?|\.\d{1,2})$/.test(decimal) || Number(decimal) > maxEstimateInput) return null;
  return Math.round(Number(decimal) * 100);
}

export function validateEstimateRule(rule, questions) {
  if (rule === null) return { rule: null };
  const quantity = questions.find(question => question.id === rule?.quantityId);
  if (quantity?.type !== 'number') return { error: 'Select a numeric question for the estimate quantity.' };
  const unit = estimateText(rule.unit, maxEstimateUnitLength);
  const assumptions = estimateText(rule.assumptions, maxEstimateAssumptionsLength);
  if (!unit || !assumptions) return { error: 'Enter estimate units and assumptions.' };

  const choiceId = rule.choiceId;
  const choices = choiceId === '' ? [''] : routingChoices(questions.find(question => question.id === choiceId));
  const rates = rule.rates;
  if (!choices.length || !Array.isArray(rates) || rates.length !== choices.length) {
    return { error: 'Enter one estimate rate range for each available answer, or use fixed rates.' };
  }
  const byChoice = new Map(rates.map(rate => [rate?.choice, rate]));
  const normalized = [];
  for (const choice of choices) {
    const rate = byChoice.get(choice);
    const low = estimateHundredths(rate?.low);
    const high = estimateHundredths(rate?.high);
    if (low === null || high === null || low > high) {
      return { error: `Enter ascending estimate rates from 0 to ${maxEstimateInput} with up to two decimal places.` };
    }
    normalized.push({ choice, low: low / 100, high: high / 100 });
  }
  return { rule: { quantityId: quantity.id, choiceId, unit, assumptions, rates: normalized } };
}

export function calculateEstimate(rule, answers) {
  if (!rule) return {};
  const answer = answers[rule.quantityId];
  if (answer === undefined || answer.trim() === '') return {};
  const quantity = estimateHundredths(answer);
  if (quantity === null) {
    return { error: `Enter a quantity from 0 to ${maxEstimateInput} with up to two decimal places.` };
  }
  const choice = rule.choiceId ? answers[rule.choiceId] : '';
  const rate = rule.rates.find(item => item.choice === choice);
  if (!rate) return {};
  return { estimate: {
    low: quantity * estimateHundredths(rate.low) / 10_000,
    high: quantity * estimateHundredths(rate.high) / 10_000,
    unit: rule.unit,
    assumptions: rule.assumptions,
  } };
}

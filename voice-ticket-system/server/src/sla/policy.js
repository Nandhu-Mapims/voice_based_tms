// SLA policy: targets per priority, default working hours, and the closure rules. Admins change
// it on the SLA page. The default targets are placeholders: each service department must supply
// realistic targets before the pilot (plan §2).
import { HttpError } from '../http.js';
import { Setting } from '../models.js';
import { PRIORITIES } from '../routing/engine.js';
import { isValidHours } from './clock.js';

const SETTINGS_ID = 'sla.policy';
const MAX_TARGET_MINUTES = 60 * 24 * 60; // 60 days

export const DEFAULT_SLA_POLICY = Object.freeze({
  // Business minutes from the moment the department receives the ticket.
  targets: {
    URGENT: { responseMinutes: 30, resolutionMinutes: 240 },
    HIGH: { responseMinutes: 60, resolutionMinutes: 480 },
    NORMAL: { responseMinutes: 240, resolutionMinutes: 1440 },
  },
  // For departments without their own working hours.
  defaultHours: { days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '20:00' },
  // Days after which a resolved ticket the requester has not answered is closed automatically.
  // Off (null) until management approves a policy.
  autoCloseResolvedAfterDays: null,
  // How long after closing the requester may still reopen a ticket.
  reopenWindowDays: 7,
  // The department is warned when this share of the resolution target has passed.
  warnAtPercent: 80,
});

export async function slaPolicy() {
  const stored = await Setting.findById(SETTINGS_ID).lean();
  return { ...structuredClone(DEFAULT_SLA_POLICY), ...(stored?.value ?? {}) };
}

export async function saveSlaPolicy(policy, actor) {
  await Setting.updateOne(
    { _id: SETTINGS_ID },
    { $set: { value: policy, updatedBy: actor } },
    { upsert: true },
  );
}

const minutes = (value, name) => {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TARGET_MINUTES)
    throw new HttpError(
      400,
      `${name} must be a whole number of minutes from 1 to ${MAX_TARGET_MINUTES}`,
    );
  return value;
};

/** Validates working hours; null clears them. */
export function cleanHours(value, name = 'Working hours') {
  if (value === null) return null;
  const hours = value?.always
    ? { always: true }
    : {
        days: [...new Set(value?.days ?? [])].sort(),
        start: value?.start,
        end: value?.end,
      };
  if (!isValidHours(hours))
    throw new HttpError(400, `${name}: choose at least one day and an end time after the start`);
  return hours;
}

/** One category's override: both targets, or null to use the policy. */
export function cleanCategorySla(value) {
  if (value === null || (value && !value.responseMinutes && !value.resolutionMinutes)) return null;
  const response = minutes(value?.responseMinutes, 'Response target');
  const resolution = minutes(value?.resolutionMinutes, 'Resolution target');
  if (resolution < response)
    throw new HttpError(400, 'The resolution target must not be shorter than the response target');
  return { responseMinutes: response, resolutionMinutes: resolution };
}

export function cleanSlaPolicy(input, base = DEFAULT_SLA_POLICY) {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'The SLA policy is required');
  const next = structuredClone({ ...DEFAULT_SLA_POLICY, ...base });
  if (input.targets !== undefined) {
    for (const priority of PRIORITIES) {
      const target = input.targets?.[priority];
      if (!target) throw new HttpError(400, `Targets for ${priority} are required`);
      next.targets[priority] = cleanCategorySla(target) ?? next.targets[priority];
    }
  }
  if (input.defaultHours !== undefined)
    next.defaultHours = cleanHours(input.defaultHours, 'Default working hours');
  if (input.autoCloseResolvedAfterDays !== undefined) {
    const days = input.autoCloseResolvedAfterDays;
    if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 60))
      throw new HttpError(400, 'Automatic closure must be off or 1–60 days');
    next.autoCloseResolvedAfterDays = days;
  }
  if (input.reopenWindowDays !== undefined) {
    const days = input.reopenWindowDays;
    if (!(Number.isInteger(days) && days >= 0 && days <= 90))
      throw new HttpError(400, 'The reopen window must be 0–90 days');
    next.reopenWindowDays = days;
  }
  if (input.warnAtPercent !== undefined) {
    const percent = input.warnAtPercent;
    if (!(Number.isInteger(percent) && percent >= 50 && percent <= 95))
      throw new HttpError(400, 'The warning must come at 50–95% of the resolution target');
    next.warnAtPercent = percent;
  }
  return next;
}

/**
 * The targets for a ticket. A category override sets the normal targets; a higher priority
 * never gets longer than its own policy target.
 */
export function targetsFor({ priority, category }, policy) {
  const byPriority = policy.targets[priority] ?? policy.targets.NORMAL;
  const override = category?.sla?.responseMinutes ? category.sla : null;
  if (!override) return { ...byPriority };
  if (priority === 'NORMAL')
    return {
      responseMinutes: override.responseMinutes,
      resolutionMinutes: override.resolutionMinutes,
    };
  return {
    responseMinutes: Math.min(override.responseMinutes, byPriority.responseMinutes),
    resolutionMinutes: Math.min(override.resolutionMinutes, byPriority.resolutionMinutes),
  };
}

// Idempotent baseline master data: departments and categories, matched on their code.
// Records not named in the file are left alone; HoDs and employees are set up separately.
import { Category, Department } from './models.js';
import { PRIORITIES } from './routing/engine.js';

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`);
  return value.trim();
}

export function validateSeed(data) {
  const departments = (data?.departments ?? []).map((item, index) => ({
    code: requireText(item.code, `departments[${index}].code`).toUpperCase(),
    name: requireText(item.name, `departments[${index}].name`),
    // Seed files describe service departments, so they receive tickets unless the file says otherwise.
    receivesTickets: item.receivesTickets ?? true,
    active: item.active ?? true,
  }));
  const categories = (data?.categories ?? []).map((item, index) => {
    const label = `categories[${index}]`;
    if (!Array.isArray(item.keywords) || item.keywords.some((k) => typeof k !== 'string'))
      throw new Error(`${label}.keywords must be a list of text`);
    if (item.autoRoute !== undefined && typeof item.autoRoute !== 'boolean')
      throw new Error(`${label}.autoRoute must be true or false`);
    if (item.priority !== undefined && !PRIORITIES.includes(item.priority))
      throw new Error(`${label}.priority must be one of ${PRIORITIES.join(', ')}`);
    if (item.restricted !== undefined && typeof item.restricted !== 'boolean')
      throw new Error(`${label}.restricted must be true or false`);
    return {
      code: requireText(item.code, `${label}.code`).toUpperCase(),
      name: requireText(item.name, `${label}.name`),
      department: requireText(item.department, `${label}.department`).toUpperCase(),
      keywords: item.keywords.map((k) => k.trim()).filter(Boolean),
      autoRoute: item.autoRoute ?? true,
      priority: item.priority ?? 'NORMAL',
      // Left alone when the file does not say, so a re-seed never lifts a restriction an admin set.
      restricted: item.restricted,
      active: item.active ?? true,
    };
  });
  for (const list of [departments, categories]) {
    const codes = list.map((item) => item.code);
    const duplicate = codes.find((code, i) => codes.indexOf(code) !== i);
    if (duplicate) throw new Error(`Code ${duplicate} appears more than once`);
  }
  return { departments, categories };
}

// Writes only when a field differs, so a repeat run reports "unchanged" and keeps updatedAt.
async function upsertByCode(Model, code, fields, counts) {
  const existing = await Model.findOne({ code }).lean();
  if (!existing) {
    await Model.create({ code, ...fields });
    counts.inserted += 1;
    return;
  }
  const changed = Object.entries(fields).some(
    ([key, value]) => JSON.stringify(existing[key]) !== JSON.stringify(value),
  );
  if (!changed) {
    counts.unchanged += 1;
    return;
  }
  await Model.updateOne({ code }, { $set: fields }, { runValidators: true });
  counts.updated += 1;
}

export async function applySeed(data) {
  const { departments, categories } = validateSeed(data);
  const summary = {
    departments: { inserted: 0, updated: 0, unchanged: 0 },
    categories: { inserted: 0, updated: 0, unchanged: 0 },
  };

  for (const { code, name, receivesTickets, active } of departments) {
    await upsertByCode(Department, code, { name, receivesTickets, active }, summary.departments);
  }

  // The routing ruleset picks up these changes as a new version when it is next used.
  for (const {
    code,
    name,
    department,
    keywords,
    autoRoute,
    priority,
    restricted,
    active,
  } of categories) {
    const owner = await Department.findOne({ code: department }).select('_id');
    if (!owner) throw new Error(`Category ${code} names unknown department ${department}`);
    await upsertByCode(
      Category,
      code,
      {
        name,
        keywords,
        autoRoute,
        priority,
        active,
        department: owner._id,
        ...(restricted === undefined ? {} : { restricted }),
      },
      summary.categories,
    );
  }
  return summary;
}

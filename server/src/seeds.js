// Idempotent baseline master data: departments and categories, matched on their code.
// Records not named in the file are left alone; employees come from the HR import.
import { Category, Department } from './models.js';
import { PRIORITIES } from './routing/engine.js';

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required`);
  return value.trim();
}

function codeList(value, label) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${label} must be a list of department codes`);
  return [...new Set(value.map((code) => requireText(code, label).toUpperCase()))];
}

export function validateSeed(data) {
  const departments = (data?.departments ?? []).map((item, index) => ({
    code: requireText(item.code, `departments[${index}].code`).toUpperCase(),
    name: requireText(item.name, `departments[${index}].name`),
    // Seed files describe service departments, so they receive tickets unless the file says otherwise.
    receivesTickets: item.receivesTickets ?? true,
    active: item.active ?? true,
    // HR departments whose employees are this department's staff, by code. Left alone when the
    // file does not say, so a re-seed never undoes what an admin ticked.
    staffDepartments: codeList(item.staffDepartments, `departments[${index}].staffDepartments`),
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

  // After every department exists: the linked ones may be in this file or come from the HR import.
  for (const { code, staffDepartments } of departments) {
    if (!staffDepartments) continue;
    const linked = await Department.find({ code: { $in: staffDepartments }, active: true })
      .select('code')
      .lean();
    const missing = staffDepartments.filter(
      (wanted) => wanted === code || !linked.some((item) => item.code === wanted),
    );
    if (missing.length)
      throw new Error(
        `Department ${code}: no other active department with code ${missing.join(', ')} (run the HR import first, before seeds/example.json)`,
      );
    const ids = staffDepartments.map((wanted) => linked.find((item) => item.code === wanted)._id);
    summary.staffLinks ??= { inserted: 0, updated: 0, unchanged: 0 };
    await upsertByCode(Department, code, { staffDepartments: ids }, summary.staffLinks);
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

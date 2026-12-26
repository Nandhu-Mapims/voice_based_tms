// Routing explanations shared by the staff ticket screens and the admin Routing page.

export const REASON_TEXT = {
  NO_MATCH: 'No category keyword matched.',
  LOW_SCORE: 'The match was weaker than the minimum score.',
  AMBIGUOUS: 'Two departments matched almost equally.',
  MULTIPLE_ISSUES: 'The text seems to describe problems for different departments.',
  MANUAL_CATEGORY: 'This category is always routed by a person.',
  NO_OWNER: 'The department has no active staff to pick it up.',
  SUGGEST_MODE: 'Automatic assignment is off; the rules only suggest.',
  AI_DISAGREES: 'The AI read the text and suggests another department than the keywords.',
  ERROR: 'Routing failed, so the ticket was kept for triage.',
};

export const PRIORITY_LABELS = { NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };

/** The translation key of a priority's name ("priorityHigh"). */
export const priorityKey = (priority) =>
  `priority${priority.charAt(0)}${priority.slice(1).toLowerCase()}`;

/** Priority as a badge; Normal only with `showNormal`. With `t`, the name is translated. */
export function PriorityBadge({ priority, t, showNormal = false }) {
  if (!priority || (priority === 'NORMAL' && !showNormal)) return null;
  return (
    <span className={`badge priority-${priority.toLowerCase()}`}>
      {t ? t(priorityKey(priority)) : PRIORITY_LABELS[priority]}
    </span>
  );
}

/** Departments the rules considered, with their score and the words that matched. */
export function Candidates({ candidates }) {
  if (!candidates?.length) return <p>No department matched.</p>;
  return (
    <ul className="candidates">
      {candidates.map((candidate) => (
        <li key={candidate.departmentId}>
          <strong>{candidate.departmentName}</strong> <small>score {candidate.score}</small>
          {candidate.categories?.map((category) => (
            <div key={category.code ?? category.name}>
              <small>
                {category.name}: {category.terms.map((term) => `“${term}”`).join(', ')}
              </small>
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

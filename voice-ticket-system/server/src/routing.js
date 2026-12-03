// Deterministic routing makes a wrong or ambiguous suggestion visible to triage.
export function suggestRoute(description, categories) {
  const words = String(description || '').toLocaleLowerCase('en-IN');
  const ranked = categories
    .map((category) => {
      const score = (category.keywords || []).reduce((total, keyword) => {
        const term = String(keyword).toLocaleLowerCase('en-IN').trim();
        if (!term || !words.includes(term)) return total;
        return total + Math.max(1, term.split(/\s+/).length);
      }, 0);
      return { category, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!ranked.length || (ranked[1] && ranked[0].score === ranked[1].score)) return null;
  const winner = ranked[0].category;
  if (!winner.department?.active || !winner.department?.hod) return null;
  return { category: winner, department: winner.department, hod: winner.department.hod };
}

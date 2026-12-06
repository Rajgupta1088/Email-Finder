export const emailCategoryKey = value => value?.trim().toLowerCase() || '';

export function uniqueEmailCategories(values) {
  const categories = new Map();
  for (const value of values) {
    const key = emailCategoryKey(value);
    if (!key) continue;
    const label = value.trim();
    if (!categories.has(key) || label < categories.get(key)) categories.set(key, label);
  }
  return [...categories.values()].sort((a, b) => a.localeCompare(b, 'en'));
}

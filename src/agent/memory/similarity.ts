/**
 * Text similarity utilities for memory dedup / conflict detection (Phase 2).
 * Lightweight, local, dependency-free: normalization + synonym folding +
 * Jaccard token similarity + containment scoring.
 */

/** Common words that carry no meaning for fact comparison. */
const STOPWORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'about', 'as',
  'and', 'or', 'but', 'so', 'than', 'then', 'that', 'this', 'these', 'those',
  'it', 'its', 'he', 'she', 'they', 'them', 'his', 'her', 'their',
  'i', 'me', 'my', 'mine', 'we', 'us', 'our', 'you', 'your',
  'do', 'does', 'did', 'doing', 'has', 'have', 'had', 'will', 'would', 'should',
  'can', 'could', 'just', 'very', 'really', 'always', 'like', 'likes',
  'user', 'users', 'krisha',
]);

/** Fold common synonyms to a canonical token so paraphrases compare equal. */
const SYNONYMS: Record<string, string> = {
  prefer: 'prefer',
  prefers: 'prefer',
  preferred: 'prefer',
  preference: 'prefer',
  like: 'prefer',
  likes: 'prefer',
  love: 'prefer',
  loves: 'prefer',
  enjoy: 'prefer',
  enjoys: 'prefer',
  favorite: 'prefer',
  favourite: 'prefer',
  favorites: 'prefer',
  favourites: 'prefer',
  concise: 'short',
  brief: 'short',
  short: 'short',
  answers: 'answer',
  answer: 'answer',
  replies: 'answer',
  response: 'answer',
  responses: 'answer',
  direct: 'direct',
  straightforward: 'direct',
  editor: 'editor',
  ide: 'editor',
  hates: 'avoid',
  hate: 'avoid',
  dislikes: 'avoid',
  dislike: 'avoid',
  avoids: 'avoid',
  avoid: 'avoid',
  archive: 'organize',
  clean: 'organize',
  cleanup: 'organize',
  tidy: 'organize',
  organize: 'organize',
  sort: 'organize',
  folder: 'folder',
  directory: 'folder',
  dir: 'folder',
  open: 'open',
  launch: 'open',
  start: 'open',
  run: 'open',
  find: 'find',
  search: 'find',
  locate: 'find',
  lookup: 'find',
  check: 'verify',
  verify: 'verify',
  inspect: 'verify',
  delete: 'delete',
  remove: 'delete',
  erase: 'delete',
  move: 'move',
  relocate: 'move',
  transfer: 'move',
  installer: 'installer',
  installers: 'installer',
  setup: 'installer',
  exe: 'installer',
  msi: 'installer',
};

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(text: string): string[] {
  return normalizeText(text)
    .split(' ')
    .map((t) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t))
    .map((t) => SYNONYMS[t] ?? t)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}

/** Jaccard similarity between two token sets: |A∩B| / |A∪B|. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/** True when one normalized string is contained in the other and sizes are comparable. */
export function containment(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) {
    const shorter = Math.min(na.length, nb.length);
    const longer = Math.max(na.length, nb.length);
    return shorter / longer >= 0.55 ? shorter / longer : 0;
  }
  return 0;
}

/** Combined similarity score in [0,1]: max of Jaccard and containment. */
export function similarity(a: string, b: string): number {
  return Math.max(jaccard(tokenSet(a), tokenSet(b)), containment(a, b));
}

/** Character 3-gram Jaccard similarity on normalized text (catches typos/morphology). */
export function charTrigramSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const trigrams = (s: string): Set<string> => {
    const padded = ` ${s} `;
    const out = new Set<string>();
    for (let i = 0; i <= padded.length - 3; i++) {
      out.add(padded.slice(i, i + 3));
    }
    return out;
  };
  return jaccard(trigrams(na), trigrams(nb));
}

/**
 * Hybrid semantic + structural similarity in [0,1]:
 * combines synonym-folded token similarity, character trigram similarity,
 * and optional environment/domain tag overlap.
 */
export function hybridSimilarity(
  a: string,
  b: string,
  domainsA?: string[],
  domainsB?: string[]
): number {
  const lexical = similarity(a, b);
  const trigram = charTrigramSimilarity(a, b);
  const textScore = Math.max(lexical, 0.65 * lexical + 0.35 * trigram);
  if (!domainsA?.length || !domainsB?.length) return textScore;
  const domScore = jaccard(new Set(domainsA), new Set(domainsB));
  return Math.min(1, 0.85 * textScore + 0.15 * domScore);
}

import { getLiveNotesView } from "./live-notes";
import type { Product } from "./types";
import { isProductGender, type ProductGender } from "./product-gender";

// Pure, local and read-only. No inferred notes, external reference database,
// pricing/cost substitutions or inventory mutations belong in this module.
const normalize = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const words = (s: string) => new Set(normalize(s).split(" ").filter(Boolean));
const contains = (text: string, phrase: string) =>
  ` ${text} `.includes(` ${normalize(phrase)} `);
const concepts = {
  vanilla: ["vanilla"],
  oud: ["oud", "agarwood"],
  rose: ["rose", "rosy"],
  coffee: ["coffee", "espresso"],
  apple: ["apple"],
  citrus: [
    "citrus",
    "bergamot",
    "lemon",
    "lime",
    "grapefruit",
    "mandarin",
    "orange",
  ],
  amber: ["amber", "ambery"],
  coconut: ["coconut"],
  lavender: ["lavender"],
  musk: ["musk", "musky"],
  tobacco: ["tobacco"],
  leather: ["leather", "leathery", "suede"],
  tonka: ["tonka"],
  caramel: ["caramel"],
  fresh: ["fresh", "citrus", "aquatic", "aromatic", "clean"],
  sweet: [
    "sweet",
    "gourmand",
    "vanilla",
    "tonka",
    "caramel",
    "praline",
    "sugar",
    "marshmallow",
  ],
  woody: [
    "woody",
    "woods",
    "wood",
    "cedar",
    "cedarwood",
    "sandalwood",
    "vetiver",
  ],
  floral: [
    "floral",
    "flower",
    "flowers",
    "rose",
    "jasmine",
    "peony",
    "lily",
    "orchid",
  ],
  fruity: [
    "fruity",
    "fruit",
    "apple",
    "pear",
    "peach",
    "pineapple",
    "raspberry",
    "lychee",
  ],
  gourmand: [
    "gourmand",
    "caramel",
    "praline",
    "marshmallow",
    "chocolate",
    "cookie",
  ],
  aquatic: ["aquatic", "marine", "sea", "watery"],
  spicy: ["spicy", "spice", "pepper", "cinnamon", "cardamom"],
  powdery: ["powdery", "powder"],
  clean: ["clean", "soapy", "fresh laundry"],
} as const;
type Concept = keyof typeof concepts;
const profiles = new Set<Concept>([
  "fresh",
  "sweet",
  "woody",
  "floral",
  "fruity",
  "gourmand",
  "aquatic",
  "spicy",
  "powdery",
  "clean",
]);
const seasons = {
  summer: ["summer"],
  winter: ["winter"],
  spring: ["spring"],
  fall: ["fall", "autumn"],
};
const occasions = {
  "date night": ["date", "dates", "date night", "romantic", "evening"],
  office: ["office", "work", "office safe"],
  casual: ["casual", "daily", "everyday"],
  party: ["party", "club", "clubbing", "night out"],
  formal: ["formal", "dressy", "special occasions"],
};
export interface FinderIntent {
  notes: string[];
  profiles: Concept[];
  seasons: string[];
  occasions: string[];
  gender?: ProductGender;
  exclusions: Concept[];
  terms: string[];
  strong: boolean;
  priceCeiling?: number;
  reference?: string;
}
export interface FinderMatch {
  product: Product;
  score: number;
  reasons: string[];
  reviewNotes: boolean;
}
export interface FinderResponse {
  intent: FinderIntent;
  results: FinderMatch[];
  messages: string[];
  reference?: string;
  totalMatches: number;
  offset: number;
}
export function parseFinderIntent(query: string): FinderIntent {
  let text = normalize(query.slice(0, 300));
  const price = query.match(
    /\b(?:under|below|less than|up to)\s*\$?\s*(\d+(?:\.\d{1,2})?)\b/i,
  );
  if (price) text = text.replace(normalize(price[0]), " ");
  const excluded: Concept[] = [];
  for (const key of Object.keys(concepts) as Concept[]) {
    const re = new RegExp(`\\b(?:not(?: too)?|without|no) ${key}\\b`, "g");
    if (re.test(text)) {
      excluded.push(key);
      text = text.replace(re, " ");
    }
  }
  const comparison = text.match(
    /\b(?:something like|anything like|similar to|like)\s+(.+)/,
  );
  const reference = comparison?.[1].trim();
  if (comparison) text = text.slice(0, comparison.index);
  let gender: ProductGender | undefined;
  if (/\bunisex\b/.test(text)) gender = "unisex";
  else if (/\b(women|woman|womens|feminine|ladies|female)\b/.test(text))
    gender = "women";
  else if (/\b(men|man|mens|masculine|male)\b/.test(text)) gender = "men";
  const requested = Object.keys(concepts).filter((key) =>
    contains(text, key),
  ) as Concept[];
  // Synonyms in queries are mapped to a concept without attributing absent data.
  if (contains(text, "agarwood") && !requested.includes("oud"))
    requested.push("oud");
  const requestedSeasons = Object.entries(seasons)
    .filter(([, aliases]) => aliases.some((a) => contains(text, a)))
    .map(([k]) => k);
  const requestedOccasions = Object.keys(occasions).filter(
    (k) => contains(text, k) || (k === "date night" && contains(text, "date")),
  );
  const strong = /\b(strong projection|strong|beast mode)\b/.test(text);
  const stop = new Set([
    "do",
    "you",
    "have",
    "any",
    "anything",
    "something",
    "a",
    "an",
    "the",
    "for",
    "and",
    "with",
    "of",
    "scents",
    "scent",
    "fragrance",
    "fragrances",
    "perfume",
    "perfumes",
    "please",
    "me",
    "want",
    "i",
    "some",
    "too",
    "not",
    "without",
    "no",
    "under",
    "below",
    "up",
    "to",
    "office",
    "safe",
    "date",
    "night",
    "strong",
    "projection",
    "beast",
    "mode",
    "women",
    "woman",
    "womens",
    "feminine",
    "ladies",
    "female",
    "men",
    "man",
    "mens",
    "masculine",
    "male",
    "unisex",
    "autumn",
    "agarwood",
    ...Object.keys(concepts),
    ...Object.keys(seasons),
    ...Object.keys(occasions),
  ]);
  return {
    notes: requested.filter((k) => !profiles.has(k)),
    profiles: requested.filter((k) => profiles.has(k)),
    seasons: requestedSeasons,
    occasions: requestedOccasions,
    gender,
    exclusions: excluded,
    terms: [...words(text)].filter((t) => !stop.has(t)),
    strong,
    ...(price ? { priceCeiling: Number(price[1]) } : {}),
    ...(reference ? { reference } : {}),
  };
}
export function buildFinderText(p: Product) {
  const view = getLiveNotesView(p);
  const notes = [
    ...(view?.keyNotes ?? []),
    ...(p.liveNotes?.keyNotes ?? []),
    ...(p.sellingKeyNotes ?? []),
    ...(p.fragranceNotes ?? []),
    ...(p.topNotes ?? []),
    ...(p.middleNotes ?? []),
    ...(p.baseNotes ?? []),
  ].filter(Boolean);
  const profile = normalize(
    [view?.vibe, p.liveNotes?.vibe, ...(p.sellingScentProfile ?? [])]
      .filter(Boolean)
      .join(" "),
  );
  const occasion = normalize(
    [view?.bestFor, p.liveNotes?.bestFor].filter(Boolean).join(" "),
  );
  const live = normalize(
    [...(view?.keyNotes ?? []), view?.vibe, view?.bestFor]
      .filter(Boolean)
      .join(" "),
  );
  const identity = normalize(
    [
      p.brand,
      p.name,
      p.concentration,
      p.size,
      p.condition,
      p.sku,
      p.barcode,
      p.gender,
    ]
      .filter(Boolean)
      .join(" "),
  );
  return {
    live,
    full: normalize(
      [notes.join(" "), profile, occasion, identity, p.projection, p.longevity]
        .filter(Boolean)
        .join(" "),
    ),
    notes: normalize(notes.join(" ")),
    noteWords: new Set(notes.flatMap((n) => [...words(n)])),
    profile,
    occasion,
    identity,
  };
}
/** Use the exact currently displayed Go Live product/available count when its
 * session snapshot is newer than the shared catalog feed. Derived, never stored. */
export function withCurrentFinderProduct(
  products: readonly Product[],
  current: Product | null | undefined,
  available?: number,
): readonly Product[] {
  if (!current) return products;
  return products.map((p) =>
    p.id === current.id
      ? {
          ...current,
          status:
            p.status === "archived" || p.status === "draft"
              ? p.status
              : current.status,
          inventory: Number.isFinite(available) ? available! : p.inventory,
        }
      : p,
  );
}
const matchesConcept = (text: string, key: Concept) =>
  concepts[key].some((alias) => contains(text, alias));
function referenceProduct(
  products: readonly Product[],
  query: string,
): Product | undefined {
  const q = normalize(
    query === "br540" || query === "br 540" ? "baccarat rouge 540" : query,
  );
  const expanded = q
    .replace(/\bedp\b/g, "eau de parfum")
    .replace(/\bedt\b/g, "eau de toilette");
  const scored = products
    .map((p) => {
      const name = normalize(p.name),
        full = normalize(p.brand + " " + p.name);
      const referenceText = normalize(full + " " + p.concentration);
      const allReferenceWords = [...words(expanded)].every((w) =>
        contains(referenceText, w),
      );
      return {
        p,
        score:
          name === q || full === q
            ? 100
            : contains(name, q)
              ? 50
              : contains(full, q)
                ? 40
                : allReferenceWords
                  ? 20
                  : 0,
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.p.id.localeCompare(b.p.id));
  // Size/tester variants with identical scent text are safe reference equivalents.
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    const tied = scored.filter((x) => x.score === scored[0].score);
    const signatures = new Set(
      tied.map(({ p }) =>
        JSON.stringify([
          p.concentration,
          buildFinderText(p).notes,
          buildFinderText(p).profile,
        ]),
      ),
    );
    if (signatures.size > 1) return undefined;
  }
  return scored[0]?.p;
}
export function findFragrances(
  products: readonly Product[],
  query: string,
  options: {
    inStockOnly?: boolean;
    limit?: number;
    offset?: number;
    preferredProductId?: string;
  } = {},
): FinderResponse {
  const intent = parseFinderIntent(query),
    messages: string[] = [];
  if (intent.priceCeiling !== undefined)
    messages.push(
      "Budget filtering is unavailable: LIVE winning prices are not fixed. No price ceiling was applied; retail references and costs are not LIVE selling prices.",
    );
  if (intent.exclusions.length)
    messages.push(
      "Excluded catalog cues: " + intent.exclusions.join(", ") + ".",
    );
  const ref = intent.reference
    ? referenceProduct(products, intent.reference)
    : undefined;
  if (intent.reference && !ref)
    return {
      intent,
      results: [],
      totalMatches: 0,
      offset: 0,
      messages: [
        ...messages,
        "Reference fragrance not found unambiguously in AMORUH catalog. Use its exact name/concentration; no external notes were assumed.",
      ],
    };
  const reference = ref ? buildFinderText(ref) : undefined;
  const queryHasCriteria = !!(
    intent.notes.length +
      intent.profiles.length +
      intent.seasons.length +
      intent.occasions.length +
      intent.terms.length ||
    intent.gender ||
    intent.strong ||
    reference ||
    intent.exclusions.length
  );
  if (!queryHasCriteria)
    return {
      intent,
      results: [],
      totalMatches: 0,
      offset: 0,
      messages: messages.length
        ? messages
        : ["Enter a note, scent profile, occasion or product name."],
    };
  const results: FinderMatch[] = [];
  for (const product of products) {
    // Product.inventory is already available after provisional commitments.
    if (product.status === "archived" || product.status === "draft") continue;
    if (
      options.inStockOnly !== false &&
      (!Number.isFinite(product.inventory) || product.inventory <= 0)
    )
      continue;
    if (
      intent.gender &&
      (!isProductGender(product.gender) ||
        (product.gender !== intent.gender && product.gender !== "unisex"))
    )
      continue;
    const t = buildFinderText(product),
      all = t.full;
    if (intent.exclusions.some((k) => matchesConcept(all, k))) continue;
    if (intent.exclusions.length && !t.notes && !t.profile) continue;
    const reasons: string[] = [];
    let score = 0,
      hits = 0;
    const award = (value: number, reason: string) => {
      score += value;
      hits++;
      reasons.push(reason);
    };
    // Every term searches the same normalized catalog document. Literal
    // note/vibe evidence wins over generic synonyms (fresh > an aromatic alias).
    const matchTerm = (
      term: string,
      aliases: readonly string[] = [],
      allowPartial = true,
    ) => {
      if (contains(t.notes, term) || contains(t.profile, term))
        award(100, term);
      else if (contains(t.live, term)) award(80, term);
      else if (aliases.some((alias) => contains(t.notes, alias)))
        award(60, term);
      else if (contains(t.identity, term)) award(30, term + " (name/brand)");
      else if (contains(t.full, term)) award(25, term);
      else if (aliases.some((alias) => contains(t.full, alias)))
        award(35, term);
      else if (
        allowPartial &&
        term.length >= 3 &&
        t.full.includes(normalize(term))
      )
        award(8, term + " (partial text)");
    };
    for (const note of intent.notes)
      matchTerm(note, concepts[note as Concept], false);
    for (const key of intent.profiles) matchTerm(key, concepts[key]);
    for (const season of intent.seasons)
      matchTerm(season, seasons[season as keyof typeof seasons]);
    for (const occasion of intent.occasions)
      matchTerm(occasion, occasions[occasion as keyof typeof occasions]);
    if (intent.gender)
      award(
        20,
        product.gender === "unisex"
          ? "Unisex"
          : product.gender === "women"
            ? "Women"
            : "Men",
      );
    if (
      intent.strong &&
      /\b(strong|very strong|beast)\b/.test(normalize(product.projection ?? ""))
    )
      award(35, "Strong projection");
    for (const term of intent.terms) matchTerm(term);
    if (reference) {
      const shared = [...reference.noteWords].filter(
        (w) =>
          w.length > 2 &&
          !["notes", "accord", "wood", "white", "leaf", "oil"].includes(w) &&
          t.noteWords.has(w),
      );
      const sharedProfiles = [...words(reference.profile)].filter(
        (w) => w.length > 3 && words(t.profile).has(w),
      );
      if (!shared.length && !sharedProfiles.length) continue;
      score += 100 * shared.length + 25 * sharedProfiles.length;
      hits += shared.length + sharedProfiles.length;
      reasons.unshift(
        ...shared.slice(0, 4).map((w) => "Shared " + w),
        ...sharedProfiles.slice(0, 2).map((w) => "Shared " + w + " profile"),
      );
      if (product.id === ref!.id) reasons.unshift("Catalog reference");
    }
    // A gender hit alone cannot satisfy a fragrance/occasion/projection request.
    const requiredHits =
      intent.notes.length +
      intent.profiles.length +
      intent.seasons.length +
      intent.occasions.length +
      intent.terms.length +
      (intent.strong ? 1 : 0);
    if (requiredHits && hits <= (intent.gender ? 1 : 0)) continue;
    if (!hits && !intent.exclusions.length) continue;
    score += Math.max(0, hits - 1) * 20;
    if (!reasons.length) reasons.push("No excluded scent cues in catalog");
    results.push({
      product,
      score,
      reasons: [...new Set(reasons)].slice(0, 6),
      reviewNotes:
        product.liveNotes?.source === "ai_draft" || !!product.liveNotes?.check,
    });
  }
  results.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.product.id === options.preferredProductId) -
        Number(a.product.id === options.preferredProductId) ||
      a.product.brand.localeCompare(b.product.brand) ||
      a.product.name.localeCompare(b.product.name) ||
      a.product.id.localeCompare(b.product.id),
  );
  const limit = Number.isSafeInteger(options.limit)
    ? Math.max(1, Math.min(12, options.limit!))
    : 10;
  const requestedOffset = Number.isSafeInteger(options.offset)
    ? Math.max(0, options.offset!)
    : 0;
  const offset = results.length
    ? Math.min(
        requestedOffset,
        Math.floor((results.length - 1) / limit) * limit,
      )
    : 0;
  return {
    intent,
    results: results.slice(offset, offset + limit),
    totalMatches: results.length,
    offset,
    messages,
    ...(ref
      ? { reference: ref.brand + " " + ref.name + " · " + ref.concentration }
      : {}),
  };
}

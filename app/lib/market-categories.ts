/** Market categories for browsing. Markets store no category on-chain, so
 * this reads the market's name; anything unrecognised is "other". Earlier
 * rules win, so "Arsenal to beat Spurs" is football while a bare "Spurs"
 * (the San Antonio NBA team) is other sports. */
export const CATEGORIES = [
  "football",
  "crypto",
  "economy",
  "sports",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

const RULES: [Category, RegExp][] = [
  [
    "football",
    /\b(premier league|champions league|la liga|serie a|bundesliga|arsenal|chelsea|liverpool|tottenham|man(chester)? (city|united|utd)|newcastle|aston villa|brighton|everton|real madrid|barcelona|goals?)\b/i,
  ],
  [
    "crypto",
    /\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|coingecko|usdc|token)\b/i,
  ],
  [
    "economy",
    /\b(fed|fomc|federal reserve|interest rates?|payrolls|unemployment|inflation|cpi|gdp|jobs report|recession)\b/i,
  ],
  [
    "sports",
    /\b(nba|nfl|mlb|nhl|grand prix|formula 1|f1|tennis|cricket|golf|ufc|boxing|the west|bills|lakers|76ers|celtics|spurs|verstappen|antonelli)\b/i,
  ],
];

export function categoryOf(name: string): Category {
  for (const [category, pattern] of RULES)
    if (pattern.test(name)) return category;
  return "other";
}

export const CATEGORY_LABELS: Record<Category, string> = {
  football: "Football",
  crypto: "Crypto",
  economy: "Economy",
  sports: "Other sports",
  other: "Other",
};

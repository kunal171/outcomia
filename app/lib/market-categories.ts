/** Market categories for browsing. Markets store no category on-chain, so
 * this reads the market's name; anything unrecognised is "other". Earlier
 * rules win, so "Arsenal to beat Spurs" is football while a bare "Spurs"
 * (the San Antonio NBA team) is other sports. */
export const CATEGORIES = [
  "football",
  "crypto",
  "finance",
  "sports",
  "politics",
  "science",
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
    /\b(bitcoin|btc|ethereum|eth|solana|sol|jup|jupiter|bonk|wif|jto|pyth|xrp|doge|dogecoin|memecoins?|crypto|coingecko|usdc|token)\b/i,
  ],
  [
    "finance",
    /\b(fed|fomc|federal reserve|interest rates?|payrolls|unemployment|inflation|cpi|gdp|jobs report|recession|s&p|nasdaq|dow jones|stocks?|shares|earnings|ipo|gold|oil|treasury|bond yields?)\b/i,
  ],
  [
    "sports",
    /\b(nba|nfl|mlb|nhl|grand prix|gp|formula 1|f1|tennis|cricket|golf|ufc|boxing|the west|bills|lakers|76ers|celtics|spurs|verstappen|antonelli|norris|piastri|leclerc|hamilton)\b/i,
  ],
  [
    "politics",
    /\b(elections?|electoral|president(ial)?|prime minister|senate|congress|parliament|governor|mayor|referendum|impeach(ment)?|white house|downing street|democrats?|republicans?|labour party|conservatives?)\b/i,
  ],
  [
    "science",
    /\b(spacex|nasa|starship|rockets?|satellites?|moon|mars|asteroid|nobel|ai|openai|chatgpt|gpt|agi|quantum|climate|hurricanes?|earthquakes?)\b/i,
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
  finance: "Finance",
  sports: "Other sports",
  politics: "Politics",
  science: "Science & tech",
  other: "Other",
};

/** Broader topics for the market list filter, where every sport is "sports". */
export const TOPICS = [
  "sports",
  "crypto",
  "finance",
  "politics",
  "science",
  "other",
] as const;
export type Topic = (typeof TOPICS)[number];

export function topicOf(name: string): Topic {
  const category = categoryOf(name);
  return category === "football" ? "sports" : category;
}

export const TOPIC_LABELS: Record<Topic, string> = {
  sports: "Sports",
  crypto: "Crypto",
  finance: "Finance",
  politics: "Politics",
  science: "Science & tech",
  other: "Other",
};

/** "How to use Outcomia": the guide's pages, in reading order. Content is
 * English; the page chrome around it is translated. Screenshots live in
 * public/guide and are taken from the devnet app. */

export type GuideBlock =
  | { kind: "p"; text: string }
  | { kind: "steps"; items: string[] }
  | { kind: "list"; items: string[] }
  | { kind: "image"; src: string; alt: string; caption?: string }
  | { kind: "tip" | "note" | "warning"; text: string }
  | { kind: "terms"; items: [string, string][] }
  | { kind: "link"; href: string; label: string };

export type GuideSection = { id: string; title: string; blocks: GuideBlock[] };

export type GuidePage = {
  slug: string;
  group: string;
  title: string;
  summary: string;
  sections: GuideSection[];
};

const img = (name: string, alt: string, caption?: string): GuideBlock => ({
  kind: "image",
  src: `/guide/${name}.webp`,
  alt,
  caption,
});

export const GUIDE: GuidePage[] = [
  {
    slug: "welcome",
    group: "Start here",
    title: "Welcome to Outcomia",
    summary:
      "What Outcomia is, what you can do with it, and how this guide is laid out.",
    sections: [
      {
        id: "what-it-is",
        title: "What Outcomia is",
        blocks: [
          {
            kind: "p",
            text: "Outcomia is a prediction market exchange on Solana. Every question, such as a match result, a price on a date or an economic number, has a market where you buy **YES** or **NO**.",
          },
          {
            kind: "p",
            text: "A price is the crowd's estimate of the chance. YES at 59¢ means traders put it at about 59%. When the question is settled, every winning contract pays **1 token** and every losing contract pays nothing.",
          },
          {
            kind: "p",
            text: "Prices are set by traders on an order book, not by a house. You trade against other people, and every trade settles on-chain.",
          },
          img(
            "markets",
            "The Predictions page listing open markets with their YES prices",
            "The Predictions page: every card is a live order book.",
          ),
        ],
      },
      {
        id: "devnet",
        title: "Test tokens only",
        blocks: [
          {
            kind: "note",
            text: "Outcomia runs on Solana **devnet**. Every token here is a test token with no value, so you can try everything without risk. Get them free from the Faucet.",
          },
        ],
      },
      {
        id: "what-you-can-do",
        title: "What you can do",
        blocks: [
          {
            kind: "list",
            items: [
              "**Trade** binary (YES/NO) and multi-outcome markets, with limit orders on a public order book.",
              "**Call out a friend**: turn any market into a head-to-head bet with a private link, one wallet, or a public order.",
              "**Run a club**: a community with its own members-only or public markets.",
              "**Follow the action** on Trending, the Leaderboard and Platform stats.",
              "**Check every result**: rules are published before trading, evidence is recorded, and there is a review window with disputes before any payout.",
            ],
          },
        ],
      },
      {
        id: "how-to-read",
        title: "How to use this guide",
        blocks: [
          {
            kind: "p",
            text: "The pages follow the order most people take: connect, get test funds, find a market, trade, then the social features and how markets end. Use the menu on the left, the list on the right to jump within a page, or **Next** at the bottom.",
          },
          {
            kind: "link",
            href: "/guide/get-started",
            label: "Start: connect your wallet",
          },
        ],
      },
    ],
  },
  {
    slug: "get-started",
    group: "Start here",
    title: "Connect and create your profile",
    summary:
      "Connect a Solana wallet, sign in, and claim a username with a public profile page.",
    sections: [
      {
        id: "connect",
        title: "Connect a wallet",
        blocks: [
          {
            kind: "steps",
            items: [
              "On the home page, choose **Launch app**, then **Connect wallet**.",
              "Choose **Solana**, then pick your wallet: Phantom, Solflare, Backpack or any wallet that supports the Solana wallet standard.",
              "Approve the connection in your wallet. The header now shows **Wallet connected**.",
            ],
          },
          img(
            "connect",
            "The wallet chooser with Solana wallets listed",
            "The wallet chooser. With no wallet installed, it asks you to install one first. Outcomia never sees your keys.",
          ),
          {
            kind: "tip",
            text: "Outcomia sends its transactions to devnet. Some wallets only show devnet balances after you switch on their testnet or developer mode.",
          },
        ],
      },
      {
        id: "sign-in",
        title: "Sign in",
        blocks: [
          {
            kind: "p",
            text: "Some features need proof that you own the wallet, for example editing your profile. **Sign in** asks your wallet to sign a short message. It costs nothing and sends no transaction.",
          },
        ],
      },
      {
        id: "profile",
        title: "Create your profile",
        blocks: [
          {
            kind: "steps",
            items: [
              "Open **My profile** in the sidebar and choose **Create your profile**.",
              "Pick a username: 3–20 characters, letters, numbers and _. Your public page lives at /u/username.",
              "Add a display name, then **Save**.",
              "Choose **View public profile** to see what others see: your trades, open positions valued live, and your results.",
            ],
          },
          img(
            "profile",
            "The profile form with username and display name filled in",
          ),
          {
            kind: "tip",
            text: "Friends can find you by username when they send you a callout. You can hide your wallet from public rankings in your profile settings.",
          },
        ],
      },
    ],
  },
  {
    slug: "test-funds",
    group: "Start here",
    title: "Get test funds and deposit",
    summary:
      "Devnet SOL for fees, test tokens from the Faucet, and your shared trading balance.",
    sections: [
      {
        id: "sol",
        title: "Devnet SOL for network fees",
        blocks: [
          {
            kind: "p",
            text: "Every Solana transaction pays a small network fee in SOL, and creating accounts costs a little SOL rent. Get free devnet SOL from faucet.solana.com; the Faucet page links to it.",
          },
        ],
      },
      {
        id: "claim",
        title: "Claim test tokens",
        blocks: [
          {
            kind: "steps",
            items: [
              "Open **Faucet** in the sidebar.",
              "Choose **Claim**. The test tokens land in your wallet.",
              "You can claim again after a short wait; the page tells you when.",
            ],
          },
          img("faucet", "The Faucet page with the claim button"),
        ],
      },
      {
        id: "deposit",
        title: "Deposit into your shared balance",
        blocks: [
          {
            kind: "p",
            text: "Trading uses one balance per token inside Outcomia, shared by every market. **Deposit once, and trade any market with it.**",
          },
          {
            kind: "steps",
            items: [
              "Open **Wallet**. The first time, set up your trading account: one transaction creates the accounts your balances live in.",
              "Choose the token and the amount, then **Deposit** and approve in your wallet.",
              "The amount shows as free balance, ready to trade.",
            ],
          },
          img(
            "wallet",
            "The Wallet page with the deposit form and balances",
            "Free, locked and in-position amounts, per token.",
          ),
        ],
      },
      {
        id: "balances",
        title: "Free, locked and withdrawn",
        blocks: [
          {
            kind: "terms",
            items: [
              ["Free", "Available to trade or withdraw."],
              [
                "Locked",
                "Held by your open orders. Cancel an order to free it again.",
              ],
              [
                "In positions",
                "Backing the contracts you hold. It comes back when you sell, merge or redeem.",
              ],
            ],
          },
          {
            kind: "p",
            text: "Only a withdrawal moves tokens back to your wallet. You can withdraw free balance at any time, even after trading has closed.",
          },
        ],
      },
    ],
  },
  {
    slug: "find-markets",
    group: "Trading",
    title: "Find a market",
    summary:
      "Browse, filter and search markets, see what is trending, and read a market card.",
    sections: [
      {
        id: "browse",
        title: "Browse and filter",
        blocks: [
          {
            kind: "p",
            text: "**Predictions** lists every market. Filter by type (binary or multi-outcome), by the token it pays in, or by closing date. Search finds a question, a keyword, or a market address.",
          },
          {
            kind: "p",
            text: "Markets do not vanish when they end. Resolved markets keep their result and the evidence behind it, so you can always check how one settled.",
          },
        ],
      },
      {
        id: "card",
        title: "Read a market card",
        blocks: [
          {
            kind: "terms",
            items: [
              [
                "YES price",
                "The latest price of YES, which reads as the chance.",
              ],
              [
                "Closes",
                "When trading stops. After that the market waits for its result.",
              ],
              [
                "Kind",
                "Binary markets answer YES or NO; multi-outcome markets have several answers.",
              ],
            ],
          },
        ],
      },
      {
        id: "trending",
        title: "Trending",
        blocks: [
          {
            kind: "p",
            text: "**Trending**, at the top of the sidebar, ranks the markets people are trading and watching right now. It weighs volume, the number of different traders, the number of trades and page views over the last 24 hours or 7 days, so a market many people trade beats one whale moving size alone.",
          },
          img(
            "trending",
            "The Trending page with the top three markets as cards and a ranked list below",
            "Heat shows how hot a market is next to the hottest one. Tags call out a big price move or the most traders.",
          ),
        ],
      },
      {
        id: "spot",
        title: "Spot markets",
        blocks: [
          {
            kind: "p",
            text: "**Spot markets** are plain token-for-token order books, such as SOL against USDC. They use the same shared balance and the same order types.",
          },
        ],
      },
    ],
  },
  {
    slug: "trade",
    group: "Trading",
    title: "Trade YES and NO",
    summary:
      "Read the market page, check the rules, place an order, and manage your position.",
    sections: [
      {
        id: "market-page",
        title: "The market page",
        blocks: [
          img(
            "market",
            "A binary market page with the price chart, order book and order panel",
            "Chart, rules, order book and your position, all on one page.",
          ),
          {
            kind: "terms",
            items: [
              ["Chart", "The YES chance over time, from every trade."],
              [
                "Order book",
                "Bids and asks waiting to trade, best prices first.",
              ],
              [
                "Rules & outcome",
                "The published question, cutoff, evidence and resolver.",
              ],
              [
                "Your position",
                "What you hold, what it is worth now, and your open orders.",
              ],
            ],
          },
        ],
      },
      {
        id: "rules",
        title: "Read the rules first",
        blocks: [
          {
            kind: "p",
            text: "Every question has a trading cutoff, evidence requirements and a designated resolver. The rules are published on Arweave before trading, and their fingerprint is locked on-chain.",
          },
          {
            kind: "p",
            text: "The app downloads the rules and checks that fingerprint in your browser. When it shows **Verified**, what you read is exactly what the market settles on.",
          },
        ],
      },
      {
        id: "buy",
        title: "Place an order",
        blocks: [
          {
            kind: "steps",
            items: [
              "Choose **YES** or **NO**.",
              "Set your price in cents and how many contracts you want. The panel shows the cost and what you get if you are right.",
              "Choose **Buy** and approve in your wallet. The status panel walks through each step: checks, wallet approval and confirmation.",
            ],
          },
          img(
            "ticket",
            "The order panel with YES selected, a price and a quantity",
          ),
          {
            kind: "p",
            text: "Your order first matches resting orders at their prices. Anything left rests on the book at your price until someone takes it or you cancel it.",
          },
        ],
      },
      {
        id: "price-math",
        title: "What a price means",
        blocks: [
          {
            kind: "p",
            text: "Twenty YES contracts at 59¢ cost 11.80 tokens, before any fee. If YES wins, each pays 1 token: 20 tokens back, a profit of 8.20. If NO wins, they pay nothing. Buying NO at 41¢ is the other side of the same question.",
          },
          {
            kind: "tip",
            text: "YES and NO prices on the same market add up to about 1 token: one of them always pays.",
          },
        ],
      },
      {
        id: "position",
        title: "Your position and orders",
        blocks: [
          {
            kind: "p",
            text: "After a fill, your contracts show under your position, valued at the current price. Open orders are listed with a **Cancel** button; cancelling returns their locked balance to free. Every fill is in Trade history.",
          },
          img(
            "position",
            "The position panel showing YES contracts and their value",
          ),
          {
            kind: "p",
            text: "You can sell any time before trading closes, or hold and redeem after the market resolves.",
          },
        ],
      },
      {
        id: "split-merge",
        title: "Split and merge",
        blocks: [
          {
            kind: "p",
            text: "One token always backs one YES plus one NO. **Splitting** turns a token into that pair, which lets you sell one side. **Merging** a pair you hold returns the token to your free balance. Market makers use this to quote both sides.",
          },
        ],
      },
    ],
  },
  {
    slug: "multi-outcome",
    group: "Trading",
    title: "Multi-outcome markets",
    summary: "Questions with more than two answers, each with its own price.",
    sections: [
      {
        id: "what",
        title: "Several answers, one market",
        blocks: [
          {
            kind: "p",
            text: "Some questions have more than two answers, like a central bank decision or a league leader at Christmas. Each outcome has its own order book and price, and you buy or sell any outcome just like YES on a binary market.",
          },
          img(
            "multi",
            "A multi-outcome market with each outcome's price listed",
          ),
        ],
      },
      {
        id: "sets",
        title: "Complete sets",
        blocks: [
          {
            kind: "p",
            text: "One **complete set** costs 1 token and holds one contract of every outcome. The winning contract pays 1. If the market is ruled invalid, every contract pays an equal share, so a set is always worth 1 token in the end.",
          },
          {
            kind: "tip",
            text: "Outcome prices add up to about 1 token. When they add up to much more or less, there is room for a trader to make the book tighter.",
          },
        ],
      },
    ],
  },
  {
    slug: "callouts",
    group: "Social",
    title: "Call out a friend",
    summary:
      "Turn any market into a head-to-head bet: a private link, one wallet, or a public order.",
    sections: [
      {
        id: "what",
        title: "What a callout is",
        blocks: [
          {
            kind: "p",
            text: "A callout is a bet on a public market against someone else. You pick a side and a price; whoever accepts takes the other side. Your stake is locked on-chain when you send it, both stakes lock together when it is accepted, and every callout settles with the market.",
          },
          {
            kind: "p",
            text: "On an open market, choose **Call a friend on this market**, or pick a market from the Callouts page. Choose **I say YES** or **I say NO**, then one of three ways to send it.",
          },
          img(
            "callout",
            "The callout panel with the three ways to send: link, one wallet, anyone",
          ),
        ],
      },
      {
        id: "link",
        title: "1. A private link",
        blocks: [
          {
            kind: "p",
            text: "Choose **Only someone with the link**. Choose **Create challenge**, then copy the link and share it anywhere: a chat, a DM, a group. Whoever opens it can accept. Nothing touches the public order book.",
          },
        ],
      },
      {
        id: "wallet",
        title: "2. One friend's wallet",
        blocks: [
          {
            kind: "p",
            text: "Choose **One friend's wallet**, then type a username or paste a Solana address. Only that wallet can accept; the callout waits in their challenges, and **Callouts** in their sidebar shows a count.",
          },
        ],
      },
      {
        id: "anyone",
        title: "3. Anyone",
        blocks: [
          {
            kind: "p",
            text: "Choose **Anyone**, set your price, and choose **Post callout**. It goes on the book as an order. It is first come, first served: whoever takes it becomes your opponent, and until then you can take it back.",
          },
          {
            kind: "warning",
            text: "A public callout cannot cross the book. If someone already sells your side at your price or better, the app tells you, because your callout would trade with them at once instead of waiting for your friend.",
          },
        ],
      },
      {
        id: "hub",
        title: "Track your callouts",
        blocks: [
          {
            kind: "p",
            text: "**Callouts** in the sidebar lists the callouts you sent and the ones sent to your wallet, with what happened to each: waiting, accepted, taken back or settled.",
          },
          img(
            "callouts",
            "The Callouts page with sent and received challenges",
          ),
          {
            kind: "note",
            text: "Once trading closes, an open callout can no longer be accepted.",
          },
        ],
      },
    ],
  },
  {
    slug: "clubs",
    group: "Social",
    title: "Clubs",
    summary:
      "Communities that run their own markets: members, invites, rules and resolution.",
    sections: [
      {
        id: "what",
        title: "What a club is",
        blocks: [
          {
            kind: "p",
            text: "A club is a community with its own markets. Club markets use the same order books, rules and resolution as public ones. A market can be members-only, or public so anyone can trade it. Anyone can always exit a position.",
          },
          img("clubs", "A club page with its members and markets"),
        ],
      },
      {
        id: "create",
        title: "Create a club",
        blocks: [
          {
            kind: "steps",
            items: [
              "Club creators are approved by admins. Apply from **Clubs**; traders who rank on the leaderboard can qualify too.",
              "Once approved, choose a name and a type: private (by invitation) or open.",
              "Post the security deposit, in USDC or SOL. It comes back when the club closes.",
              "Approve the transaction. The club is live on-chain, with your wallet as its owner.",
            ],
          },
        ],
      },
      {
        id: "members",
        title: "Members and invites",
        blocks: [
          {
            kind: "p",
            text: "Invite a friend by wallet address; they have seven days to accept. People can also ask to join, and an admin approves the request.",
          },
        ],
      },
      {
        id: "resolve",
        title: "How club markets end",
        blocks: [
          {
            kind: "p",
            text: "Club markets have no outside resolver: any current club admin proposes or corrects the outcome after trading closes, and anyone can finalize once the review delay ends. A club also earns a share of the taker fees in its markets, which its owner can withdraw.",
          },
        ],
      },
    ],
  },
  {
    slug: "resolution",
    group: "Rules & payouts",
    title: "How markets end and pay out",
    summary:
      "Proposals with evidence, the review window, disputes, invalid markets and redeeming.",
    sections: [
      {
        id: "timeline",
        title: "From close to payout",
        blocks: [
          {
            kind: "steps",
            items: [
              "**Trading closes** at the cutoff in the rules. Open orders can still be cancelled.",
              "**The resolver proposes** an outcome with evidence. Evidence is stored on Arweave and its hash is recorded on-chain; the app checks the file against it.",
              "**Review window.** Holders can dispute the proposal until the window ends. Each correction restarts the full review delay.",
              "**Final.** Anyone can finalize once the window ends without a dispute, and payouts open.",
            ],
          },
          img(
            "resolution",
            "A resolved market showing the outcome, evidence and settlement price",
            "A price market: the settlement price against the strike, with its source.",
          ),
        ],
      },
      {
        id: "disputes",
        title: "Disputes",
        blocks: [
          {
            kind: "p",
            text: "Think a proposal is wrong? During the review window, a holder can dispute it by posting a bond. An admin with no role or position in the market rules on it.",
          },
          {
            kind: "terms",
            items: [
              ["Overturned or ruled invalid", "The bond is refunded."],
              ["Upheld, or nobody rules", "The bond goes to the treasury."],
            ],
          },
          { kind: "note", text: "A market can be disputed once." },
        ],
      },
      {
        id: "invalid",
        title: "Invalid markets",
        blocks: [
          {
            kind: "p",
            text: "If nobody proposes an outcome by the deadline in the rules, or an admin rules the question cannot be settled, the market is **invalid**. Then every contract pays an equal share: half a token each for YES and NO.",
          },
        ],
      },
      {
        id: "redeem",
        title: "Redeem your winnings",
        blocks: [
          {
            kind: "p",
            text: "When the outcome is final, open the market and redeem. Winning contracts are credited to your shared balance, from where you can trade again or withdraw. Cancel any sell orders first, because contracts locked in orders cannot be redeemed.",
          },
        ],
      },
    ],
  },
  {
    slug: "track-record",
    group: "Social",
    title: "Profiles, leaderboards and stats",
    summary:
      "Your public record, the rankings, and the numbers for the whole platform.",
    sections: [
      {
        id: "profile",
        title: "Your profile",
        blocks: [
          {
            kind: "p",
            text: "Your public page at /u/username shows every trade, every open position valued live, and your results on settled markets.",
          },
        ],
      },
      {
        id: "leaderboard",
        title: "Leaderboard",
        blocks: [
          {
            kind: "p",
            text: "Rankings come from every indexed trade, per token, never added across tokens. Boards include top traders by volume, profit on settled markets, forecasters, best calls, markets, clubs and creators, over 24 hours, 7 days, 30 days or all time.",
          },
          img("leaderboard", "The leaderboard with the profit board selected"),
        ],
      },
      {
        id: "stats",
        title: "Platform stats",
        blocks: [
          {
            kind: "p",
            text: "**Stats** shows the whole platform: users, traders, trades and volume with their 24 hour change, a 30 day chart of daily activity, and totals for markets, callouts, clubs and profiles.",
          },
          img(
            "stats",
            "The platform stats page with headline numbers and a daily chart",
          ),
        ],
      },
    ],
  },
  {
    slug: "coming-soon",
    group: "More",
    title: "GameDay and esports",
    summary:
      "Match-day markets, team picks and esports: what is live as a preview and what is next.",
    sections: [
      {
        id: "gameday",
        title: "GameDay",
        blocks: [
          {
            kind: "p",
            text: "GameDay puts match day on the order book: home, draw and away in one book, with markets that lock before the action. Match pages, club GameDay markets for members, and results with published rules and disputes are on the way.",
          },
          img("gameday", "The GameDay page with a live match"),
        ],
      },
      {
        id: "team-picks",
        title: "Team picks",
        blocks: [
          {
            kind: "p",
            text: "About an hour before kickoff, both clubs confirm their starting eleven and team picks open. Pick eleven of the twenty-two starters, or let **Auto-pick** fill a legal formation. Tap a player to make them captain: they score double. Post your team for anyone to answer, or challenge a friend directly. Goals, assists, saves and clean sheets score points live.",
          },
        ],
      },
      {
        id: "esports",
        title: "Esports",
        blocks: [
          {
            kind: "p",
            text: "Esports markets come after GameDay: a market for the series winner and one for every map, each locking when its map starts. Shooters, MOBAs, battle royales and fighting games each get markets that fit how they are played. The Esports page has mini games to play while you wait, no wallet needed.",
          },
        ],
      },
    ],
  },
  {
    slug: "faq",
    group: "More",
    title: "FAQ and glossary",
    summary:
      "Short answers to common questions, and the words used across the app.",
    sections: [
      {
        id: "faq",
        title: "Questions",
        blocks: [
          {
            kind: "terms",
            items: [
              [
                "Do the tokens have value?",
                "No. Outcomia runs on Solana devnet and every token is a test token.",
              ],
              [
                "Why did my order not fill?",
                "Nobody was selling at your price yet. It rests on the book until someone takes it, or until you cancel it.",
              ],
              [
                "Why can't I withdraw everything?",
                "Only free balance can be withdrawn. Cancel open orders to free their locked balance; contracts come back as balance when you sell, merge or redeem.",
              ],
              [
                "Who decides the outcome?",
                "The resolver named in the market's rules proposes it with evidence. Holders can dispute it during the review window before anything pays out.",
              ],
              [
                "A transaction failed. Did I lose funds?",
                "No. Trades, fees and payouts settle together or not at all, and the status panel shows what happened.",
              ],
            ],
          },
        ],
      },
      {
        id: "glossary",
        title: "Glossary",
        blocks: [
          {
            kind: "terms",
            items: [
              [
                "Contract",
                "One share of an outcome. A winning contract pays 1 token.",
              ],
              [
                "Bid / ask",
                "The best price someone will buy at, and the best price someone will sell at.",
              ],
              ["Resting order", "An order waiting on the book at its price."],
              [
                "Taker / maker",
                "The taker trades against an order already on the book; the maker placed that order.",
              ],
              [
                "Shared balance",
                "Your in-app balance per token, used by every market.",
              ],
              [
                "Complete set",
                "One contract of every outcome, worth 1 token in the end.",
              ],
              [
                "Review window",
                "The time after a proposal when holders can dispute it.",
              ],
              [
                "Invalid",
                "A market that cannot be settled; every contract pays an equal share.",
              ],
            ],
          },
        ],
      },
    ],
  },
];

export const GUIDE_SLUGS = GUIDE.map((p) => p.slug);

export function guidePage(slug: string): GuidePage | undefined {
  return GUIDE.find((p) => p.slug === slug);
}

/** The page before and after, in reading order. */
export function guideNeighbours(slug: string): {
  previous: GuidePage | null;
  next: GuidePage | null;
} {
  const i = GUIDE.findIndex((p) => p.slug === slug);
  return {
    previous: i > 0 ? GUIDE[i - 1] : null,
    next: i >= 0 && i < GUIDE.length - 1 ? GUIDE[i + 1] : null,
  };
}

/** Text with **bold** runs, split into plain and bold parts. */
export function inline(text: string): { text: string; bold: boolean }[] {
  return text
    .split(/(\*\*[^*]+\*\*)/)
    .filter(Boolean)
    .map((part) =>
      part.startsWith("**") && part.endsWith("**")
        ? { text: part.slice(2, -2), bold: true }
        : { text: part, bold: false },
    );
}

/** Pages whose title, summary or text mention every word of the query. */
export function searchGuide(query: string): GuidePage[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return GUIDE;
  return GUIDE.filter((page) => {
    const text = [
      page.title,
      page.summary,
      ...page.sections.flatMap((s) => [
        s.title,
        ...s.blocks.flatMap((b) =>
          "text" in b
            ? [b.text]
            : "items" in b
              ? b.items.flat()
              : "alt" in b
                ? [b.alt, b.caption ?? ""]
                : [b.label],
        ),
      ]),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

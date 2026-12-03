import { PredictionMarkets } from "../../components/prediction-markets";
import { loadMarketSnapshot } from "../../lib/market-snapshot-server";

/** Markets are read on the server (cached for 10s) so the list arrives with
 * the page. If that read fails or is slow, the browser reads them as before. */
export default async function PredictionMarketsPage() {
  const initialSnapshot = await loadMarketSnapshot();
  return <PredictionMarkets initialSnapshot={initialSnapshot} />;
}

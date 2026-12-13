import { createWalletFromEnv, loadEnv, waitForTx } from "../node.js";
import { MinswapV2Client } from "./client.js";
import { MINSWAP_V2_PREPROD, PREPROD_MIN } from "./config.js";

// Minswap V2 spike commands, run against preprod with the wallet in MNEMONIC (off-chain/.env.local).
//
//   npx tsx src/minswap/cli.ts wallet
//   npx tsx src/minswap/cli.ts quote <ada> [slippageBps]
//   npx tsx src/minswap/cli.ts swap <ada> [slippageBps]
//   npx tsx src/minswap/cli.ts status <orderTxHash>
//   npx tsx src/minswap/cli.ts cancel <orderTxHash>
//
// The swap is ADA -> MIN on the preprod ADA/MIN pool, with the wallet as canceller and receiver.

/** Spike safety cap: never place an order above this many ADA. */
const MAX_SWAP_ADA = 50;
const DEFAULT_SLIPPAGE_BPS = 100;

function parseAda(text: string | undefined): bigint {
  if (text === undefined || !/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new Error("Give the amount in ADA, e.g. 10 or 2.5 (at most 6 decimals)");
  }
  const [whole = "0", fraction = ""] = text.split(".");
  const lovelace = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (lovelace <= 0n) throw new Error("The amount must be positive");
  if (lovelace > BigInt(MAX_SWAP_ADA) * 1_000_000n) {
    throw new Error(`The spike caps a swap at ${MAX_SWAP_ADA} ADA`);
  }
  return lovelace;
}

function parseBps(text: string | undefined): number {
  if (text === undefined) return DEFAULT_SLIPPAGE_BPS;
  const bps = Number(text);
  if (!Number.isInteger(bps) || bps < 0 || bps > 1_000) {
    throw new Error("Slippage is whole basis points between 0 and 1000");
  }
  return bps;
}

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

async function connect() {
  const loaded = loadEnv();
  if (!loaded.ok) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
  const { env } = loaded;
  if (env.network !== "preprod") throw new Error("The Minswap spike runs on preprod only");
  const { wallet, provider } = await createWalletFromEnv(env);
  const owner = await wallet.getChangeAddress();
  const client = new MinswapV2Client(MINSWAP_V2_PREPROD, provider, env.network, env.networkId);
  return { wallet, provider, owner, client };
}

async function showWallet(): Promise<void> {
  const { owner, provider } = await connect();
  const utxos = await provider.fetchAddressUTxOs(owner);
  const lovelace = utxos.reduce((sum, u) => sum + MinswapV2Client.lovelaceOf(u), 0n);
  const min = utxos.reduce(
    (sum, u) =>
      sum +
      BigInt(
        u.output.amount.find((a) => a.unit === PREPROD_MIN.policyId + PREPROD_MIN.assetName)
          ?.quantity ?? "0",
      ),
    0n,
  );
  console.log(`address: ${owner}`);
  console.log(`balance: ${ada(lovelace)} in ${utxos.length} UTxO(s), ${min} MIN (base units)`);
}

async function quote(args: string[]): Promise<void> {
  const { client } = await connect();
  const pool = await client.findAdaPool(PREPROD_MIN);
  const q = client.quoteAdaIn(pool, parseAda(args[0]), parseBps(args[1]));
  console.log(`pool: ${pool.utxo.input.txHash}#${pool.utxo.input.outputIndex}`);
  console.log(`reserves: ${ada(pool.state.reserveA)} / ${pool.state.reserveB} MIN`);
  console.log(`fee: ${Number(q.feeNumerator) / 100}%`);
  console.log(`in: ${ada(q.amountIn)}  expected out: ${q.expectedOut} MIN`);
  console.log(`minimum receive: ${q.minimumReceive} MIN`);
}

async function swap(args: string[]): Promise<void> {
  const { client, wallet, owner, provider } = await connect();
  const pool = await client.findAdaPool(PREPROD_MIN);
  const q = client.quoteAdaIn(pool, parseAda(args[0]), parseBps(args[1]));
  const order = client.swapOrderFor(owner, pool, q);
  const built = await client.buildSwapOrder(wallet, owner, order);
  await built.sign();
  await built.submit();
  console.log(`order submitted: ${built.txHash}`);
  console.log(
    `  locked: ${ada(MinswapV2Client.lockedLovelace(order))} (swap + max batcher fee + output deposit)`,
  );
  console.log(`  minimum receive: ${q.minimumReceive} MIN, expected ${q.expectedOut}`);
  await waitForTx(provider, built.txHash);
  console.log("order is on chain; a batcher executes it later. Check with: status <txHash>");
}

async function status(args: string[]): Promise<void> {
  const [txHash] = args;
  if (txHash === undefined) throw new Error("usage: status <orderTxHash>");
  const { client } = await connect();
  const s = await client.orderStatus(txHash);
  switch (s.kind) {
    case "not-found":
      console.log("No Minswap order output in that transaction (or not indexed yet).");
      break;
    case "pending":
      console.log(`pending: ${s.utxo.input.txHash}#${s.utxo.input.outputIndex}`);
      console.log(`  swap ${ada(s.order.swapAmount)}, minimum ${s.order.minimumReceive} MIN`);
      break;
    case "spent":
      if (s.spentBy === undefined) {
        console.log("spent; the spending transaction is not indexed yet");
      } else {
        const text = {
          filled: "filled: the owner received the token",
          refunded: "refunded by a batch: the pool no longer gave the order's minimum",
          cancelled: "cancelled by its owner",
        };
        console.log(s.settlement === undefined ? "spent" : text[s.settlement]);
        console.log(`  spent by: ${s.spentBy}`);
      }
      break;
  }
}

async function cancel(args: string[]): Promise<void> {
  const [txHash] = args;
  if (txHash === undefined) throw new Error("usage: cancel <orderTxHash>");
  const { client, wallet, owner, provider } = await connect();
  const s = await client.orderStatus(txHash);
  if (s.kind !== "pending") throw new Error(`The order is not pending (${s.kind})`);
  const built = await client.buildCancel(wallet, owner, s.utxo);
  await built.sign();
  await built.submit();
  console.log(`cancel submitted: ${built.txHash}`);
  await waitForTx(provider, built.txHash);
  console.log("cancelled; the funds are back in the wallet.");
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "wallet":
      return showWallet();
    case "quote":
      return quote(args);
    case "swap":
      return swap(args);
    case "status":
      return status(args);
    case "cancel":
      return cancel(args);
    default:
      throw new Error(
        "Use: wallet | quote <ada> [bps] | swap <ada> [bps] | status <tx> | cancel <tx>",
      );
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

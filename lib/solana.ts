import { Connection, PublicKey, Transaction } from "@solana/web3.js";

export type SolanaWallet = {
  publicKey: PublicKey;
  signTransaction(tx: Transaction): Promise<Transaction>;
};

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.mainnet-beta.solana.com";

export function getConnection() {
  return new Connection(RPC_URL, "confirmed");
}

export function shortSig(sig?: string | null) {
  if (!sig) return "-";
  return `${sig.slice(0, 6)}...${sig.slice(-4)}`;
}

export async function sendSignedTx(
  connection: Connection,
  tx: Transaction,
  wallet: SolanaWallet,
  extraSigners: Parameters<Transaction["partialSign"]>[0][] = [],
) {
  if (extraSigners.length) tx.partialSign(...extraSigners);
  const signed = await wallet.signTransaction(tx);
  const sig = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false });
  await connection.confirmTransaction(sig, "confirmed");
  return sig;
}

export async function sendTxArray(
  connection: Connection,
  txs: Transaction[],
  wallet: SolanaWallet,
) {
  const sigs: string[] = [];
  for (const tx of txs) {
    sigs.push(await sendSignedTx(connection, tx, wallet));
  }
  return sigs;
}
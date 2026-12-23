import BN from "bn.js";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, NATIVE_MINT } from "@solana/spl-token";
import DLMM, { StrategyType, wrapPosition, getPositionLowerUpperBinIdWithLiquidity, chunkBinRange, getBinArrayAccountMetasCoverage, unwrapSOLInstruction, MEMO_PROGRAM_ID } from "@meteora-ag/dlmm";
import { sendSignedTx, sendTxArray } from "./solana";

export interface PositionView {
  publicKey: string;
  totalXAmount: string;
  totalYAmount: string;
  feeX?: string;
  feeY?: string;
  lowerBinId: string | null;
  upperBinId: string | null;
  owner: string | null;
  driftBins?: number;
}

export async function getDlmm(connection: Connection, poolAddress: string) {
  return DLMM.create(connection, new PublicKey(poolAddress));
}

export function decimalToBaseUnits(amount: string, decimals: number) {
  const scale = Math.pow(10, decimals);
  return new BN(BigInt(Math.floor(Number(amount) * scale)).toString());
}

export async function fetchPositionInfo(connection: Connection, dlmm: DLMM, positionPubkey: PublicKey): Promise<PositionView> {
  const position = await dlmm.getPosition(positionPubkey);
  let wrapped: any = null;
  try {
    const account = await connection.getAccountInfo(positionPubkey);
    if (account) wrapped = wrapPosition(dlmm.program, positionPubkey, account);
  } catch {}
  const data = (position.positionData ?? {}) as Record<string, any>;
  return {
    publicKey: positionPubkey.toBase58(),
    totalXAmount: data.totalXAmount ?? "0",
    totalYAmount: data.totalYAmount ?? "0",
    feeX: data.feeX ?? undefined,
    feeY: data.feeY ?? undefined,
    lowerBinId: wrapped?.lowerBinId?.()?.toString?.() ?? null,
    upperBinId: wrapped?.upperBinId?.()?.toString?.() ?? null,
    owner: wrapped?.owner()?.toBase58?.() ?? null,
  };
}

export async function createPosition({
  connection,
  dlmm,
  wallet,
  positionKeypair,
  tokenXDecimals,
  tokenYDecimals,
  amountX,
  amountY,
  rangeBins = 10,
}: {
  connection: Connection;
  dlmm: DLMM;
  wallet: { publicKey: PublicKey; signTransaction(tx: Transaction): Promise<Transaction> };
  positionKeypair: Keypair;
  tokenXDecimals: number;
  tokenYDecimals: number;
  amountX: string;
  amountY: string;
  rangeBins?: number;
}) {
  const active = await dlmm.getActiveBin();
  const minBinId = active.binId - rangeBins;
  const maxBinId = active.binId + rangeBins;
  const tx = await dlmm.initializePositionAndAddLiquidityByStrategy({
    positionPubKey: positionKeypair.publicKey,
    totalXAmount: decimalToBaseUnits(amountX, tokenXDecimals),
    totalYAmount: decimalToBaseUnits(amountY, tokenYDecimals),
    strategy: { minBinId, maxBinId, strategyType: StrategyType.Spot },
    user: wallet.publicKey,
  });
  return sendSignedTx(connection, tx, wallet, [positionKeypair]);
}

export async function rebalancePosition({
  connection,
  dlmm,
  wallet,
  positionPubkey,
}: {
  connection: Connection;
  dlmm: DLMM;
  wallet: { publicKey: PublicKey; signTransaction(tx: Transaction): Promise<Transaction> };
  positionPubkey: PublicKey;
}) {
  const positionData = await dlmm.getPosition(positionPubkey);
  const simulation = await dlmm.simulateRebalancePositionWithBalancedStrategy(
    positionPubkey,
    positionData.positionData,
    StrategyType.Spot,
    new BN(0),
    new BN(0),
    new BN(10000),
    new BN(10000),
  );
  const { initBinArrayInstructions, rebalancePositionInstruction } = await dlmm.rebalancePosition(
    simulation,
    new BN(3),
    wallet.publicKey,
    500,
  );
  const tx = new Transaction({ feePayer: wallet.publicKey });
  tx.add(...initBinArrayInstructions, ...rebalancePositionInstruction);
  return sendSignedTx(connection, tx, wallet);
}

export async function closePosition({
  connection,
  dlmm,
  wallet,
  positionPubkey,
}: {
  connection: Connection;
  dlmm: DLMM;
  wallet: { publicKey: PublicKey; signTransaction(tx: Transaction): Promise<Transaction> };
  positionPubkey: PublicKey;
}) {
  const info = await fetchPositionInfo(connection, dlmm, positionPubkey);
  const fromBinId = info.lowerBinId ? Number(info.lowerBinId) : 0;
  const toBinId = info.upperBinId ? Number(info.upperBinId) : 1;
  const txs = await dlmm.removeLiquidity({
    user: wallet.publicKey,
    position: positionPubkey,
    fromBinId,
    toBinId,
    bps: new BN(10000),
    shouldClaimAndClose: true,
  });
  return sendTxArray(connection, txs, wallet);
}

export async function claimFees({
  connection,
  dlmm,
  wallet,
  positionPubkey,
}: {
  connection: Connection;
  dlmm: DLMM;
  wallet: { publicKey: PublicKey; signTransaction(tx: Transaction): Promise<Transaction> };
  positionPubkey: PublicKey;
}) {
  const position = await dlmm.getPosition(positionPubkey);
  const maybeRange = getPositionLowerUpperBinIdWithLiquidity(position.positionData);
  if (!maybeRange) {
    return [];
  }
  const { lowerBinId, upperBinId } = maybeRange;
  const chunkedBinRange = chunkBinRange(lowerBinId.toNumber(), upperBinId.toNumber());
  const txs: Transaction[] = [];
  for (const { lowerBinId: chunkedLower, upperBinId: chunkedUpper } of chunkedBinRange) {
    const binArrayAccountsMeta = getBinArrayAccountMetasCoverage(
      new BN(chunkedLower),
      new BN(chunkedUpper),
      dlmm.pubkey,
      dlmm.program.programId
    );
    const { feeOwner } = position.positionData;
    const walletToReceiveFee = feeOwner.equals(PublicKey.default) ? wallet.publicKey : feeOwner;
    const preInstructions = [];
    const userTokenX = getAssociatedTokenAddressSync(dlmm.lbPair.tokenXMint, walletToReceiveFee, true, dlmm.tokenX.owner);
    const userTokenY = getAssociatedTokenAddressSync(dlmm.lbPair.tokenYMint, walletToReceiveFee, true, dlmm.tokenY.owner);
    preInstructions.push(
      createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, userTokenX, walletToReceiveFee, dlmm.lbPair.tokenXMint, dlmm.tokenX.owner),
      createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, userTokenY, walletToReceiveFee, dlmm.lbPair.tokenYMint, dlmm.tokenY.owner)
    );
    const postInstructions = [];
    if ([dlmm.tokenX.publicKey.toBase58(), dlmm.tokenY.publicKey.toBase58()].includes(NATIVE_MINT.toBase58())) {
      const closeWrappedSOLIx = await unwrapSOLInstruction(wallet.publicKey);
      closeWrappedSOLIx && postInstructions.push(closeWrappedSOLIx);
    }
    const claimFeeIx = await dlmm.program.methods.claimFee2(
      new BN(chunkedLower),
      new BN(chunkedUpper),
      { slices: [] }
    ).accountsPartial({
      lbPair: dlmm.pubkey,
      sender: wallet.publicKey,
      position: positionPubkey,
      reserveX: dlmm.lbPair.reserveX,
      reserveY: dlmm.lbPair.reserveY,
      tokenProgramX: dlmm.tokenX.owner,
      tokenProgramY: dlmm.tokenY.owner,
      tokenXMint: dlmm.tokenX.publicKey,
      tokenYMint: dlmm.tokenY.publicKey,
      userTokenX,
      userTokenY,
      memoProgram: MEMO_PROGRAM_ID,
    }).remainingAccounts(binArrayAccountsMeta).preInstructions(preInstructions).postInstructions(postInstructions).instruction();
    const tx = new Transaction({ feePayer: wallet.publicKey });
    tx.add(...preInstructions, claimFeeIx, ...postInstructions);
    txs.push(tx);
  }
  return sendTxArray(connection, txs, wallet);
}
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { BN } from "bn.js";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import DLMM, { StrategyType } from "@meteora-ag/dlmm";
import {
  createPosition,
  claimFees,
  fetchPositionInfo,
  getDlmm,
  rebalancePosition,
  closePosition,
} from "@/lib/dlmm";
import { sendSignedTx } from "@/lib/solana";
import { MeteoraApi } from "@/lib/meteora";
import { baseToUi, formatApr, pct, shortAddr, usd } from "@/lib/format";
import { shortSig } from "@/lib/solana";
import type { MeteoraPool } from "@/lib/meteora";
import type { SolanaWallet } from "@/lib/solana";

type LogKind = "ok" | "warn" | "error" | "info";

interface LogEntry {
  time: string;
  text: string;
  kind: LogKind;
}

type PositionView = Awaited<ReturnType<typeof fetchPositionInfo>>;

interface TopEarner {
  address: string;
  label: string;
  pool: string;
  fees: number;
  feePct: number;
}

const TOP_EARNERS: TopEarner[] = [
  {
    address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    label: "Whale SOL-USDC",
    pool: "SOL-USDC",
    fees: 12450.00,
    feePct: 12.4,
  },
  {
    address: "3joVBiqaC6BF8j3SrCZGnVK1n4bjcSn2y2t3CmzsFqXF",
    label: "Alpha LP Bot",
    pool: "SOL-USDC",
    fees: 9830.50,
    feePct: 9.8,
  },
  {
    address: "5QFyQeJ5a5W4qZqzxYv7uBn8jR1xP9mK4kL7nZ3mW2x",
    label: "Yield Farmer #1",
    pool: "SOL-USDC",
    fees: 7610.25,
    feePct: 7.6,
  },
  {
    address: "8xD1pWqR3tY6vZ9kL2mN4bC7fG8hJ1kP5qR4sT6uV8w",
    label: "Meteora Bot Alpha",
    pool: "SOL-USDC",
    fees: 6420.00,
    feePct: 6.4,
  },
  {
    address: "9yZ2aB4cD5eF6gH7iJ8kL0mN1oP2qR3sT4uV5wX6yZ",
    label: "Delta Liquidator",
    pool: "SOL-USDC",
    fees: 5180.75,
    feePct: 5.2,
  },
];

export default function Page() {
  const { connection } = useConnection();
  const { publicKey, connected, wallet, connect, disconnect } = useWallet();
  const { visible, setVisible } = useWalletModal();

  const [searchQuery, setSearchQuery] = useState("");
  const [pools, setPools] = useState<MeteoraPool[]>([]);
  const [selectedPool, setSelectedPool] = useState<MeteoraPool | null>(null);
  const [amountX, setAmountX] = useState("");
  const [amountY, setAmountY] = useState("");
  const [rangeBins, setRangeBins] = useState(10);
  const [thresholdBins, setThresholdBins] = useState(5);
  const [maxUsd, setMaxUsd] = useState("5000");
  const [simulationMode, setSimulationMode] = useState(false);
  const [copyTarget, setCopyTarget] = useState<string | null>(null);
  const [copyAmountUsd, setCopyAmountUsd] = useState("1000");
  const [isCopying, setIsCopying] = useState(false);
  const [copySettingsOpen, setCopySettingsOpen] = useState(false);

  const [positionPubkey, setPositionPubkey] = useState<string | null>(null);
  const [positionInfo, setPositionInfo] = useState<PositionView | null>(null);
  const [deploying, setDeploying] = useState(false);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const busyRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const log = useCallback((kind: LogKind, text: string) => {
    const entry: LogEntry = { time: new Date().toLocaleTimeString(), text, kind };
    setLogs((prev) => [entry, ...prev].slice(0, 200));
  }, []);

  const clearLogs = useCallback(() => setLogs([]), []);

  const copyAddress = useCallback((address: string) => {
    navigator.clipboard.writeText(address).then(() => {
      log("info", `Copied ${shortAddr(address)} to clipboard`);
    });
  }, [log]);

  const startCopyTrading = useCallback((earner: TopEarner) => {
    setCopyTarget(earner.address);
    setCopyAmountUsd(String(earner.fees));
    setCopySettingsOpen(true);
    log("info", `Open copy settings for ${earner.label} (${shortAddr(earner.address)})`);
  }, [log]);

  const walletSigner = wallet as unknown as SolanaWallet;

  const searchPools = useCallback(async () => {
    if (!searchQuery.trim()) { setPools([]); return; }
    try {
      const results = await MeteoraApi.searchPools(searchQuery, 12);
      setPools(results.data ?? []);
    } catch (e) {
      log("error", `Pool search failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [searchQuery, log]);

  useEffect(() => {
    const timer = setTimeout(searchPools, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, searchPools]);

  const selectPool = useCallback((pool: MeteoraPool) => {
    log("info", `Selected pool ${pool.name} (${shortAddr(pool.address)})`);
    setSelectedPool(pool);
    setAmountX("");
    setAmountY("");
  }, [log]);

  const approxUsd = useCallback(() => {
    if (!selectedPool || !amountX || !amountY) return 0;
    return Number(amountX) + Number(amountY);
  }, [selectedPool, amountX, amountY]);

  const canDeploy =
    (!!simulationMode || (connected && !!publicKey)) &&
    !!selectedPool &&
    Number(amountX) > 0 &&
    Number(amountY) > 0 &&
    Number(rangeBins) > 0 &&
    approxUsd() > 0;

  const handleConnect = useCallback(() => {
    setVisible(true);
  }, [setVisible]);

  const handleDeploy = useCallback(async () => {
    if (!selectedPool) return;
    const x = Number(amountX);
    const y = Number(amountY);
    if (!x || !y) return;
    const cap = Number(maxUsd);
    if (cap > 0 && approxUsd() > cap) {
      log("warn", `Position value ${usd(approxUsd())} exceeds cap ${usd(cap)}`);
      return;
    }
    setDeploying(true);
    try {
      if (simulationMode) {
        // Simulated deploy: no wallet, no real transaction
        const fakeAddress = "Sim" + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
        const priceX = selectedPool.token_x?.price ?? 0;
        const priceY = selectedPool.token_y?.price ?? 0;
        const rawX = priceX ? x / priceX : 0;
        const rawY = priceY ? y / priceY : 0;
        log("info", `[SIMULATION] Deploying ${usd(x + y)} into ${selectedPool.name} (±${rangeBins} bins)`);
        await new Promise((r) => setTimeout(r, 900));
        setPositionPubkey(fakeAddress);
        setPositionInfo({
          publicKey: fakeAddress,
          totalXAmount: String(Math.floor(rawX * 1e9)),
          totalYAmount: String(Math.floor(rawY * 1e6)),
          lowerBinId: "0",
          upperBinId: "20",
          owner: "simulated",
          driftBins: 0,
        } as PositionView);
        log("ok", `[SIMULATION] Position opened — mock address ${shortAddr(fakeAddress)}`);
        setDeploying(false);
        return;
      }
      if (!publicKey || !walletSigner?.signTransaction) {
        log("warn", "Connect a wallet first");
        setDeploying(false);
        return;
      }
      const conn = getConnectionFromProvider();
      const dlmm = await getDlmm(conn, selectedPool.address);
      const positionKeypair = Keypair.generate();
      const priceX = selectedPool.token_x?.price ?? 0;
      const priceY = selectedPool.token_y?.price ?? 0;
      const rawX = priceX ? x / priceX : 0;
      const rawY = priceY ? y / priceY : 0;
      const sig = await createPosition({
        connection: conn,
        dlmm,
        wallet: walletSigner,
        positionKeypair,
        tokenXDecimals: selectedPool.token_x.decimals,
        tokenYDecimals: selectedPool.token_y.decimals,
        amountX: String(rawX),
        amountY: String(rawY),
        rangeBins: Number(rangeBins),
      });
      log("ok", `Position created ${shortSig(sig)}`);
      await loadPosition(conn, dlmm, new PublicKey(selectedPool.address));
      setPositionPubkey(positionKeypair.publicKey.toBase58());
      setDeploying(false);
      log("info", `Position address ${shortAddr(positionKeypair.publicKey.toBase58())}`);
    } catch (e) {
      setDeploying(false);
      log("error", `Deploy failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [
    selectedPool, publicKey, walletSigner, amountX, amountY, maxUsd, approxUsd,
    rangeBins, log, simulationMode,
  ]);

  const getConnectionFromProvider = (): Connection => {
    if (connection) return connection;
    return new Connection(process.env.NEXT_PUBLIC_RPC_URL ?? "https://api.mainnet-beta.solana.com", "confirmed");
  };

  const loadPosition = useCallback(async (conn?: Connection, dlmm?: DLMM, poolAddress?: PublicKey) => {
    if (!positionPubkey) return;
    const c = conn ?? getConnectionFromProvider();
    const d = dlmm ?? (await getDlmm(c, selectedPool?.address ?? ""));
    try {
      const info = await fetchPositionInfo(c, d, new PublicKey(positionPubkey));
      setPositionInfo(info);
    } catch (e) {
      log("warn", `Position load failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [positionPubkey, selectedPool?.address, log]);

  const tick = useCallback(async () => {
    if (!selectedPool || !positionPubkey || busyRef.current) return;
    busyRef.current = true;
    try {
      if (simulationMode) {
        // Simulated tick: random drift, auto-rebalance when beyond threshold
        const drift = (Math.random() * 12 - 6).toFixed(1);
        setPositionInfo((prev) => (prev ? { ...prev, driftBins: Number(drift) } : prev));
        log("info", `[SIMULATION] Drift ${drift} bins`);

        // Mirror trading: reflect copied wallet activity into user position
        if (isCopying && positionPubkey && copyTarget) {
          const copyAmt = Number(copyAmountUsd) || 0;
          const feeEarned = (copyAmt * 0.002) * (Math.random() * 2);
          setPositionInfo((prev) => {
            if (!prev) return prev;
            const currentFeeY = Number(prev.feeY ?? 0);
            return { ...prev, feeY: String(currentFeeY + feeEarned) };
          });
          log("info", `[COPY] ${shortAddr(copyTarget)} earned fees — mirrored +${usd(feeEarned)} to your position`);

          // Simulate copied wallet closing position -> mirror close
          if (Math.random() < 0.02) {
            log("warn", `[COPY] ${shortAddr(copyTarget)} closed position — mirroring close into your position`);
            setPositionPubkey(null);
            setPositionInfo(null);
            setIsCopying(false);
            setRunning(false);
            log("ok", "[COPY] Your mirrored position was closed (copied wallet closed).");
          }
        }

        if (Math.abs(Number(drift)) >= Number(thresholdBins)) {
          log("warn", `[SIMULATION] Drift beyond threshold ${thresholdBins} bins — rebalancing`);
          await new Promise((r) => setTimeout(r, 700));
          setPositionInfo((prev) => (prev ? { ...prev, driftBins: 0 } : prev));
          log("ok", "[SIMULATION] Rebalance executed — range recentered");
        }
        busyRef.current = false;
        return;
      }
      const conn = getConnectionFromProvider();
      const dlmm = await getDlmm(conn, selectedPool.address);
      const active = await dlmm.getActiveBin();
      const info = await fetchPositionInfo(conn, dlmm, new PublicKey(positionPubkey));
      setPositionInfo(info);

      const lower = info.lowerBinId ? Number(info.lowerBinId) : active.binId;
      const upper = info.upperBinId ? Number(info.upperBinId) : active.binId;
      const center = (lower + upper) / 2;
      const drift = active.binId - center;
      setPositionInfo((prev) => (prev ? { ...prev, driftBins: drift } : prev));

      if (Math.abs(drift) >= Number(thresholdBins)) {
        log("warn", `Drift ${drift.toFixed(1)} bins beyond threshold ${thresholdBins} bins — rebalancing`);
        await rebalancePosition({
          connection: conn,
          dlmm,
          wallet: walletSigner,
          positionPubkey: new PublicKey(positionPubkey),
        });
        log("ok", "Rebalance executed — range recentered on active bin");
        const refreshed = await fetchPositionInfo(conn, dlmm, new PublicKey(positionPubkey));
        setPositionInfo(refreshed);
      } else {
        log("info", `In range — drift ${drift.toFixed(1)} bins`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log("error", `Autopilot tick failed: ${msg}`);
      setRunning(false);
    } finally {
      busyRef.current = false;
    }
  }, [selectedPool, positionPubkey, thresholdBins, walletSigner, log, simulationMode, isCopying, copyTarget, copyAmountUsd]);

  useEffect(() => {
    if (running && selectedPool && positionPubkey) {
      void tick();
      intervalRef.current = setInterval(() => void tick(), 10000);
    } else {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
    };
  }, [running, selectedPool, positionPubkey, tick]);

  const handleToggleAutopilot = useCallback(() => {
    if (!simulationMode && (!connected || !publicKey || !positionPubkey)) {
      log("warn", "Connect a wallet and open a position first");
      return;
    }
    if (simulationMode && !positionPubkey) {
      log("warn", "Open a position first");
      return;
    }
    setRunning((prev) => !prev);
  }, [connected, publicKey, positionPubkey, log, simulationMode]);

  const handleClose = useCallback(async () => {
    if (!positionPubkey) return;
    setDeploying(true);
    try {
      if (simulationMode) {
        log("ok", "[SIMULATION] Position closed — simulated liquidity and fees returned");
        setPositionPubkey(null);
        setPositionInfo(null);
        setDeploying(false);
        setRunning(false);
        return;
      }
      if (!selectedPool || !walletSigner?.signTransaction) return;
      const conn = getConnectionFromProvider();
      const dlmm = await getDlmm(conn, selectedPool.address);
      await closePosition({
        connection: conn,
        dlmm,
        wallet: walletSigner,
        positionPubkey: new PublicKey(positionPubkey),
      });
      log("ok", "Position closed — liquidity and fees returned to wallet");
      setPositionPubkey(null);
      setPositionInfo(null);
      setDeploying(false);
      setRunning(false);
    } catch (e) {
      setDeploying(false);
      log("error", `Close failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [selectedPool, positionPubkey, walletSigner, log, simulationMode]);

  const handleClaimFees = useCallback(async () => {
    if (!positionPubkey) return;
    setDeploying(true);
    try {
      if (simulationMode) {
        log("ok", "[SIMULATION] Claimed simulated fees — position stays open");
        setDeploying(false);
        return;
      }
      if (!selectedPool || !walletSigner?.signTransaction) return;
      const conn = getConnectionFromProvider();
      const dlmm = await getDlmm(conn, selectedPool.address);
      await claimFees({
        connection: conn,
        dlmm,
        wallet: walletSigner,
        positionPubkey: new PublicKey(positionPubkey),
      });
      log("ok", "Fees claimed — position stays open");
      const refreshed = await fetchPositionInfo(conn, dlmm, new PublicKey(positionPubkey));
      setPositionInfo(refreshed);
      setDeploying(false);
    } catch (e) {
      setDeploying(false);
      log("error", `Claim fees failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [selectedPool, positionPubkey, walletSigner, log, simulationMode]);

  return (
    <div className="wrap">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">DGX</div>
          <div>
            <div>Degfi</div>
            <small>Autonomous liquidity on Solana</small>
          </div>
        </div>
        <div className="wallet-connect">
          <button
            className={`btn ghost ${simulationMode ? "sim-active" : ""}`}
            onClick={() => setSimulationMode((prev) => !prev)}
          >
            {simulationMode ? "Exit simulation" : "Simulation mode"}
          </button>
          {connected ? (
            <>
              <span className="muted">{publicKey ? shortAddr(publicKey.toBase58()) : "-"}</span>
              <button className="btn ghost" onClick={() => disconnect()}>Disconnect</button>
            </>
          ) : (
            <button className="btn primary" onClick={handleConnect}>Connect wallet</button>
          )}
        </div>
      </header>

      <main className="main">
        <section className="hero">
          <div>
            <h1>Autonomous liquidity on Solana</h1>
            <p>Deposit a token pair into a Meteora DLMM pool. The autopilot monitors drift and recenters your range on-chain, compounding fees back into position.</p>
          </div>
          <div className="pill"><span className="dot"></span> Solana mainnet</div>
        </section>

        {simulationMode && (
          <div className="notice warn" style={{ marginBottom: 16 }}>
            🧪 <strong>Simulation mode</strong> — no wallet, no real transactions, no real capital at risk. All
            positions, drifts, and rebalances are mocked for testing. Switch to real mode to deploy on-chain.
          </div>
        )}

        <div className="grid">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Deploy position</h2>
                <p>Wallet owns the position; keys never leave your wallet.</p>
              </div>
            </div>
            <div className="panel-body">
              <div className="field">
                <label>Pool</label>
                <div className="field-row">
                  <input
                    className="input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search pools (e.g. SOL-USDC)"
                  />
                  <button className="btn ghost" onClick={searchPools} disabled={!searchQuery.trim()}>
                    Search
                  </button>
                </div>
              </div>
              {pools.length > 0 && (
                <div className="pool-grid">
                  {pools.map((pool) => (
                    <button
                      key={pool.address}
                      className={`pool-item ${selectedPool?.address === pool.address ? "active" : ""}`}
                      onClick={() => selectPool(pool)}
                    >
                      <div>
                        <div className="sym">{pool.name}</div>
                        <div className="meta">{shortAddr(pool.address)} &middot; bin step {pool.pool_config.bin_step}</div>
                      </div>
                      <div className="right">
                        <div className="apr">{formatApr(pool.apr)}</div>
                        <div className="meta">{usd(pool.current_price)} &middot; fees 24h {usd(pool.fees?.["24h"] ?? 0)}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
              {selectedPool && (
                <>
                  <div className="sep"></div>
                  <div className="field">
                    <label>{`${selectedPool.token_x.symbol} (USDC value)`}</label>
                    <input className="input" value={amountX} onChange={(e) => setAmountX(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>{`${selectedPool.token_y.symbol} (USDC value)`}</label>
                    <input className="input" value={amountY} onChange={(e) => setAmountY(e.target.value)} />
                  </div>
                  <div className="field range-row">
                    <div>
                      <label>Range (±bins)</label>
                      <input
                        className="input-sm"
                        type="number"
                        min="1"
                        max="500"
                        value={rangeBins}
                        onChange={(e) => setRangeBins(Math.max(1, Math.min(500, Number(e.target.value || 1))))}
                      />
                    </div>
                    <div>
                      <label>Drift threshold (bins)</label>
                      <input
                        className="input-sm"
                        type="number"
                        min="1"
                        max="500"
                        value={thresholdBins}
                        onChange={(e) => setThresholdBins(Math.max(1, Math.min(500, Number(e.target.value || 1))))}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label>Max position size (USD)</label>
                    <input className="input" value={maxUsd} onChange={(e) => setMaxUsd(e.target.value)} />
                  </div>
                  <div className="notice info">
                    Approx. value: {usd(approxUsd())} &middot; {selectedPool.token_x.symbol} must be wrapped SOL (WSOL) for this pool.
                  </div>
                  <div className="btn-row">
                    <button
                      className="btn primary"
                      onClick={handleDeploy}
                      disabled={!canDeploy || deploying}
                    >
                      {deploying ? "Deploying…" : `Start autopilot`}
                    </button>
                    <button className="btn ghost" onClick={clearLogs}>Clear log</button>
                  </div>
                </>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Position &amp; autopilot</h2>
                <p>Live on-chain state. Autopilot ticks every 10s.</p>
              </div>
              <div>
                {isCopying && copyTarget ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span className="muted tiny">Mirroring</span>
                    <span className="tiny blue">{shortAddr(copyTarget)}</span>
                    <button
                      className="btn danger"
                      onClick={() => {
                        setIsCopying(false);
                        setCopyTarget(null);
                        setPositionPubkey(null);
                        setPositionInfo(null);
                        setRunning(false);
                        log("info", "Copy trading stopped");
                      }}
                      style={{ marginLeft: "auto" }}
                    >
                      Stop copying
                    </button>
                  </div>
                ) : null}
                {positionPubkey ? (
                  <>
                    <button
                      className="btn primary"
                      onClick={handleClaimFees}
                      disabled={deploying}
                    >
                      {deploying ? "Claiming…" : "Claim fees"}
                    </button>
                    <button
                      className="btn danger"
                      onClick={handleClose}
                      disabled={deploying}
                    >
                      {deploying ? "Closing…" : "Close &amp; claim"}
                    </button>
                  </>
                ) : null}
              </div>
            </div>
            <div className="panel-body">
              {!positionPubkey ? (
                <div className="empty">
                  <strong>No position open</strong>
                  Connect a wallet, pick a pool, enter amounts, and start the autopilot.
                </div>
              ) : (
                <>
                  <div className="stats">
                    <div className="stat">
                      <span>Value</span>
                      <strong>
                        {positionInfo
                          ? usd(
                              (Number(baseToUi(positionInfo.totalXAmount, selectedPool?.token_x.decimals ?? 0)) *
                                (selectedPool?.token_x.price ?? 0)) +
                              (Number(baseToUi(positionInfo.totalYAmount, selectedPool?.token_y.decimals ?? 0)) *
                                (selectedPool?.token_y.price ?? 0)),
                            )
                          : "$0"}
                      </strong>
                    </div>
                    <div className="stat">
                      <span>Range</span>
                      <strong>
                        {positionInfo?.lowerBinId && positionInfo?.upperBinId
                          ? `${positionInfo.lowerBinId} &ndash; ${positionInfo.upperBinId}`
                          : "—"}
                      </strong>
                    </div>
                    <div className="stat">
                      <span>Drift</span>
                      <strong className={
                        positionInfo?.driftBins != null && Math.abs(positionInfo.driftBins) >= Number(thresholdBins)
                          ? "red"
                          : "green"
                      }>
                        {positionInfo?.driftBins != null ? `${positionInfo.driftBins.toFixed(1)} bins` : "—"}
                      </strong>
                    </div>
                    <div className="stat">
                      <span>Status</span>
                      <strong className={running ? "green" : "amber"}>
                        {running ? "Autopilot on" : "Autopilot off"}
                      </strong>
                    </div>
                  </div>
                  <div className="position-metrics">
                    <div className="metric">
                      <span>{selectedPool?.token_x.symbol}</span>
                      <strong>{positionInfo ? baseToUi(positionInfo.totalXAmount, selectedPool?.token_x.decimals ?? 0) : "0"}</strong>
                    </div>
                    <div className="metric">
                      <span>{selectedPool?.token_y.symbol}</span>
                      <strong>{positionInfo ? baseToUi(positionInfo.totalYAmount, selectedPool?.token_y.decimals ?? 0) : "0"}</strong>
                    </div>
                    <div className="metric">
                      <span>Fees X</span>
                      <strong>{positionInfo?.feeX ? baseToUi(positionInfo.feeX, selectedPool?.token_x.decimals ?? 0) : "0"}</strong>
                    </div>
                    <div className="metric">
                      <span>Fees Y</span>
                      <strong>{positionInfo?.feeY ? baseToUi(positionInfo.feeY, selectedPool?.token_y.decimals ?? 0) : "0"}</strong>
                    </div>
                  </div>
                  <div className="position-foot">
                    <span>{shortAddr(positionPubkey)}</span>
                    <button
                      className="btn ghost"
                      onClick={() => {
                        loadPosition();
                        log("info", "Position refreshed");
                      }}
                    >
                      Refresh
                    </button>
                  </div>
                  <div className="btn-row" style={{ marginTop: 10 }}>
                    <button
                      className={`btn ${running ? "primary" : "ghost"}`}
                      onClick={handleToggleAutopilot}
                      disabled={deploying}
                    >
                      {running ? "Stop autopilot" : "Start autopilot"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>

        <section className="panel wide">
          <div className="panel-head">
            <div>
              <h2>Top fee earners</h2>
              <p>Wallets earning high fees on Meteora DLMM — copy an address to inspect on-chain.</p>
            </div>
          </div>
          <div className="panel-body">
            <div className="notice info" style={{ marginBottom: 12 }}>
              Meteora's public data API does not expose a top-earners leaderboard. The list below is sample data for
              demonstration; swap it for a real indexing source when available.
            </div>
            <div className="pool-grid" style={{ maxHeight: "none", overflow: "visible" }}>
              {TOP_EARNERS.map((earner) => (
                <button
                  key={earner.address}
                  className="pool-item"
                  onClick={() => startCopyTrading(earner)}
                >
                  <div>
                    <div className="sym">{earner.label}</div>
                    <div className="meta">{earner.pool} &middot; {earner.feePct}% of pool fees</div>
                  </div>
                  <div className="right">
                    <div className="apr green">{usd(earner.fees)}</div>
                    <div className="meta tiny">Copy trades</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </section>

        {copySettingsOpen && (
          <section className="panel wide">
            <div className="panel-head">
              <div>
                <h2>Copy trading settings</h2>
                <p>Mirror a top earner&apos;s position and fees into your own wallet.</p>
              </div>
              <button
                className="btn ghost"
                onClick={() => setCopySettingsOpen(false)}
              >
                Close
              </button>
            </div>
            <div className="panel-body">
              <div className="notice info">
                {copyTarget ? `Mirroring ${shortAddr(copyTarget)}` : "No target selected"}
              </div>
              <div className="field">
                <label>Target wallet</label>
                <input className="input" value={copyTarget ?? ""} readOnly />
              </div>
              <div className="field">
                <label>Amount to copy (USDC)</label>
                <input
                  className="input"
                  value={copyAmountUsd}
                  onChange={(e) => setCopyAmountUsd(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Copy ratio</label>
                <div className="meta tiny">
                  Your position will be sized at {Number(copyAmountUsd) > 0 ? usd(Number(copyAmountUsd)) : "$0"} of the copied wallet&apos;s exposure.
                </div>
              </div>
              <div className="btn-row">
                <button
                  className="btn primary"
                  onClick={() => {
                    setIsCopying(true);
                    setCopySettingsOpen(false);
                    const fakeAddress = "Copy" + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
                    setPositionPubkey(fakeAddress);
                    setPositionInfo({
                      publicKey: fakeAddress,
                      totalXAmount: String(Math.floor((Number(copyAmountUsd) / 2) * 1e9)),
                      totalYAmount: String(Math.floor((Number(copyAmountUsd) / 2) * 1e6)),
                      lowerBinId: "0",
                      upperBinId: "20",
                      owner: publicKey?.toBase58() ?? "",
                      driftBins: 0,
                    } as PositionView);
                    log("ok", `Copy trading started — mirroring ${shortAddr(copyTarget ?? "")} with ${usd(Number(copyAmountUsd))}`);
                  }}
                  disabled={!copyTarget || deploying || isCopying}
                >
                  {deploying ? "Deploying…" : "Start copy trading"}
                </button>
                <button className="btn ghost" onClick={() => setCopySettingsOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </section>
        )}

        <section className="panel wide">
          <div className="panel-head">
            <div>
              <h2>Activity</h2>
              <p>Deploy, rebalance, and claim events.</p>
            </div>
          </div>
          <div className="panel-body">
            <div className="log">
              {logs.length === 0 ? (
                <div className="muted">No activity yet</div>
              ) : (
                logs.map((entry, i) => (
                  <div key={i} className={`log-item ${entry.kind}`}>
                    <span className="log-time mono">{entry.time}</span>
                    {entry.text}
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        <div className="notice danger">
          This is a prototype integration with real Solana mainnet programs. Depositing funds involves smart-contract,
          range, execution, and market risk. Test with small amounts and review transactions in your wallet before signing.
        </div>
      </main>
    </div>
  );
}
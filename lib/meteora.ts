const BASE = process.env.NEXT_PUBLIC_METEORA_API ?? "https://dlmm.datapi.meteora.ag";

export interface MeteoraToken {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  price: number;
}

export interface MeteoraPoolConfig {
  bin_step: number;
  base_fee_pct: number;
  max_fee_pct: number;
  protocol_fee_pct: number;
  collect_fee_mode: number;
  pair_type: number;
}

export interface MeteoraPool {
  address: string;
  name: string;
  token_x: MeteoraToken;
  token_y: MeteoraToken;
  reserve_x: string;
  reserve_y: string;
  token_x_amount: number;
  token_y_amount: number;
  pool_config: MeteoraPoolConfig;
  current_price: number;
  apr: number;
  tvl: number;
  volume: Record<string, number>;
  fees: Record<string, number>;
}

export interface PoolsResponse {
  total: number;
  pages: number;
  current_page: number;
  page_size: number;
  data: MeteoraPool[];
}

export interface MeteoraPortfolio {
  pools: any[];
  totalCount: number;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { "Content-Type": "application/json" }, ...init });
  if (!res.ok) throw new Error(`Meteora API ${res.status}`);
  return res.json();
}

export const MeteoraApi = {
  searchPools: (query: string, pageSize = 16): Promise<PoolsResponse> =>
    request(`/pools?query=${encodeURIComponent(query)}&page_size=${pageSize}&sort_by=tvl:desc`),

  getPool: (address: string): Promise<MeteoraPool> => request(`/pools/${encodeURIComponent(address)}`),

  getPortfolio: (user: string): Promise<MeteoraPortfolio> =>
    request(`/portfolio/open?user=${encodeURIComponent(user)}&pageSize=50`),
};
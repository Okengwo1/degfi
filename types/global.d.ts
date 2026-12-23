declare module "bn.js";
declare module "bn.js" {
  export default class BN {
    constructor(value: number | string | Buffer | Uint8Array | BN, base?: number);
    toString(base?: number): string;
    toNumber(): number;
    isZero(): boolean;
    add(other: BN | number | string): BN;
    sub(other: BN | number | string): BN;
    mul(other: BN | number | string): BN;
    div(other: BN | number | string): BN;
    mod(other: BN | number | string): BN;
    gt(other: BN | number | string): boolean;
    gte(other: BN | number | string): boolean;
    lt(other: BN | number | string): boolean;
    lte(other: BN | number | string): boolean;
    eq(other: BN | number | string): boolean;
    neg(): BN;
    abs(): BN;
    toJSON(): string;
    static isBN(obj: any): obj is BN;
  }
}
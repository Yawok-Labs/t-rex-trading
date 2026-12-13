// The situations of the "How it works" page: what moves, from where to where, and what the
// contract answers. The amounts are examples; the rules are the ones of swap_policy.

export type Place = "post" | "bot" | "wallet" | "vault" | "gate" | "minswap" | "other";

export interface Beat {
  /** The way the packet goes in this beat, if something moves. */
  route?: RouteName;
  packet?: { kind: "ada" | "min" | "order"; label: string };
  /** Places that light up when the packet arrives, or at once when nothing moves. */
  lit: Place[];
  /** The contract's answer, from the moment the packet reaches it. */
  gate?: "open" | "shut";
  /** ADA in the vault after this beat. */
  vault?: number;
}

/** Each route as the places it passes. `return` is the long way round, under everything. */
export const ROUTES = {
  deposit: ["wallet", "vault"],
  withdraw: ["vault", "wallet"],
  ask: ["post", "bot"],
  place: ["bot", "vault"],
  check: ["vault", "gate"],
  bounce: ["gate", "vault"],
  trade: ["gate", "minswap"],
  settle: ["minswap", "wallet"],
} as const satisfies Record<string, readonly Place[]>;
export type RouteName = keyof typeof ROUTES;

const VAULT = 100;
const ORDER = 5;
const FEE = 2;
const left = VAULT - ORDER - FEE;

export const SCENES = {
  open: {
    vault: 0,
    beats: [
      {
        route: "deposit",
        packet: { kind: "ada", label: `${VAULT} ADA` },
        lit: ["vault"],
        vault: VAULT,
      },
      { lit: ["vault"] },
    ],
  },
  order: {
    vault: VAULT,
    beats: [
      { route: "ask", packet: { kind: "order", label: `${ORDER} ADA → MIN` }, lit: ["bot"] },
      { route: "place", packet: { kind: "order", label: `${ORDER} ADA → MIN` }, lit: ["vault"] },
      {
        route: "check",
        packet: { kind: "ada", label: `${ORDER} + ${FEE} ADA` },
        lit: [],
        gate: "open",
        vault: left,
      },
      {
        route: "trade",
        packet: { kind: "ada", label: `${ORDER} + ${FEE} ADA` },
        lit: ["minswap"],
        gate: "open",
      },
      { route: "settle", packet: { kind: "min", label: "MIN" }, lit: ["wallet"] },
    ],
  },
  big: {
    vault: VAULT,
    beats: [
      { route: "ask", packet: { kind: "order", label: "80 ADA → MIN" }, lit: ["bot"] },
      { route: "check", packet: { kind: "ada", label: "80 ADA" }, lit: [], gate: "shut" },
      { route: "bounce", packet: { kind: "ada", label: "80 ADA" }, lit: ["vault"] },
    ],
  },
  thief: {
    vault: VAULT,
    beats: [
      { route: "place", packet: { kind: "order", label: "50 ADA → ?" }, lit: ["vault", "other"] },
      { route: "check", packet: { kind: "ada", label: "50 ADA" }, lit: [], gate: "shut" },
      { route: "bounce", packet: { kind: "ada", label: "50 ADA" }, lit: ["vault"] },
    ],
  },
  price: {
    vault: left,
    beats: [
      {
        route: "trade",
        packet: { kind: "ada", label: `${ORDER} + ${FEE} ADA` },
        lit: ["minswap"],
        gate: "open",
      },
      { lit: ["minswap"] },
      { route: "settle", packet: { kind: "ada", label: `${ORDER} ADA` }, lit: ["wallet"] },
    ],
  },
  close: {
    vault: VAULT,
    beats: [
      { route: "deposit", packet: { kind: "order", label: "sign" }, lit: ["vault"] },
      {
        route: "withdraw",
        packet: { kind: "ada", label: `${VAULT} ADA` },
        lit: ["wallet"],
        vault: 0,
      },
    ],
  },
} as const satisfies Record<string, { vault: number; beats: readonly Beat[] }>;

export type SceneName = keyof typeof SCENES;
export const SCENE_NAMES = Object.keys(SCENES) as SceneName[];
export const beatsOf = (scene: SceneName): readonly Beat[] => SCENES[scene].beats;

/**
 * The ADA shown in the vault at a beat. Money leaving it is gone as soon as it moves; money coming
 * in counts once it has arrived.
 */
export function vaultAt(scene: SceneName, beat: number, arrived: boolean): number {
  let ada: number = SCENES[scene].vault;
  beatsOf(scene)
    .slice(0, beat + 1)
    .forEach((b, i) => {
      const leaving = b.route !== undefined && ROUTES[b.route][0] === "vault";
      if (b.vault !== undefined && (i < beat || arrived || leaving)) ada = b.vault;
    });
  return ada;
}

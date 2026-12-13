export const PATHS = {
  chart: "M4 4v16h16M8 15v-4M12 15V8M16 15v-6",
  pause: "M8 5v14M16 5v14",
  orders: "M6 3h9l4 4v14H6zM9 11h7M9 15h7",
  shield: "M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM9 12l2 2 4-4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5",
  lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 017 0v3",
  wallet: "M4 7h15v13H4zM4 7l11-4v4M15 12h6v4h-6z",
  arrow: "M4 12h15M13 6l6 6-6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  play: "M7 4l12 8-12 8z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  open: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  check: "M5 12.500l4.500 4.500L19 7",
  no: "M6 6l12 12M18 6L6 18",
  clock: "M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3.500 2",
  back: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3",
  refresh: "M20 5v5h-5M4 19v-5h5M19 10a8 8 0 00-14-3M5 14a8 8 0 0014 3",
  x: "M3.500 4h4.700l12.300 16h-4.700zM19 4l-6.600 7.200M5 20l6.300-6.900",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

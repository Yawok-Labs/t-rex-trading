import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";

import rex from "../assets/rex.png";
import { useText } from "../i18n";
import type { Chain } from "../lib/chain";
import { minAmount } from "../lib/format";
import {
  type Beat,
  beatsOf,
  type Place,
  type RouteName,
  ROUTES,
  SCENE_NAMES,
  type SceneName,
  vaultAt,
} from "../lib/scenes";
import { useQuote } from "../lib/useQuote";
import type { VaultData } from "../lib/useVault";
import { SiteHeader } from "./Brand";
import { Guide } from "./Guide";
import { Icon, type IconName, PATHS } from "./Icon";

// "How it works": a map of who holds what, where six short situations play out.

const MOVE_MS = 1300;
const READ_MS = 2300;

type Point = readonly [number, number];
interface Layout {
  view: Point;
  size: Point;
  font: number;
  at: Record<Place, Point>;
  /** Corners of the way back from Minswap to the owner's wallet. */
  back: Point[];
  /** Corners of the way to the thief's wallet, which nothing ever travels. */
  barred: Point[];
  gateTurn: number;
  /** Where something the contract refuses is stopped, short of the gate. */
  refused: Point;
}

const WIDE: Layout = {
  view: [1000, 530],
  size: [200, 112],
  font: 19,
  at: {
    post: [130, 90],
    bot: [410, 90],
    other: [860, 90],
    wallet: [130, 320],
    vault: [410, 320],
    gate: [635, 320],
    minswap: [860, 320],
  },
  back: [
    [860, 475],
    [130, 475],
  ],
  barred: [[635, 90]],
  gateTurn: 0,
  refused: [572, 320],
};

const TALL: Layout = {
  view: [400, 560],
  size: [168, 98],
  font: 17,
  at: {
    post: [95, 62],
    bot: [305, 62],
    wallet: [95, 222],
    vault: [305, 222],
    other: [95, 362],
    gate: [305, 362],
    minswap: [305, 495],
  },
  back: [[95, 495]],
  barred: [],
  gateTurn: 90,
  refused: [305, 330],
};

function useNarrow() {
  const [query] = useState(() => matchMedia("(max-width: 999px)"));
  const [narrow, setNarrow] = useState(query.matches);
  useEffect(() => {
    const change = () => {
      setNarrow(query.matches);
    };
    query.addEventListener("change", change);
    return () => {
      query.removeEventListener("change", change);
    };
  }, [query]);
  return narrow;
}

function pointsOf(layout: Layout, route: RouteName, refused = false): Point[] {
  const [from, to] = ROUTES[route];
  if (route === "bounce") return [layout.refused, layout.at[to]];
  if (refused) return [layout.at[from], layout.refused];
  const corners = route === "settle" ? layout.back : [];
  return [layout.at[from], ...corners, layout.at[to]];
}

const line = (points: readonly Point[]) => points.map((p) => p.join(",")).join(" ");

/** What travels: money in yellow, MIN in green, orders and signatures in violet. */
function Packet(p: { points: Point[]; kind: string; label: string; font: number; stay: boolean }) {
  const ref = useRef<SVGGElement>(null);
  const way = JSON.stringify(p.points);
  const { stay } = p;

  useEffect(() => {
    const el = ref.current;
    if (el === null) return undefined;
    const points = JSON.parse(way) as [number, number][];
    const steps = points.map((b, i) => {
      const a = points[i - 1] ?? b;
      return Math.hypot(b[0] - a[0], b[1] - a[1]);
    });
    const total = steps.reduce((a, b) => a + b, 0);
    let gone = 0;
    const frames = points.map(([x, y], i) => {
      gone += steps[i] ?? 0;
      return { transform: `translate(${x}px, ${y}px)`, offset: gone / total };
    });
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = still ? 0 : MOVE_MS;
    const move = el.animate(frames, { duration, easing: "ease-in-out", fill: "both" });
    // Swallowed by the place it reaches, unless the contract stops it.
    const fade = stay
      ? undefined
      : el.animate([{ opacity: 1 }, { opacity: 0 }], {
          delay: duration,
          duration: still ? 0 : 250,
          fill: "both",
        });
    return () => {
      move.cancel();
      fade?.cancel();
    };
  }, [way, stay]);

  const width = p.label.length * p.font * 0.6 + 28;
  return (
    <g ref={ref} className={`packet ${p.kind}`}>
      <rect x={-width / 2} y={-p.font} width={width} height={p.font * 2} rx={p.font} />
      <text y={p.font * 0.36}>{p.label}</text>
    </g>
  );
}

function Node(p: {
  layout: Layout;
  place: Place;
  label: string;
  lit: boolean;
  value?: string;
  icon?: IconName;
  danger?: boolean;
  children?: ReactNode;
}) {
  const { size, font, at } = p.layout;
  const [x, y] = at[p.place];
  const hasValue = p.value !== undefined;
  return (
    <g
      className={`node ${p.lit ? "lit" : ""} ${p.danger === true ? "danger" : ""}`}
      transform={`translate(${x} ${y})`}
    >
      <rect x={-size[0] / 2} y={-size[1] / 2} width={size[0]} height={size[1]} rx={12} />
      {p.children}
      {p.icon !== undefined && (
        <g className="bounce">
          <svg x={-15} y={hasValue ? -44 : -32} width={30} height={30} viewBox="0 0 24 24">
            <path d={PATHS[p.icon]} />
          </svg>
        </g>
      )}
      <text
        y={
          p.children !== undefined ? size[1] / 2 - font * 0.55 : hasValue ? font * 0.4 : font * 1.3
        }
      >
        {p.label}
      </text>
      {hasValue && (
        <text className="value" y={font * 1.9}>
          {p.value}
        </text>
      )}
    </g>
  );
}

const scrolling = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

function useScenes() {
  const [still] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [playing, setPlaying] = useState(!still);
  const [now, setNow] = useState({ scene: "open" as SceneName, beat: 0, arrived: false, run: 0 });
  const beat = beatsOf(now.scene)[now.beat];
  const moving = beat?.route !== undefined && !now.arrived;

  useEffect(() => {
    // A packet on its way always arrives, even when paused.
    if (moving) {
      const timer = setTimeout(() => {
        setNow((n) => ({ ...n, arrived: true }));
      }, MOVE_MS);
      return () => {
        clearTimeout(timer);
      };
    }
    if (!playing) return undefined;
    const timer = setTimeout(() => {
      setNow((n) => {
        const run = n.run + 1;
        if (n.beat + 1 < beatsOf(n.scene).length) {
          return { scene: n.scene, beat: n.beat + 1, arrived: false, run };
        }
        const next = SCENE_NAMES[(SCENE_NAMES.indexOf(n.scene) + 1) % SCENE_NAMES.length];
        return { scene: next ?? "open", beat: 0, arrived: false, run };
      });
    }, READ_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [playing, moving, now.run]);

  return {
    ...now,
    arrived: !moving,
    playing,
    toggle: () => {
      setPlaying(!playing);
    },
    // Picking a scene means wanting to see it: it plays.
    pick: (scene: SceneName) => {
      setNow((n) => ({ scene, beat: 0, arrived: false, run: n.run + 1 }));
      setPlaying(true);
    },
  };
}

export function How({ chain, data }: { chain: Chain | undefined; data: VaultData }) {
  const texts = useText();
  const t = texts.how;
  const { scene, beat: index, arrived, run, playing, toggle, pick } = useScenes();
  const list = useRef<HTMLOListElement>(null);
  // On phones the list is a row that scrolls: keep the current scene in sight.
  useEffect(() => {
    const row = list.current;
    const item = row?.querySelector("[aria-current]")?.parentElement;
    if (!row || !item) return;
    row.scrollTo({
      left: item.offsetLeft - row.offsetLeft - (row.clientWidth - item.offsetWidth) / 2,
      behavior: "smooth",
    });
  }, [scene]);
  const layout = useNarrow() ? TALL : WIDE;
  const quote = useQuote(chain, 5_000_000n, 300);
  const gets = quote !== undefined && "expected" in quote ? minAmount(quote.expected) : "MIN";

  const beats = beatsOf(scene);
  const beat: Beat = beats[index] ?? { lit: [] };
  const before = beats[index - 1];
  const gate = arrived
    ? beat.gate
    : (before?.gate ?? (beat.route === "trade" ? "open" : undefined));
  const lit = (place: Place) => arrived && beat.lit.includes(place);
  const { packet, route } = beat;
  const label =
    packet === undefined
      ? ""
      : packet.kind === "min"
        ? gets
        : packet.label === "sign"
          ? t.sign
          : packet.label;
  // What has reached the owner's wallet by now in this scene.
  const received = arrived && beat.lit.includes("wallet") ? `+ ${label}` : undefined;
  const [gateX, gateY] = layout.at.gate;
  const common = { layout };

  return (
    <main className="landing">
      <div className="first">
        <SiteHeader how />
        <div className="how">
          <div>
            <div>
              <h1>{t.title}</h1>
              <p className="lead">{t.lead}</p>
            </div>
            <ol className="scenes" ref={list}>
              {SCENE_NAMES.map((name) => (
                <li key={name}>
                  <button
                    type="button"
                    aria-current={name === scene ? "step" : undefined}
                    style={
                      {
                        "--played":
                          name === scene ? (index + (arrived ? 1 : 0.5)) / beats.length : 0,
                      } as CSSProperties
                    }
                    onClick={() => {
                      pick(name);
                    }}
                  >
                    {t.scenes[name].title}
                  </button>
                </li>
              ))}
            </ol>
            <a className="button" href="#/app">
              {texts.landing.open} <Icon name="arrow" />
            </a>
          </div>

          <section className="map" aria-label={t.scenes[scene].title}>
            <p className="caption" key={`${scene}/${index}`}>
              {t.scenes[scene].beats[index]}
            </p>
            <button type="button" className="square" onClick={toggle}>
              <Icon name={playing ? "pause" : "play"} />
              <span className="sr">{playing ? texts.landing.pause : texts.landing.play}</span>
            </button>
            <svg
              viewBox={`0 0 ${layout.view.join(" ")}`}
              fontSize={layout.font}
              role="img"
              aria-label={t.scenes[scene].beats.join(" ")}
            >
              {(["deposit", "ask", "place", "check", "trade", "settle"] as const).map((r) => (
                <polyline key={r} className="wire" points={line(pointsOf(layout, r))} />
              ))}
              {scene === "thief" && (
                <polyline
                  className="wire barred"
                  points={line([layout.at.gate, ...layout.barred, layout.at.other])}
                />
              )}
              {route !== undefined && !arrived && (
                <polyline className="wire live" points={line(pointsOf(layout, route))} />
              )}

              <Node {...common} place="post" label={t.post} icon="x" lit={route === "ask"} />
              <Node
                {...common}
                place="bot"
                label={t.bot}
                lit={lit("bot")}
                danger={scene === "thief"}
              >
                <image
                  className={route === "ask" || route === "place" ? "walk" : ""}
                  href={rex}
                  x={-28}
                  y={-layout.size[1] / 2 + 4}
                  width={56}
                  height={layout.size[1] - layout.font * 2.2}
                />
              </Node>
              <Node
                {...common}
                place="wallet"
                label={t.you}
                icon="wallet"
                lit={lit("wallet")}
                value={received}
              />
              <Node
                {...common}
                place="vault"
                label={t.vault}
                icon="shield"
                lit={lit("vault")}
                value={`${vaultAt(scene, index, arrived)} ADA`}
              />
              <Node {...common} place="minswap" label="Minswap" icon="chart" lit={lit("minswap")} />
              {scene === "thief" && (
                <Node {...common} place="other" label={t.other} icon="wallet" lit={false} danger />
              )}

              <g className={`gate ${gate ?? ""}`} transform={`translate(${gateX} ${gateY})`}>
                <g transform={`rotate(${layout.gateTurn})`}>
                  <g className="doors" key={gate}>
                    <rect className="a" x={-7} y={-52} width={14} height={51} rx={4} />
                    <rect className="b" x={-7} y={1} width={14} height={51} rx={4} />
                  </g>
                </g>
                <text x={0} y={layout.gateTurn === 0 ? 112 : 36}>
                  {t.gate}
                </text>
              </g>

              {route !== undefined && packet !== undefined && (
                <Packet
                  key={run}
                  points={pointsOf(layout, route, beat.gate === "shut")}
                  kind={packet.kind}
                  label={label}
                  font={layout.font}
                  stay={route === "check"}
                />
              )}
            </svg>
          </section>
        </div>
        <div className="fine">
          <p>{t.fine}</p>
          <p className="jumps">
            {(["commands", "questions"] as const).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  document.getElementById(id)?.scrollIntoView({ behavior: scrolling() });
                }}
              >
                {texts.guide[id]} <Icon name="down" />
              </button>
            ))}
          </p>
        </div>
      </div>
      <Guide chain={chain} data={data} />
    </main>
  );
}

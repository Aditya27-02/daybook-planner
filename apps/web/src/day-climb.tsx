import { useId } from "react";

type Point = [number, number];
/** The way up, as curves: from the tent to the hut. */
const START: Point = [58, 212];
const CURVES: [Point, Point, Point][] = [
  [[120, 224], [236, 230], [300, 212]],
  [[352, 197], [330, 178], [262, 176]],
  [[196, 174], [150, 168], [168, 152]],
  [[186, 137], [262, 146], [292, 130]],
  [[312, 119], [286, 110], [290, 97]],
];
const WAY = `M${START.join(" ")} ${CURVES.map((curve) => `C${curve.map((point) => point.join(" ")).join(", ")}`).join(" ")}`;

/** Points along the way, evenly spaced, so half of the work is half of the way. */
const TRACK: { at: number; point: Point }[] = (() => {
  const points: Point[] = [START];
  let from = START;
  for (const [a, b, to] of CURVES) {
    for (let step = 1; step <= 24; step += 1) {
      const t = step / 24;
      const mix = (axis: 0 | 1) => (1 - t) ** 3 * from[axis] + 3 * (1 - t) ** 2 * t * a[axis] + 3 * (1 - t) * t ** 2 * b[axis] + t ** 3 * to[axis];
      points.push([mix(0), mix(1)]);
    }
    from = to;
  }
  let length = 0;
  const along = points.map((point, index) => {
    if (index > 0) length += Math.hypot(point[0] - points[index - 1][0], point[1] - points[index - 1][1]);
    return { at: length, point };
  });
  return along.map(({ at, point }) => ({ at: at / length, point }));
})();
const pointAt = (part: number): Point => TRACK.reduce((best, one) => (Math.abs(one.at - part) < Math.abs(best.at - part) ? one : best)).point;

const TREES: [number, number, number][] = [[22, 200, 1.1], [98, 186, 0.8], [116, 190, 0.95], [214, 206, 0.8], [230, 208, 0.65], [354, 176, 0.9], [372, 184, 1.15], [226, 164, 0.6], [340, 140, 0.55], [128, 148, 0.5], [386, 214, 1.2]];

const lightAt = (hour: number) => (hour < 6 || hour >= 21 ? "night" : hour < 9 ? "morning" : hour < 17 ? "day" : "evening");

/** Today as a walk up a mountain: every finished thing is a stretch of the way. */
export function DayClimb({ done, total, now }: { done: number; total: number; now: Date }) {
  const id = useId();
  const part = total === 0 ? 0 : Math.min(1, done / total);
  const [x, y] = pointAt(part);
  const light = lightAt(now.getHours());
  const left = total - done;
  const there = total > 0 && left === 0;
  const title = there ? "You made it to the hut" : "Climb to the hut";
  const words = total === 0 ? "Nothing to tick off today" : there ? (total === 1 ? "Today’s one thing is done" : `All ${total} things are done`) : `${done} of ${total} done today`;
  return (
    <section className="climb" data-light={light} aria-label="Climb to the hut">
      <div className="climb-words">
        <h2>{title}</h2>
        <p>{words}</p>
      </div>
      <svg viewBox="0 0 400 240" aria-hidden="true" preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id={`${id}sky`} x1="0" y1="0" x2="0" y2="1">
            <stop className="climb-sky-top" offset="0" />
            <stop className="climb-sky-low" offset="0.75" />
          </linearGradient>
          <clipPath id={`${id}peak`}><path d="M196 172 292 34l108 138z" /></clipPath>
        </defs>
        <rect width="400" height="240" fill={`url(#${id}sky)`} />
        <g className="climb-stars">
          {[[34, 92], [70, 78], [128, 88], [172, 72], [206, 40], [238, 62], [256, 24], [352, 78], [386, 58]].map(([cx, cy], index) => <circle key={cx} cx={cx} cy={cy} r={index % 3 === 0 ? 1.5 : 1} />)}
        </g>
        <circle className="climb-sun" cx="358" cy="36" r="17" />
        <circle className="climb-moon" cx="351" cy="31" r="14" />
        <g className="climb-clouds">
          <path d="M150 74a7 7 0 0 1 11-7 10 10 0 0 1 18-1 7 7 0 0 1 11 8z" />
          <path d="M20 118a6 6 0 0 1 9-6 9 9 0 0 1 16 0 6 6 0 0 1 9 6z" />
        </g>
        <path className="climb-far" d="M0 158 52 112l34 30 44-44 60 56 40-26 170 40v60H0z" />
        <path className="climb-peak" d="M196 172 292 34l108 138z" />
        <g clipPath={`url(#${id}peak)`}>
          <path className="climb-shade" d="M292 34 312 74l-12 22 22 30 4 50h90V20z" />
          <path className="climb-snow" d="M240 30h110v50l-13 9-10-13-14 14-11-15-14 13-11-14-14 10-10-10z" />
        </g>
        <path className="climb-hill-far" d="M0 176c50-22 96-26 144-24 30-22 92-46 146-54 44 14 82 44 110 64v78H0z" />
        <path className="climb-hill" d="M0 206c60-26 130-34 204-24 80 10 140 2 196-14v72H0z" />
        <path className="climb-hill-near" d="M0 232c90-14 170-6 240-2 70 3 120-4 160-12v22H0z" />
        {TREES.map(([tx, ty, size]) => (
          <g key={`${tx}-${ty}`} className="climb-tree" transform={`translate(${tx} ${ty}) scale(${size})`}>
            <path className="climb-trunk" d="M-1.5 0h3v6h-3z" />
            <path d="M0-26 8-12H4L11 1h-22L-4-12h-4z" />
          </g>
        ))}
        <path className="climb-edge" d={WAY} />
        <path className="climb-way" d={WAY} />
        <path className="climb-walked" d={WAY} pathLength={1} style={{ strokeDasharray: `${part} 2` }} />
        {total > 1 && total <= 8 && Array.from({ length: total - 1 }, (_, index) => {
          const [fx, fy] = pointAt((index + 1) / total);
          return (
            <g key={index} className={index < done ? "climb-flag reached" : "climb-flag"} transform={`translate(${fx} ${fy})`}>
              <path className="climb-pole" d="M0 0v-15" />
              <path className="climb-cloth" d="M0-15 10-11.5 0-8z" />
            </g>
          );
        })}
        <g transform="translate(290 96)" className={there ? "climb-hut there" : "climb-hut"}>
          <path className="climb-smoke" d="M8-22c-4-4 4-6 0-10s3-5 1-9" />
          <path className="climb-chimney" d="M6-20h4v8H6z" />
          <path className="climb-wall" d="M-12-10h24V3h-24z" />
          <path className="climb-roof" d="M0-23-17-8h34z" />
          <path className="climb-door" d="M-3-5h6v8h-6z" />
          <path className="climb-window" d="M-10-6h4v4h-4zM6-6h4v4H6z" />
        </g>
        <g className="climb-tent" transform="translate(40 212)">
          <path className="climb-tent-side" d="M4-20 20 2H4z" />
          <path className="climb-tent-front" d="M4-20-12 2H12z" />
          <path className="climb-tent-door" d="M4-11-1 2h9z" />
        </g>
        <g className="climb-hiker" style={{ transform: `translate(${x}px, ${y}px)` }}>
          <ellipse className="climb-ground" cx="0" cy="0.5" rx="8" ry="2" />
          <circle className="climb-lamp" cx="5" cy="-20" r="15" />
          <path className="climb-legs" d="M-1-9-4 0M1-9 4 0" />
          <path className="climb-pack" d="M-9-18h6v9h-6z" />
          <path className="climb-coat" d="M-4-19h8l1 11h-10z" />
          <path className="climb-stick" d="M3-15 9-12M9-17v17" />
          <circle className="climb-face" cx="0.5" cy="-23" r="4" />
          <path className="climb-hat" d="M-5-24.5h12M-3.5-25a4 4 0 0 1 8 0z" />
        </g>
      </svg>
    </section>
  );
}

/** The next seven days at a glance: a dot for each thing, and a tap goes there. */
export function WeekStrip({ from, busy }: { from: Date; busy: Date[] }) {
  const days = Array.from({ length: 7 }, (_, index) => new Date(from.getFullYear(), from.getMonth(), from.getDate() + index));
  return (
    <div className="week-strip" role="group" aria-label="Go to a day">
      {days.map((day, index) => {
        const key = day.toLocaleDateString("en-CA");
        const count = busy.filter((at) => (at < from ? from : at).toLocaleDateString("en-CA") === key).length;
        return (
          <button
            key={key}
            type="button"
            className={index === 0 ? "today" : ""}
            disabled={count === 0}
            aria-label={`${day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}, ${count === 0 ? "nothing planned" : `${count} planned`}`}
            onClick={() => document.getElementById(`day-${key}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}
          >
            <small>{day.toLocaleDateString("en-GB", { weekday: "short" })}</small>
            <b>{day.getDate()}</b>
            <i aria-hidden="true">{"•".repeat(Math.min(count, 3))}</i>
          </button>
        );
      })}
    </div>
  );
}

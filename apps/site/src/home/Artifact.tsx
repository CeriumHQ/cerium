import { Button, Slider, toast } from "as-one";
import { useMemo, useState } from "react";

// 24 jobs for a queue, and how long each of them takes, in ms.
const jobs = [38, 52, 30, 64, 45, 28, 57, 41, 34, 60, 47, 33, 55, 39, 29, 62, 44, 36, 50, 31, 58, 42, 35, 48];

/** When each job starts: once one of the `together` is free, and no more than `count` of them within `every` ms. */
function run(count: number, every: number, together: number) {
  const free = Array<number>(together).fill(0);
  const starts: number[] = [];
  for (const [i, long] of jobs.entries()) {
    const worker = free.indexOf(Math.min(...free));
    const start = Math.max(free[worker]!, i >= count ? starts[i - count]! + every : 0);
    starts.push(start);
    free[worker] = start + long;
  }
  return { starts, end: Math.max(...free) };
}

export function Artifact() {
  const [count, setCount] = useState(6);
  const [every, setEvery] = useState(100);
  const [together, setTogether] = useState(4);
  const { starts, end } = useMemo(() => run(count, every, together), [count, every, together]);
  const longest = Math.max(...starts);
  // Steps of the scale, so that the bars do not jump with every millisecond.
  const scale = Math.ceil(end / 200) * 200;

  return (
    <div className="artifact">
      <div className="artifact-set">
        <label>
          <span>Tasks per window</span>
          <Slider aria-label="Tasks per window" value={count} onValueChange={setCount} min={1} max={12} />
        </label>
        <label>
          <span>Time window (ms)</span>
          <Slider
            aria-label="Time window in milliseconds"
            value={every}
            onValueChange={setEvery}
            min={20}
            max={300}
            step={10}
          />
        </label>
        <label>
          <span>Running at once</span>
          <Slider aria-label="Running at once" value={together} onValueChange={setTogether} min={1} max={8} />
        </label>
      </div>
      <div
        className="artifact-bars"
        role="img"
        aria-label={`24 tasks shown on a timeline, finishing in ${end} milliseconds`}
      >
        {jobs.map((long, i) => (
          <i key={i} style={{ left: `${(starts[i]! / scale) * 100}%`, width: `${(long / scale) * 100}%` }} />
        ))}
      </div>
      <div className="artifact-axis" aria-hidden="true">
        <span>0</span>
        <span>{scale / 2} ms</span>
        <span>{scale} ms</span>
      </div>
      <div className="artifact-foot">
        <dl>
          <div>
            <dt>All 24 finish in</dt>
            <dd>{end} ms</dd>
          </div>
          <div>
            <dt>Longest wait</dt>
            <dd>{longest} ms</dd>
          </div>
        </dl>
        <Button
          onClick={() =>
            toast({
              title: `${count} tasks per ${every} ms, ${together} at once`,
              description:
                "In Cerium, these numbers go straight back to the thread so the agent can keep going.",
            })
          }
        >
          Send these numbers
        </Button>
      </div>
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import {
  Building2,
  CalendarDays,
  FileText,
  Pause,
  Play,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import styles from './business-preview.module.css';

// Public examples only. Never load company or employee records before login.
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun'];
const metrics = [
  { icon: Building2, label: 'Firme', value: 24 },
  { icon: UsersRound, label: 'Radnici', value: 186 },
  { icon: FileText, label: 'Ugovori', value: 12 },
];
const workers = [
  { icon: UsersRound, label: 'Aktivni', value: 186 },
  { icon: CalendarDays, label: 'Ističu', value: 12 },
  { icon: UserRound, label: 'Bivši', value: 32 },
];
const deadlines = [
  ['AM', 'Ana M.', 3],
  ['MP', 'Marko P.', 5],
  ['IJ', 'Ivana J.', 8],
] as const;

function Metrics({
  items,
}: {
  items: { icon: LucideIcon; label: string; value: number }[];
}) {
  return (
    <div className={styles.metrics}>
      {items.map(({ icon: Icon, label, value }) => (
        <div key={label}>
          <Icon strokeWidth={1.8} aria-hidden="true" />
          <span>{label}</span>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function Months() {
  return (
    <div className={styles.months}>
      {months.map(month => (
        <span key={month}>{month}</span>
      ))}
    </div>
  );
}

function Overview() {
  const points = [125, 95, 109, 78, 49, 17];
  const line = points
    .map((y, i) => (i ? 'L' : 'M') + (i * 100 + 5) + ' ' + y)
    .join(' ');
  return (
    <div className={styles.paper}>
      <h3>Pregled poslovanja</h3>
      <Metrics items={metrics} />
      <h4>Broj radnika</h4>
      <svg
        className={styles.chart}
        viewBox="0 0 510 150"
        preserveAspectRatio="none"
        role="img"
        aria-label="Primjer rasta broja radnika od januara do juna"
      >
        <defs>
          <linearGradient id="area" x2="0" y2="1">
            <stop stopColor="#175bff" stopOpacity=".24" />
            <stop offset="1" stopColor="#175bff" stopOpacity=".04" />
          </linearGradient>
        </defs>
        <g stroke="#e2e8f3">
          {points.map((_, i) => (
            <path key={i} d={`M${i * 100 + 5} 5v140 M5 ${i * 28 + 5}h500`} />
          ))}
        </g>
        <g className={styles.line}>
          <path fill="url(#area)" d={line + ' V145 H5Z'} />
          <path
            fill="none"
            stroke="#143ff5"
            strokeWidth="4"
            strokeLinejoin="round"
            d={line}
          />
          {points.map((y, i) => (
            <circle
              key={i}
              cx={i * 100 + 5}
              cy={y}
              r="5.5"
              fill="white"
              stroke="#143ff5"
              strokeWidth="2.5"
            />
          ))}
        </g>
      </svg>
      <Months />
    </div>
  );
}

function Deadlines() {
  return (
    <div className={styles.paper}>
      <h3>Radnici i ugovori</h3>
      <Metrics items={workers} />
      <h4>Ugovori koji ističu</h4>
      <ul className={styles.list}>
        {deadlines.map(([initials, name, days]) => (
          <li key={initials}>
            <span>{initials}</span>
            {name}
            <small>Za {days} dana</small>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Contracts() {
  return (
    <div className={styles.dark}>
      <Metrics items={metrics} />
      <div className={styles.graph}>
        <h3>Novi ugovori</h3>
        <div className={styles.bars} aria-hidden="true">
          {[39, 58, 50, 68, 82, 96].map((height, i) => (
            <div
              key={months[i]}
              style={{
                height: height + '%',
                animationDelay: 180 + i * 60 + 'ms',
              }}
            />
          ))}
        </div>
        <Months />
      </div>
    </div>
  );
}

const slides = [
  { title: 'Pregled poslovanja', Preview: Overview },
  { title: 'Radnici i ugovori', Preview: Deadlines },
  { title: 'Novi ugovori', Preview: Contracts },
];

export function BusinessPreview() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const canPlay = window.matchMedia(
      '(min-width: 64rem) and (prefers-reduced-motion: no-preference)'
    );
    let timer: number | undefined;
    function schedule() {
      window.clearInterval(timer);
      if (canPlay.matches && !document.hidden) {
        timer = window.setInterval(
          () => setActive(i => (i + 1) % slides.length),
          7000
        );
      }
    }
    schedule();
    canPlay.addEventListener('change', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearInterval(timer);
      canPlay.removeEventListener('change', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [paused]);

  return (
    <aside
      aria-label="Primjeri prikaza poslovanja"
      className={`${styles.panel} hidden lg:grid lg:col-start-1 lg:row-start-1`}
    >
      <div className={styles.content}>
        <h2>
          Vaše poslovanje
          <br />
          <span>na jednom mjestu.</span>
        </h2>
        <div className={styles.stage}>
          {slides.map(({ Preview, title }, i) => (
            <div
              key={title}
              aria-hidden={active !== i}
              className={styles.slide}
            >
              <Preview />
            </div>
          ))}
        </div>
        <div className={styles.controls}>
          {slides.map(({ title }, i) => (
            <button
              key={title}
              type="button"
              aria-label={title}
              aria-pressed={i === active}
              onClick={() => {
                setActive(i);
                setPaused(true);
              }}
            >
              <span />
            </button>
          ))}
          <button
            type="button"
            className="ml-2 motion-reduce:hidden"
            aria-label={
              paused ? 'Pokreni smjenu prikaza' : 'Pauziraj smjenu prikaza'
            }
            onClick={() => setPaused(!paused)}
          >
            {paused ? (
              <Play size={15} fill="currentColor" />
            ) : (
              <Pause size={15} fill="currentColor" />
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}

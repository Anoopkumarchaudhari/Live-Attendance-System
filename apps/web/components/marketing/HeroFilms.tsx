'use client';

import { useEffect, useRef, useState } from 'react';

const FILMS = [
  {
    who: 'For employees',
    src: '/videos/vision-employee.mp4',
    poster: '/videos/vision-employee.jpg',
    lines: [
      'Check in at the office with one tap',
      'Ask for leave from your phone',
      'See your salary slip any time',
    ],
  },
  {
    who: 'For owners',
    src: '/videos/vision-owner.mp4',
    poster: '/videos/vision-owner.jpg',
    lines: [
      'Know who is in, right now',
      'Approve leave in one tap',
      'Salary worked out for you',
    ],
  },
] as const;

/**
 * §7a — the hero: the headline and buttons (passed in as children) over the two
 * how-it-works films, which play one after the other behind the right half and loop.
 *
 * The switch says which film is on and jumps to the other; the pause button is the
 * WCAG 2.2.2 control every self-starting motion longer than five seconds needs. Someone
 * who asked for reduced motion starts paused on the poster. The film also pauses while
 * the hero is scrolled out of view, so it never burns a phone's battery unseen.
 */
export function HeroFilms({ children }: { children: React.ReactNode }) {
  const [index, setIndex] = useState(0);
  // Starts paused so the server render and the first client render agree.
  const [paused, setPaused] = useState(true);
  const [inView, setInView] = useState(true);
  const section = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const film = FILMS[index] ?? FILMS[0];

  useEffect(() => {
    setPaused(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const node = section.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(Boolean(entry?.isIntersecting)),
      {
        threshold: 0.2,
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = video.current;
    if (!node) return;
    // play() rejects when a pause or a source change interrupts it; that is expected.
    if (!paused && inView) node.play().catch(() => undefined);
    else node.pause();
  }, [paused, inView, index]);

  return (
    <section
      ref={section}
      className="hero-cream relative overflow-hidden lg:min-h-[min(680px,50vw)]"
    >
      <div className="relative z-10 mx-auto flex max-w-6xl items-center px-6 pb-2 pt-10 sm:pt-14 lg:min-h-[min(680px,50vw)] lg:py-12">
        <div className="lg:w-1/2 lg:pr-8">
          {children}

          <div
            className="mt-8 flex flex-wrap items-center gap-2"
            role="group"
            aria-label="How it works films"
          >
            {FILMS.map((item, i) => (
              <button
                key={item.who}
                type="button"
                aria-pressed={i === index}
                onClick={() => {
                  setIndex(i);
                  setPaused(false);
                }}
                className={`min-h-[40px] rounded-pill px-4 text-body font-bold transition-colors ${
                  i === index
                    ? 'bg-nav text-accent'
                    : 'bg-brand-wash text-brand-ink hover:bg-hairline'
                }`}
              >
                {item.who}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPaused((value) => !value)}
              aria-label={paused ? 'Play the film' : 'Pause the film'}
              className="flex h-10 w-10 items-center justify-center rounded-pill bg-brand-wash text-brand-ink transition-colors hover:bg-hairline"
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                {paused ? (
                  <path d="M7 4.5v15l13-7.5z" />
                ) : (
                  <path d="M6 4h4v16H6zM14 4h4v16h-4z" />
                )}
              </svg>
            </button>
          </div>

          <ul key={film.who} className="hero-lines mt-5 grid gap-2.5">
            {film.lines.map((line) => (
              <li key={line} className="flex items-center gap-3 text-lg font-medium text-ink">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-pill bg-present text-on-fill">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                </span>
                {line}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Square films on the same cream as the section, so only a short fade hides the seam. */}
      <video
        ref={video}
        src={film.src}
        poster={film.poster}
        aria-label={`Film: how Vision works ${film.who.toLowerCase()}.`}
        muted
        playsInline
        preload="auto"
        onEnded={() => setIndex((i) => (i + 1) % FILMS.length)}
        className="hero-film aspect-square w-full object-cover lg:absolute lg:right-0 lg:top-0 lg:h-full lg:w-auto"
      />
    </section>
  );
}

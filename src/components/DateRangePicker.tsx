import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { fmtDate, toDate } from '../lib/dateFormat';
import { DayRange, dayKey, monthCells, orderedRange, rangePresets } from '../lib/dateRange';

interface Props {
  id: string;
  /** Local 'YYYY-MM-DD' days, both inclusive; empty strings mean any date. */
  from: string;
  to: string;
  onChange: (range: DayRange) => void;
  /** Classes for the closed field, so it matches the inputs next to it. */
  className?: string;
  /** What the dates are, for screen readers. */
  label?: string;
  /** Off where the page has its own Today / Last 7 days buttons. */
  presets?: boolean;
  /** Off where the page always needs a date range. */
  clearable?: boolean;
}

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ARROWS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/**
 * One field and one calendar for a date range. The first click picks a single day and filters by it
 * at once; a second click on another day makes it a range (in either order) and closes the calendar.
 */
export const DateRangePicker: React.FC<Props> = ({ id, from, to, onChange, className = '', label: name = 'Dates', presets = true, clearable = true }) => {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState({ year: 0, month: 0 });
  const [anchor, setAnchor] = useState('');
  const [hover, setHover] = useState('');
  const [shift, setShift] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);

  const now = new Date();
  const today = dayKey(now);

  const show = () => {
    const d = toDate(to || from) || now;
    setView({ year: d.getFullYear(), month: d.getMonth() });
    setAnchor('');
    setHover('');
    setOpen(true);
  };
  const close = () => { setOpen(false); trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  // Slide the calendar left when it would run past the right edge of the screen.
  useLayoutEffect(() => {
    if (!open || !root.current || !popup.current) return;
    const left = root.current.getBoundingClientRect().left;
    const over = left + popup.current.offsetWidth + 12 - document.documentElement.clientWidth;
    setShift(over > 0 ? -Math.min(over, Math.max(0, left - 12)) : 0);
  }, [open]);

  const pick = (day: string) => {
    if (!anchor) {
      setAnchor(day);
      onChange({ from: day, to: day });
      return;
    }
    onChange(orderedRange(anchor, day));
    close();
  };
  const move = (months: number) => setView((v) => {
    const d = new Date(v.year, v.month + months, 1);
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && open) { e.stopPropagation(); close(); return; }
    const step = ARROWS[e.key];
    const day = (e.target as HTMLElement).dataset.day;
    if (!step || !day) return;
    e.preventDefault();
    const d = toDate(day)!;
    d.setDate(d.getDate() + step);
    popup.current?.querySelector<HTMLButtonElement>(`[data-day="${dayKey(d)}"]:not(:disabled)`)?.focus();
  };

  // While the second day is being chosen, the range follows the pointer.
  const range = anchor && hover ? orderedRange(anchor, hover) : { from, to };
  const label = !from && !to ? 'Any date'
    : from === to ? fmtDate(from)
      : from && to ? `${fmtDate(from)} to ${fmtDate(to)}`
        : from ? `From ${fmtDate(from)}` : `Until ${fmtDate(to)}`;
  const atCurrentMonth = view.year === now.getFullYear() && view.month === now.getMonth();
  const nav = 'p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer disabled:cursor-default';

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button ref={trigger} id={id} type="button" onClick={() => (open ? setOpen(false) : show())}
        aria-haspopup="dialog" aria-expanded={open} aria-label={`${name}: ${label}`}
        className={`inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${className}`}>
        <CalendarDays className="w-3.5 h-3.5 shrink-0" /> {label}
      </button>

      {open && (
        <div ref={popup} id={`${id}-calendar`} role="dialog" aria-label={`Choose ${name.toLowerCase()}`} style={{ left: shift }}
          className="absolute top-full mt-1.5 z-40 w-[17.5rem] max-w-[calc(100vw-1.5rem)] p-3 bg-white border border-slate-300 rounded-lg shadow-lg">
          {presets && (
            <div className="grid grid-cols-2 gap-1 pb-2.5 mb-2.5 border-b border-slate-200">
              {rangePresets(now).map((p) => {
                const on = p.from === from && p.to === to;
                return (
                  <button key={p.label} type="button" aria-pressed={on} onClick={() => { onChange({ from: p.from, to: p.to }); close(); }}
                    className={`px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer ${on ? 'bg-blue-50 text-blue-900 font-semibold' : 'text-slate-700 hover:bg-slate-100'}`}>
                    {p.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-between mb-1">
            <button type="button" aria-label="Previous month" onClick={() => move(-1)} className={nav}><ChevronLeft className="w-4 h-4" /></button>
            <span aria-live="polite" className="text-xs font-semibold text-slate-900">{MONTHS[view.month]} {view.year}</span>
            <button type="button" aria-label="Next month" disabled={atCurrentMonth} onClick={() => move(1)} className={nav}><ChevronRight className="w-4 h-4" /></button>
          </div>

          <div className="grid grid-cols-7 gap-y-0.5 text-center text-xs" onMouseLeave={() => setHover('')}>
            {WEEKDAYS.map((d) => <span key={d} className="py-1 text-[11px] text-slate-500">{d}</span>)}
            {monthCells(view.year, view.month).map((day, i) => {
              if (!day) return <span key={`blank-${i}`} />;
              const isEnd = day === range.from || day === range.to;
              const inside = !!range.from && !!range.to && day > range.from && day < range.to;
              const shape = isEnd ? 'bg-blue-600 text-white font-semibold rounded-lg'
                : inside ? 'bg-blue-100 text-blue-900'
                  : 'text-slate-800 rounded-lg enabled:hover:bg-slate-100';
              return (
                <button key={day} type="button" data-day={day} disabled={day > today} aria-label={fmtDate(day)}
                  aria-pressed={isEnd || inside} aria-current={day === today ? 'date' : undefined}
                  onClick={() => pick(day)} onMouseEnter={() => setHover(day)} onFocus={() => setHover(day)}
                  className={`h-8 tabular-nums cursor-pointer disabled:text-slate-400 disabled:cursor-default ${shape} ${day === today && !isEnd ? 'font-bold underline underline-offset-4' : ''}`}>
                  {Number(day.slice(8))}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 mt-2.5 pt-2.5 border-t border-slate-200 text-[11px] text-slate-600">
            <span>{anchor ? 'Now click the last day.' : 'Click the first day.'}</span>
            {clearable && (from || to) && (
              <button id={`${id}-any`} type="button" onClick={() => { onChange({ from: '', to: '' }); close(); }}
                className="shrink-0 px-2 py-1 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer">
                Any date
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

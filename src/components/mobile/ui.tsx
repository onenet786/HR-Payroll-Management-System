/**
 * Presentational building blocks for the employee self-service app (MobileApp). No data logic lives here.
 */
import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import type { LucideIcon } from 'lucide-react';

export type Tone = 'green' | 'amber' | 'rose' | 'sky' | 'slate' | 'indigo';

const CHIP_TONES: Record<Tone, string> = {
  green: 'bg-emerald-100 text-emerald-800 ring-emerald-200',
  amber: 'bg-amber-100 text-amber-900 ring-amber-200',
  rose: 'bg-rose-100 text-rose-800 ring-rose-200',
  sky: 'bg-sky-100 text-sky-900 ring-sky-200',
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  indigo: 'bg-indigo-100 text-indigo-800 ring-indigo-200',
};

export function StatusChip({ tone, children, className = '' }: { tone: Tone; children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-semibold ring-1 ring-inset whitespace-nowrap ${CHIP_TONES[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function leaveStatusTone(status: string): Tone {
  return status === 'Approved' ? 'green' : status === 'Rejected' ? 'rose' : 'amber';
}

export function Initials({ name, size = 44, className = '' }: { name: string; size?: number; className?: string }) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const initials = ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0]?.[1] || '')).toUpperCase() || 'E';
  return (
    <span aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.38 }}
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-200 to-teal-100 font-bold text-emerald-900 ring-2 ring-white/70 ${className}`}>
      {initials}
    </span>
  );
}

/** Circular progress (0..1). Children sit in the centre. */
export function ProgressRing({ value, size = 132, stroke = 12, color = '#059669', track = '#e3ece9', children, label }: {
  value: number; size?: number; stroke?: number; color?: string; track?: string; children?: React.ReactNode; label?: string;
}) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={track} strokeWidth={stroke} />
        <motion.circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circumference}
          initial={false}
          animate={{ strokeDashoffset: circumference * (1 - clamped) }}
          transition={{ type: 'spring', stiffness: 60, damping: 18 }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export function SectionHeader({ title, action, className = '' }: { title: string; action?: React.ReactNode; className?: string }) {
  return (
    <div className={`flex items-center justify-between gap-2 px-1 ${className}`}>
      <h2 className="text-[17px] font-bold tracking-tight text-slate-900">{title}</h2>
      {action}
    </div>
  );
}

/** Sticky top app bar used by the inner tabs. */
export function AppBar({ title, subtitle, right, children }: { title: React.ReactNode; subtitle?: React.ReactNode; right?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="m-header sticky top-0 z-30 px-4 pb-4 shadow-[0_8px_20px_-14px_rgba(2,44,34,0.8)]" style={{ ['--m-header-pt' as string]: '12px' }}>
      <div className="flex min-h-[48px] items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-[22px] font-bold leading-tight tracking-tight">{title}</h1>
          {subtitle && <p className="mt-0.5 truncate text-[13px] text-emerald-50/90">{subtitle}</p>}
        </div>
        {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </header>
  );
}

export interface NavItem<T extends string> { tab: T; icon: LucideIcon; label: string }

export function BottomNav<T extends string>({ items, active, onChange }: { items: readonly NavItem<T>[]; active: T; onChange: (tab: T) => void }) {
  return (
    <nav className="m-nav relative z-40 flex-shrink-0" aria-label="Main">
      <ul className="flex items-stretch justify-around px-2 pt-2 pb-2">
        {items.map(({ tab, icon: Icon, label }) => {
          const isActive = tab === active;
          return (
            <li key={tab} className="flex-1">
              <button type="button" onClick={() => onChange(tab)} aria-current={isActive ? 'page' : undefined}
                className="m-press group flex min-h-[56px] w-full flex-col items-center justify-center gap-1 rounded-2xl">
                <span className="relative flex h-8 w-16 items-center justify-center">
                  {isActive && <motion.span layoutId="m-nav-pill" className="absolute inset-0 rounded-full bg-emerald-100" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />}
                  <Icon className={`relative h-[22px] w-[22px] ${isActive ? 'text-emerald-800' : 'text-slate-500 group-hover:text-slate-700'}`} strokeWidth={isActive ? 2.4 : 2} />
                </span>
                <span className={`text-[12px] leading-none ${isActive ? 'font-bold text-emerald-900' : 'font-medium text-slate-600'}`}>{label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Horizontal step indicator for the attendance flow. */
export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex items-center gap-1.5" aria-label={`Step ${Math.min(current + 1, steps.length)} of ${steps.length}`}>
      {steps.map((step, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={step} className="flex min-w-0 flex-1 flex-col gap-1.5" aria-current={active ? 'step' : undefined}>
            <span className={`h-1.5 rounded-full transition-colors duration-300 ${done ? 'bg-emerald-300' : active ? 'bg-white' : 'bg-white/25'}`} />
            <span className={`truncate text-[11px] font-semibold ${active ? 'text-white' : done ? 'text-emerald-100' : 'text-emerald-100/60'}`}>{step}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Simple line-art illustration for empty states (no external images). */
export function EmptyIllustration({ kind }: { kind: 'payslip' | 'leave' | 'bell' }) {
  return (
    <svg width="120" height="96" viewBox="0 0 120 96" aria-hidden="true">
      <ellipse cx="60" cy="88" rx="44" ry="6" fill="#dbe7e3" />
      <rect x="30" y="10" width="60" height="72" rx="10" fill="#fff" stroke="#9fc9bb" strokeWidth="2" />
      {kind === 'payslip' && <>
        <rect x="40" y="22" width="26" height="6" rx="3" fill="#a7f3d0" />
        <rect x="40" y="36" width="40" height="4" rx="2" fill="#dbe7e3" />
        <rect x="40" y="46" width="34" height="4" rx="2" fill="#dbe7e3" />
        <rect x="40" y="56" width="40" height="4" rx="2" fill="#dbe7e3" />
        <rect x="40" y="68" width="22" height="6" rx="3" fill="#34d399" />
      </>}
      {kind === 'leave' && <>
        <rect x="30" y="10" width="60" height="16" rx="8" fill="#a7f3d0" />
        {[0, 1, 2].map(row => [0, 1, 2, 3].map(col => (
          <rect key={`${row}-${col}`} x={38 + col * 12} y={34 + row * 14} width="8" height="8" rx="2" fill={row === 1 && col === 2 ? '#34d399' : '#dbe7e3'} />
        )))}
      </>}
      {kind === 'bell' && <path d="M60 28c-9 0-15 7-15 16v10l-5 7h40l-5-7V44c0-9-6-16-15-16Zm-5 36a5 5 0 0 0 10 0" fill="#a7f3d0" stroke="#34d399" strokeWidth="2" />}
    </svg>
  );
}

/** Animated success tick. */
export function SuccessCheck({ size = 88 }: { size?: number }) {
  return (
    <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 18 }}
      className="relative mx-auto flex items-center justify-center rounded-full bg-emerald-500 shadow-[0_12px_30px_-10px_rgba(4,120,87,0.8)]" style={{ width: size, height: size }}>
      <motion.span className="absolute inset-0 rounded-full border-4 border-emerald-300" initial={{ scale: 1, opacity: 0.8 }} animate={{ scale: 1.5, opacity: 0 }} transition={{ duration: 1.1, delay: 0.25, ease: 'easeOut' }} />
      <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <motion.path d="M5 12.5l4.5 4.5L19 7.5" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
          initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, delay: 0.15, ease: 'easeOut' }} />
      </svg>
    </motion.div>
  );
}

/** Bottom sheet anchored to the app shell (position: absolute, so it stays inside the phone-width column). */
export function BottomSheet({ open, onClose, titleId, title, subtitle, closeLabel = 'Close', backdropLabel, children }: {
  open: boolean; onClose: () => void; titleId: string; title: React.ReactNode; subtitle?: React.ReactNode; closeLabel?: string; backdropLabel: string; children: React.ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div key={titleId} className="absolute inset-0 z-50 flex flex-col justify-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <button type="button" aria-label={backdropLabel} className="absolute inset-0 bg-slate-950/50" onClick={onClose} />
          <motion.div role="dialog" aria-modal="true" aria-labelledby={titleId}
            initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', stiffness: 380, damping: 38 }}
            className="relative max-h-[92%] overflow-y-auto rounded-t-[28px] bg-white px-5 pt-2 shadow-[0_-20px_40px_-20px_rgba(2,20,18,0.6)]"
            style={{ paddingBottom: 'calc(20px + env(safe-area-inset-bottom, 0px))' }}>
            <div className="mx-auto mb-3 mt-1 h-1.5 w-10 rounded-full bg-slate-300" aria-hidden="true" />
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 id={titleId} className="text-[22px] font-bold text-slate-900">{title}</h2>
                {subtitle && <p className="text-[13px] text-slate-600">{subtitle}</p>}
              </div>
              <button type="button" onClick={onClose} aria-label={closeLabel} className="m-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * Payslip detail for the employee app: net pay hero, earnings and deductions, in English or Urdu.
 */
import React from 'react';
import type { Payslip } from '../../types';

const fmt = (value: number) => Math.round(value || 0).toLocaleString('en-PK');

export function PayslipView({ payslip, language, period }: { payslip: Payslip; language: 'en' | 'ur'; period: string }) {
  const ur = language === 'ur';
  const t = (en: string, urdu: string) => (ur ? urdu : en);

  const earnings: Array<{ label: string; value: number; extra?: boolean }> = [
    { label: t('Basic Salary', 'بنیادی تنخواہ'), value: payslip.basicEarnings },
    { label: t('House Rent', 'گھر کرایہ'), value: payslip.houseRentAllowance },
    { label: t('Medical', 'طبی الاؤنس'), value: payslip.medicalAllowance },
    ...(payslip.conveyanceAllowance > 0 ? [{ label: t('Conveyance', 'آمد و رفت الاؤنس'), value: payslip.conveyanceAllowance }] : []),
    ...(payslip.otherAllowances > 0 ? [{ label: t('Other Allowances', 'دیگر الاؤنسز'), value: payslip.otherAllowances }] : []),
    ...((payslip.bonusEarnings || 0) > 0 ? [{ label: t('Bonus', 'بونس'), value: payslip.bonusEarnings || 0, extra: true }] : []),
    ...((payslip.commissionEarnings || 0) > 0 ? [{ label: t('Commission', 'کمیشن'), value: payslip.commissionEarnings || 0, extra: true }] : []),
    ...((payslip.arrearsEarnings || 0) > 0 ? [{ label: t('Arrears', 'بقایا جات'), value: payslip.arrearsEarnings || 0, extra: true }] : []),
    ...((payslip.reimbursements || 0) > 0 ? [{ label: t('Reimbursements', 'واپسی ادائیگیاں'), value: payslip.reimbursements || 0, extra: true }] : []),
    ...(payslip.overtimePay > 0 ? [{ label: t('Overtime', 'اوور ٹائم'), value: payslip.overtimePay, extra: true }] : []),
  ];
  const deductions: Array<{ label: string; value: number }> = [
    { label: t('FBR Tax', 'ایف بی آر ٹیکس'), value: payslip.incomeTaxDeduction },
    { label: t('EOBI', 'ای او بی آئی'), value: payslip.eobiEmployeeDeduction },
    ...([
      [t('Provident Fund', 'پراویڈنٹ فنڈ'), payslip.providentFundDeduction],
      [t('Loan Recovery', 'قرض کی قسط'), payslip.loanRepaymentDeduction],
      [t('Absence Deduction', 'غیر حاضری کٹوتی'), payslip.unpaidLeaveDeduction],
      [t('Other Deductions', 'دیگر کٹوتیاں'), payslip.otherAdjustmentsDeduction || 0],
    ] as const).filter(([, amount]) => amount > 0).map(([label, value]) => ({ label, value })),
  ];

  const Row = ({ label, value, sign, tone }: { label: string; value: number; sign: string; tone: string }) => (
    <li className="flex min-h-[44px] items-center justify-between gap-3 border-b border-slate-100 py-2 last:border-b-0">
      <span className={`text-[15px] text-slate-700 ${ur ? 'm-urdu' : ''}`}>{label}</span>
      <span dir="ltr" className={`m-num text-[15px] font-semibold ${tone}`}>{sign}{fmt(value)}</span>
    </li>
  );

  return (
    <div dir={ur ? 'rtl' : undefined} className="space-y-3">
      {/* Net pay hero */}
      <section className="m-card relative overflow-hidden p-5" aria-label={t('Net take-home pay', 'قابلِ ادائیگی تنخواہ')}>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_70%_at_100%_0%,rgba(167,243,208,0.55)_0%,rgba(167,243,208,0)_70%)] rtl:bg-[radial-gradient(90%_70%_at_0%_0%,rgba(167,243,208,0.55)_0%,rgba(167,243,208,0)_70%)]" />
        <div className="relative">
          <p className={`text-[13px] font-semibold text-slate-600 ${ur ? 'm-urdu' : 'uppercase tracking-wide'}`}>{t('Net Take-Home', 'قابلِ ادائیگی تنخواہ')}</p>
          <p dir="ltr" className={`m-num mt-1 text-[34px] font-extrabold leading-none tracking-tight text-emerald-800 ${ur ? 'text-right' : ''}`}>
            <span className="me-1 align-top text-[15px] font-bold text-emerald-700">PKR</span>{fmt(payslip.netSalary)}
          </p>
          <p className="m-latin mt-2 text-[13px] text-slate-600"><span dir="ltr">{period}</span> · <span dir="ltr">{payslip.designationTitle || payslip.employeeCode}</span></p>
          <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
            {[
              [t('Present', 'حاضر'), payslip.daysPresent],
              [t('Leave', 'چھٹی'), payslip.daysLeave],
              [t('Absent', 'غیر حاضر'), payslip.daysAbsent],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-2xl bg-slate-50 px-2 py-2 ring-1 ring-inset ring-slate-100">
                <dt className={`text-[12px] text-slate-600 ${ur ? 'm-urdu' : ''}`}>{label}</dt>
                <dd className="m-num text-[17px] font-bold text-slate-900">{value ?? 0}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="m-card px-4 pb-2 pt-4">
        <div className="flex items-baseline justify-between">
          <h3 className={`text-[15px] font-bold text-slate-900 ${ur ? 'm-urdu' : ''}`}>{t('Earnings', 'آمدنی')}</h3>
          <span className="m-latin text-[12px] font-semibold text-slate-500">PKR</span>
        </div>
        <ul className="mt-1">
          {earnings.map(item => <Row key={item.label} label={item.label} value={item.value} sign={item.extra ? '+' : ''} tone={item.extra ? 'text-emerald-700' : 'text-slate-900'} />)}
        </ul>
      </section>

      <section className="m-card px-4 pb-2 pt-4">
        <div className="flex items-baseline justify-between">
          <h3 className={`text-[15px] font-bold text-slate-900 ${ur ? 'm-urdu' : ''}`}>{t('Deductions', 'کٹوتیاں')}</h3>
          <span className="m-latin text-[12px] font-semibold text-slate-500">PKR</span>
        </div>
        <ul className="mt-1">
          {deductions.map(item => <Row key={item.label} label={item.label} value={item.value} sign="-" tone="text-rose-700" />)}
        </ul>
      </section>
    </div>
  );
}

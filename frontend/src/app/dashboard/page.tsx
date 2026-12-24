import { redirect } from 'next/navigation';
import {
  Building2,
  LayoutGrid,
  Users,
  FileSignature,
  BriefcaseBusiness,
} from 'lucide-react';
import { Brand } from '@/components/brand';
import { backend, currentUser } from '@/lib/backend';
import { Companies, type Company } from './companies';
import { Logout } from './logout';

export const metadata = { title: 'Pregled' };
type Stats = {
  aktivne: number;
  naNuli: number;
  aktivniRadnici: number;
  ugovoriMjesec: number;
};

export default async function Dashboard() {
  const user = await currentUser();
  if (!user) redirect('/prijava');
  const [stats, { firme }] = await Promise.all([
    backend<Stats>('dashboard-stats'),
    backend<{ firme: Company[] }>('firme'),
  ]);
  const cards = [
    {
      label: 'Aktivne firme',
      value: stats.aktivne,
      Icon: Building2,
      color: 'bg-blue-50 text-blue-700',
    },
    {
      label: 'Firme na nuli',
      value: stats.naNuli,
      Icon: BriefcaseBusiness,
      color: 'bg-amber-50 text-amber-700',
    },
    {
      label: 'Aktivni radnici',
      value: stats.aktivniRadnici,
      Icon: Users,
      color: 'bg-emerald-50 text-emerald-700',
    },
    {
      label: 'Novi ugovori ovog mjeseca',
      value: stats.ugovoriMjesec,
      Icon: FileSignature,
      color: 'bg-violet-50 text-violet-700',
    },
  ];
  return (
    <div className="min-h-svh bg-[#f5f7fc] lg:grid lg:grid-cols-[280px_1fr]">
      <aside className="no-print flex items-center justify-between gap-3 border-b bg-white px-4 py-5 lg:sticky lg:top-0 lg:h-svh lg:flex-col lg:items-stretch lg:justify-start lg:border-r lg:p-6">
        <Brand />
        <nav
          className="mt-10 hidden flex-col gap-2 text-sm font-medium lg:flex"
          aria-label="Radni prostor"
          data-sidebar
        >
          <a
            className="flex items-center gap-3 rounded-xl p-3 hover:bg-accent"
            href="#pregled"
          >
            <LayoutGrid size={18} />
            Pregled
          </a>
          <a
            className="flex items-center gap-3 rounded-xl p-3 hover:bg-accent"
            href="#firme"
          >
            <Building2 size={18} />
            Firme
          </a>
        </nav>
        <div className="lg:mt-auto">
          <Logout />
        </div>
      </aside>
      <main
        className="mx-auto w-full min-w-0 max-w-[1460px] px-4 py-7 sm:p-9 xl:p-12"
        id="pregled"
      >
        <div className="mb-7 flex items-center justify-between gap-3">
          <div>
            <p className="mb-1 text-sm text-muted-foreground">
              Dobro došli, {user.ime || user.username}
            </p>
            <h1 className="text-3xl sm:text-4xl">Pregled poslovanja</h1>
          </div>
          <span className="hidden rounded-lg border bg-white px-3 py-2 text-xs text-muted-foreground sm:block">
            Lokalna verzija
          </span>
        </div>
        <section
          aria-label="Statistika"
          className="mb-7 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-5"
        >
          {cards.map(({ label, value, Icon, color }) => (
            <article
              key={label}
              className="flex flex-col rounded-2xl border bg-white p-4 sm:p-5"
            >
              <div className="mb-2 flex grow items-start justify-between gap-2 text-sm font-medium text-slate-600">
                {label}
                <span className={'hidden rounded-xl p-2 sm:block ' + color}>
                  <Icon size={18} />
                </span>
              </div>
              <strong className="font-display text-3xl font-extrabold tabular-nums">
                {value}
              </strong>
            </article>
          ))}
        </section>
        <Companies
          rows={firme.map(({ id, naziv, pib, grad, status }) => ({
            id,
            naziv,
            pib,
            grad,
            status,
          }))}
        />
      </main>
    </div>
  );
}

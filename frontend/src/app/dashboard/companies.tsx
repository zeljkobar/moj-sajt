'use client';
import { useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type Company = {
  id: number;
  naziv: string;
  pib: string;
  grad: string | null;
  status: string;
};
const size = 10;
const normalize = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'dj');

export function Companies({ rows }: { rows: Company[] }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(0);
  const term = normalize(query.trim());
  const filtered = rows.filter(
    row =>
      (!status || row.status === status) &&
      normalize([row.naziv, row.pib, row.grad].join(' ')).includes(term)
  );
  const start = page * size;
  return (
    <section id="firme" className="scroll-mt-6 rounded-2xl border bg-white">
      <header className="flex flex-wrap items-center gap-3 p-5">
        <h2 className="mr-auto text-xl">
          Firme{' '}
          <span
            className="ml-1 text-sm font-medium text-muted-foreground"
            aria-live="polite"
          >
            ({filtered.length})
          </span>
        </h2>
        <div className="no-print relative order-last w-full sm:order-none sm:max-w-72">
          <Search
            className="absolute top-3 left-3 text-muted-foreground"
            size={16}
          />
          <Input
            type="search"
            className="h-10 rounded-lg pl-9 shadow-none"
            placeholder="Naziv, PIB ili grad"
            aria-label="Pretraži firme"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </div>
        <select
          className="no-print h-10 rounded-lg border bg-white px-3 text-sm"
          aria-label="Status firme"
          value={status}
          onChange={e => {
            setStatus(e.target.value);
            setPage(0);
          }}
        >
          <option value="">Svi statusi</option>
          <option value="aktivan">Aktivne</option>
          <option value="nula">Na nuli</option>
        </select>
      </header>
      <table className="w-full text-left text-sm">
        <thead className="border-y bg-slate-50 text-xs text-muted-foreground">
          <tr>
            <th className="p-4 sm:pl-6">Naziv firme</th>
            <th className="hidden p-4 sm:table-cell">PIB</th>
            <th className="hidden p-4 md:table-cell">Grad</th>
            <th className="p-4">Status</th>
          </tr>
        </thead>
        <tbody>
          {filtered.slice(start, start + size).map(row => (
            <tr key={row.id} className="border-b">
              <td className="max-w-48 p-4 font-semibold wrap-anywhere sm:pl-6">
                {row.naziv}
                <span className="mt-1 block text-xs font-normal text-muted-foreground sm:hidden">
                  {row.pib}
                </span>
              </td>
              <td className="hidden p-4 tabular-nums sm:table-cell">
                {row.pib}
              </td>
              <td className="hidden p-4 md:table-cell">{row.grad || '—'}</td>
              <td className="p-4">
                <span
                  className={
                    'rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap ' +
                    (row.status === 'aktivan'
                      ? 'bg-emerald-50 text-emerald-800'
                      : 'bg-slate-100 text-slate-600')
                  }
                >
                  {row.status === 'aktivan'
                    ? 'Aktivna'
                    : row.status === 'nula'
                      ? 'Na nuli'
                      : row.status}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {filtered.length === 0 ? (
        <p className="p-8 text-center text-sm text-muted-foreground">
          {rows.length
            ? 'Nema firmi koje odgovaraju pretrazi.'
            : 'Na ovom nalogu još nema firmi.'}
        </p>
      ) : (
        <footer className="flex items-center gap-2 p-4">
          <span className="mr-auto text-sm text-muted-foreground">
            {start + 1}–{Math.min(start + size, filtered.length)} od{' '}
            {filtered.length}
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Prethodna stranica"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Sljedeća stranica"
            disabled={start + size >= filtered.length}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </footer>
      )}
    </section>
  );
}

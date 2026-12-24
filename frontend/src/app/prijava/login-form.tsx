'use client';
import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Eye,
  EyeOff,
  LockKeyhole,
  LoaderCircle,
  UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function LoginForm() {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(data)),
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json();
      if (response.ok && body.success) {
        window.location.replace('/dashboard');
        return;
      }
      setError(
        response.status === 429
          ? 'Previše pokušaja. Sačekajte nekoliko minuta.'
          : body.errors?.[0]?.message ||
              body.message ||
              'Prijava nije uspjela. Pokušajte ponovo.'
      );
    } catch {
      setError('Veza sa serverom nije dostupna. Pokušajte ponovo.');
    }
    setBusy(false);
  }
  const icon =
    'absolute left-4 top-1/2 -translate-y-1/2 text-slate-700 pointer-events-none';
  return (
    <form onSubmit={login} method="post" className="mt-9 grid gap-7">
      <div className="grid gap-2.5">
        <Label className="text-base font-bold xl:text-lg" htmlFor="username">
          Korisničko ime
        </Label>
        <div className="relative">
          <UserRound className={icon} size={23} />
          <Input
            className="h-[clamp(3.25rem,4.45vw,4rem)] rounded-[10px] border-[#c6cfdd] pl-12 shadow-none"
            id="username"
            name="username"
            autoComplete="username"
            required
            minLength={3}
          />
        </div>
      </div>
      <div className="grid gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-base font-bold xl:text-lg" htmlFor="password">
            Lozinka
          </Label>
          <button
            type="button"
            popoverTarget="reset-info"
            className="text-sm font-semibold text-[#103eee] xl:text-base hover:underline"
          >
            Zaboravljena lozinka?
          </button>
        </div>
        <div
          id="reset-info"
          popover="auto"
          className="m-auto max-w-[min(90vw,360px)] rounded-2xl border bg-white p-6 text-sm leading-6 text-slate-800 shadow-xl backdrop:bg-slate-950/30"
        >
          <p>
            U lokalnoj verziji je slanje mejlova isključeno. Za pomoć oko
            lozinke obratite se administratoru.
          </p>
          <Button
            type="button"
            popoverTarget="reset-info"
            popoverTargetAction="hide"
            className="mt-4"
          >
            Zatvori
          </Button>
        </div>
        <div className="relative">
          <LockKeyhole className={icon} size={23} />
          <Input
            className="h-[clamp(3.25rem,4.45vw,4rem)] rounded-[10px] border-[#c6cfdd] px-12 shadow-none"
            id="password"
            name="password"
            type={visible ? 'text' : 'password'}
            autoComplete="current-password"
            required
            minLength={6}
          />
          <Button
            className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground"
            size="icon"
            type="button"
            variant="ghost"
            onClick={() => setVisible(!visible)}
            aria-label={visible ? 'Sakrij lozinku' : 'Prikaži lozinku'}
          >
            {visible ? (
              <EyeOff className="size-[21px]" />
            ) : (
              <Eye className="size-[21px]" />
            )}
          </Button>
        </div>
      </div>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        disabled={busy}
        className="mt-1 h-[clamp(3.4rem,4.6vw,4.2rem)] rounded-[10px] bg-[#0734ec] text-lg font-bold shadow-sm xl:text-xl hover:bg-[#0028cb]"
      >
        {busy ? (
          <>
            <LoaderCircle className="animate-spin" />
            Prijavljivanje…
          </>
        ) : (
          <>
            Prijavi se <ArrowRight className="size-6" />
          </>
        )}
      </Button>
    </form>
  );
}

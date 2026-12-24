import { redirect } from 'next/navigation';
import { Brand } from '@/components/brand';
import { currentUser } from '@/lib/backend';
import { LoginForm } from './login-form';
import { BusinessPreview } from './business-preview';

export const metadata = { title: 'Prijava' };

export default async function LoginPage() {
  if (await currentUser()) redirect('/dashboard');
  return (
    <main className="grid min-h-svh bg-white text-[#050f29] lg:grid-cols-[53%_47%]">
      <section className="grid place-items-center px-6 py-12 sm:px-12 lg:col-start-2 lg:row-start-1 lg:px-[12%]">
        <div className="w-full max-w-[488px]">
          <Brand large />
          <h1 className="mt-10 font-sans text-[clamp(2.15rem,3.6vw,3.3rem)] leading-[1.1] font-extrabold tracking-[-0.035em]">
            Dobro došli
          </h1>
          <LoginForm />
        </div>
      </section>
      <BusinessPreview />
    </main>
  );
}

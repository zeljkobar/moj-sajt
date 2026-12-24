import Image from 'next/image';
import icon from '@/app/icon.png';

export function Brand({ large = false }: { large?: boolean }) {
  return (
    <div
      className={
        large
          ? 'flex items-center gap-[.42em] font-sans text-[clamp(1.42rem,2.8vw,2.5rem)] font-extrabold tracking-[-.04em] whitespace-nowrap'
          : 'flex items-center gap-2.5 font-display text-xl font-extrabold tracking-[-0.055em]'
      }
    >
      <Image
        src={icon}
        width={large ? 64 : 36}
        height={large ? 64 : 36}
        className={large ? 'size-[1.75em]' : undefined}
        alt=""
        priority
        unoptimized
      />
      Summa Summarum
    </div>
  );
}

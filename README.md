# Summa Summarum

Razvojna grana `nextjs-redizajn` koristi Next.js za korisnički interfejs i Express za API. Stari HTML interfejs je na grani `main`. Ova verzija je za lokalni razvoj.

## Lokalni rad

U korijenu projekta pokrenite `npm run dev` i otvorite [prijavu](http://localhost:3001/prijava). Oba procesa se zaustavljaju sa Ctrl+C. Prijava koristi postojeći Summa Summarum nalog. Nakon prijave dostupni su pregled, pretraga, filtriranje firmi i odjava.

- `frontend/` koristi Next.js, React, TypeScript, Tailwind CSS i shadcn/ui. Zahtjevi na `/api` se prosljeđuju lokalnom Express serveru.
- `backend/` koristi Express na `127.0.0.1:3101`. Sesije su u memoriji i prestaju nakon ponovnog pokretanja. Slanje mejlova, automatski podsjetnici i IRMS uvoz su isključeni.
- `backend/.env` sadrži privatnu lokalnu konfiguraciju. Baza `summaweb_dev` sadrži stvarne podatke. Ne dodavati kopije baze, lozinke, logove ili snimke stvarnih podataka u Git.

## Nova instalacija

Koristite Node.js 24 i npm. Pokrenite `npm ci`, zatim `npm run setup`. Na novom računaru podesite zasebnu lokalnu MySQL bazu i korisnika prema `backend/.env.example`. Ako fajl `backend/.env` ne postoji, napravite ga prema primjeru, dodajte lokalnu lozinku baze i zasebnu slučajnu tajnu za sesije. Razvojna aplikacija koristi MySQL socket.

## Provjere

- `npm test` pokreće backend testove, ESLint i provjeru TypeScript tipova.
- `npm run build` priprema Next.js build bez objavljivanja.
- `npm run test:browser` nakon builda pokreće Chrome sa izmišljenim podacima. Za ovu provjeru portovi 3001 i 3101 moraju biti slobodni. Snimci se čuvaju u ignorisanom folderu `frontend/.next`.
- `npm run check:tracked-secrets` provjerava nazive datoteka u Gitu.

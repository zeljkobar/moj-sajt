// Dokument iz evidencije ne smije koristiti današnji datum ako otkaz nije učitan.
async function loadSavedTermination(otkazId, radnik, firma) {
  const response = await fetch(`/api/otkazi/${encodeURIComponent(otkazId)}`);
  const data = response.ok ? await response.json() : null;
  const otkaz = data?.otkaz;
  if (!data?.success || !otkaz?.datum_otkaza ||
      String(otkaz.id) !== String(otkazId) ||
      String(otkaz.radnik_id) !== String(radnik.id) ||
      String(otkaz.firma_id) !== String(firma.id) ||
      String(radnik.firma_id) !== String(firma.id) ||
      Number.isNaN(Date.parse(otkaz.datum_otkaza))) {
    throw new Error('Sačuvani otkaz nije dostupan za ovog radnika i firmu.');
  }
  return otkaz;
}

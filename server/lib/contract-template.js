'use strict';
// Onderaannemingsovereenkomst — CONCEPT template.
// STATUS: draft prepared for review by a Dutch lawyer (see docs/LEGAL_REVIEW.md). It is NOT a
// verified legal template. Until the setting `contract_template_approved` is true every
// contract and PDF carries a visible "CONCEPT" marking.
const { euro } = require('./money');

const TEMPLATE = { code: 'ONDERAANNEMING', version: '0.9-concept-2026-12' };

const yesNo = (b) => (b ? 'ja' : 'nee');
const who = (v) => ({ client: 'Opdrachtgever', contractor: 'Opdrachtnemer', shared: 'in overleg, zie omschrijving' }[v] || '—');
const party = (p) => [
  `${p.legalName || p.tradeName}${p.legalName && p.legalName !== p.tradeName ? ` (h.o.d.n. ${p.tradeName})` : ''}, ${p.legalForm}`,
  `KVK ${p.kvk}${p.btwId ? ` · btw-id ${p.btwId}` : ''}`,
  `${p.address}`,
  `vertegenwoordigd door ${p.representative?.name || '[naam bevoegd vertegenwoordiger]'}`,
].join('\n');

/** Returns [{ heading, text }] for the given contract content. */
function render(k) {
  const p = k.price, s = k.scope;
  const schedule = k.payment.schedule.map((x) => `• ${x.label || x.kind}: ${x.pct}% = ${euro(x.amount)} (${x.dueLabel || x.due || ''})`).join('\n');
  const sections = [
    { heading: 'Partijen', text: `1. Opdrachtgever (hoofdaannemer):\n${party(k.client)}\n\n2. Opdrachtnemer (onderaannemer):\n${party(k.contractor)}\n\nPartijen sluiten deze overeenkomst via het platform Davylen. Davylen is uitsluitend bemiddelaar en geen partij bij deze overeenkomst.` },
    { heading: 'Artikel 1 — Opdracht en object', text: `Ordernummer: ${k.jobNumber} · Overeenkomst: ${k.number}\nObject: ${s.title}\nAdres van het werk: ${k.site.street}, ${k.site.postcode} ${k.site.city}\nType gebouw: ${s.buildingType || '—'} · ${s.sector === 'residential' ? 'woning' : 'bedrijfsmatig'} · ${{ interior: 'binnen', exterior: 'buiten', both: 'binnen en buiten' }[s.locationType] || '—'}` },
    { heading: 'Artikel 2 — Omvang en omschrijving van het werk', text: `${s.description || ''}\n\nWandoppervlak: ${s.wallArea ?? '—'} m² · plafonds: ${s.ceilingArea ?? '—'} m²\nOndergronden: ${(s.surfaces || []).join(', ') || '—'}\nVoorbereiding: ${s.prepWork || '—'} · plamuren: ${yesNo(s.filler)} · schuren: ${yesNo(s.sanding)} · gronden: ${yesNo(s.primer)}\nAantal lagen: ${s.coats ?? '—'} · verf: ${s.paintType || '—'} · kleur: ${s.paintColor || '—'}\nSteigers: ${yesNo(s.scaffolding)} · hoogwerker: ${yesNo(s.lift)}\nMaterialen: ${who(s.materialsBy)} · materieel: ${who(s.equipmentBy)}\nKwalificatie-eisen: ${s.qualifications || '—'}` },
    { heading: 'Artikel 3 — Prijs', text: `Arbeid ${euro(p.labour)} · materialen ${euro(p.materials)} · transport ${euro(p.transport)} · materieelhuur ${euro(p.equipment)} · overige ${euro(p.extras)}\nTotaal excl. btw: ${euro(p.net)}\nBtw: ${p.reverseCharge ? 'verlegd (art. 12 lid 5 Wet OB / art. 24b Uitv.besl. OB) — de opdrachtgever draagt de btw af' : `${p.vatRate}% = ${euro(p.vat)}`}\nTotaal: ${euro(p.total)}\nDe prijs is door Opdrachtnemer zelfstandig bepaald.` },
    { heading: 'Artikel 4 — Platformcommissie', text: `Davylen brengt Opdrachtnemer een commissie van ${k.platformFee.pct}% over het bedrag excl. btw in rekening: ${euro(k.platformFee.net)} excl. btw (${euro(k.platformFee.gross)} incl. btw). De commissie wordt bij elke betaling via de betaalprovider ingehouden en is beide partijen vóór ondertekening getoond.` },
    { heading: 'Artikel 5 — Planning', text: `Aanvang: ${k.dates.start} · oplevering: ${k.dates.end} · geschatte inzet: ${k.dates.people} schilder(s).\nWijziging of verlenging van de planning is alleen mogelijk na schriftelijke instemming van beide partijen via het platform.` },
    { heading: 'Artikel 6 — Betaling', text: `${k.payment.terms || 'Betaling binnen de termijnen hieronder.'}\n${schedule}\nBetalingen lopen via de betaalprovider van Opdrachtnemer (Mollie). Een betaling geldt pas als voldaan na bevestiging door de betaalprovider.` },
    { heading: 'Artikel 7 — Zelfstandigheid van Opdrachtnemer', text: 'Opdrachtnemer voert het werk uit als zelfstandig ondernemer, voor eigen rekening en risico, met eigen materieel (tenzij anders vermeld) en bepaalt zelf de werkwijze, de inzet van personeel en de werktijden binnen de overeengekomen planning. Er is geen gezagsverhouding. Opdrachtnemer is vrij om opdrachten van anderen aan te nemen en een aanbod te weigeren. Opdrachtgever geeft uitsluitend aanwijzingen over het resultaat en over veiligheid en coördinatie op de bouwplaats.\nPartijen erkennen dat de feitelijke uitvoering bepalend is voor de kwalificatie (Wet DBA) en dat inschrijving in het Handelsregister of het sluiten van deze overeenkomst op zichzelf geen bewijs van zelfstandigheid is.' },
    { heading: 'Artikel 8 — Personeel, ketenaansprakelijkheid en Waadi', text: 'Opdrachtnemer voldoet aan zijn verplichtingen inzake loonheffingen, btw, arbeidsvoorwaarden (inclusief cao waar van toepassing), arbeidsomstandigheden en de Wet arbeid vreemdelingen. Opdrachtnemer stelt geen arbeidskrachten ter beschikking aan Opdrachtgever; deze overeenkomst betreft aanneming van werk. Indien sprake zou zijn van terbeschikkingstelling van arbeid, gelden de Waadi- en Wtta-verplichtingen (registratie/toelating) en zijn partijen verplicht dit vooraf te melden.\n[Juridisch te toetsen: toepassing ketenaansprakelijkheid (art. 34/35 Invorderingswet 1990), G-rekening en verklaringen betalingsgedrag.]' },
    { heading: 'Artikel 9 — Aansprakelijkheid en verzekering', text: 'Opdrachtnemer is verantwoordelijk voor het overeengekomen resultaat en aansprakelijk voor schade die door zijn tekortkoming ontstaat, met inachtneming van de wettelijke regels. Opdrachtnemer beschikt over een geldige bedrijfsaansprakelijkheidsverzekering (AVB). [Juridisch te toetsen: beperking van aansprakelijkheid en verhouding tot de hoofdaannemingsovereenkomst.]' },
    { heading: 'Artikel 10 — Oplevering en keuring', text: 'Opdrachtnemer meldt de oplevering via het platform met foto’s. Opdrachtgever keurt het werk binnen 5 werkdagen met de digitale checklist en keurt goed of vraagt gemotiveerd herstel. Kleine gebreken die het gebruik niet belemmeren zijn geen grond om goedkeuring te weigeren; zij worden in het opleveringsrapport vastgelegd. Na goedkeuring wordt het opleveringsrapport onveranderlijk vastgelegd.' },
    { heading: 'Artikel 11 — Garantie', text: `Garantietermijn: ${k.warranty.months} maanden na goedkeuring. ${k.warranty.terms || ''}\nGarantieclaims worden via het platform ingediend.` },
    { heading: 'Artikel 12 — Meerwerk en minderwerk', text: 'Meerwerk wordt alleen uitgevoerd na schriftelijke instemming van beide partijen via het platform, met vermelding van prijs, btw en eventuele extra dagen. Elk akkoord leidt tot een nieuwe, onveranderlijke versie van deze overeenkomst.' + (k.changeOrders?.length ? `\nOvereengekomen meerwerk:\n${k.changeOrders.map((c) => `• ${c.description}: ${euro(c.net)} excl. btw, +${c.extraDays} dag(en)`).join('\n')}` : '') },
    { heading: 'Artikel 13 — Annulering', text: 'Vóór aanvang kunnen partijen de overeenkomst in onderling overleg beëindigen; een eventuele terugbetaling wordt daarbij vastgelegd. Zonder overeenstemming geldt de geschillenregeling. Zie het Annuleringsbeleid van Davylen (concept).' },
    { heading: 'Artikel 14 — Geschillen', text: 'Partijen proberen geschillen eerst via de geschillenregeling van het platform op te lossen. Davylen kan een voorstel doen maar beslist niet bindend en verplaatst geen gelden zonder grondslag in deze overeenkomst en zonder bevestiging door de betaalprovider. Op deze overeenkomst is Nederlands recht van toepassing; bevoegd is de rechter in het arrondissement van de vestigingsplaats van Opdrachtnemer. [Juridisch te toetsen: arbitrage (bijv. Raad van Arbitrage voor de Bouw).]' },
    { heading: 'Ondertekening', text: 'Deze overeenkomst wordt elektronisch aanvaard door beide partijen via het platform. Van elke versie wordt een SHA-256-hash vastgelegd; ondertekening geldt voor de versie met die hash.' },
  ];
  if (k.amendments?.length) sections.push({ heading: 'Wijzigingen', text: k.amendments.map((a) => `• ${a.at}: ${a.text}`).join('\n') });
  return sections;
}

module.exports = { TEMPLATE, render };

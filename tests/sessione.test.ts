// Misura del tasso «per sessione» e intervallo misurato (METODO §13).
import { describe, expect, it } from 'vitest';
import { configPredefinita, R_FREQ_PREDEFINITI, R_UTENTI_PREDEFINITI, SIGMA_LOGIT_MINIMA_INTERVALLO, stima, type Config } from '../src/motore/modello';
import { Rng } from '../src/motore/rng';
import { genera, scenarioBase } from '../src/motore/sintetico';

const esempio = genera(scenarioBase(), new Rng(42));
const S = esempio.dati.righe.reduce((x, r) => x + r.sessioni, 0);
const base = (extra: Partial<Config> = {}): Config => ({ ...configPredefinita(), nSim: 2000, ...extra });
const perSessione = (valore: number, extra: Partial<Config> = {}): Config =>
  base({
    misura: 'sessione',
    tasso: { tipo: 'percentuale', valore, precisione: 'preciso', intervallo: { da: valore, a: valore } },
    rFreq: R_FREQ_PREDEFINITI.sessione,
    rUtenti: R_UTENTI_PREDEFINITI.sessione,
    ...extra,
  });

describe('tasso per sessione', () => {
  it("l'inversa p = q·r / (1 − q + q·r) riporta al tasso per sessione", () => {
    const daVisitatore = (p: number, r: number): number => p / (p + (1 - p) * r);
    const inversa = (q: number, r: number): number => (q * r) / (1 - q + q * r);
    for (const q of [0.05, 0.184, 0.5, 0.9]) {
      for (const r of [0.3, 0.63, 1, 1.4, 2.5]) expect(daVisitatore(inversa(q, r), r)).toBeCloseTo(q, 12);
    }
  });

  it('le sessioni totali sono osservate ÷ tasso, senza r_freq né rumore di Poisson', () => {
    const r = stima(esempio.dati, perSessione(0.4));
    // con un intervallo di ampiezza zero resta solo il margine minimo sul logit
    expect(r.metriche.sessioni.totale.p50 / (S / 0.4)).toBeCloseTo(1, 2);
    const ampiezza = (r.metriche.sessioni.totale.p97_5 - r.metriche.sessioni.totale.p2_5) / r.metriche.sessioni.totale.p50;
    // ±1,96 · 0,01 sul logit, per la quota non vista (60%): circa ±1,2% sul totale
    expect(ampiezza).toBeGreaterThan(0.015);
    expect(ampiezza).toBeLessThan(0.035);
  });

  it("r_freq non cambia sessioni, eventi chiave e transazioni; cambia gli utenti del periodo e, di poco, gli utenti-giorno", () => {
    const u = 5000;
    const a = stima(esempio.dati, perSessione(0.4, { rFreq: { mediana: 0.6, sigma: 0.3 }, utentiPeriodo: u }));
    const b = stima(esempio.dati, perSessione(0.4, { rFreq: { mediana: 1.4, sigma: 0.3 }, utentiPeriodo: u }));
    expect(a.metriche.sessioni.totale.p50).toBeCloseTo(b.metriche.sessioni.totale.p50, 6);
    // utenti-giorno: chi ritorna meno ha più utenti-giorno per sessione (u(λ·r)/u(λ)), di poco
    const ug = a.metriche.utentiGiorno.perso.p50 / b.metriche.utentiGiorno.perso.p50;
    expect(ug).toBeGreaterThan(1);
    expect(ug).toBeLessThan(1.1);
    expect(a.metriche.transazioni.totale.p50 / b.metriche.transazioni.totale.p50).toBeCloseTo(1, 1);
    // odds per visitatore = odds per sessione ÷ r: con r più basso mancano più utenti
    expect(a.utentiPeriodo!.perso.p50).toBeGreaterThan(b.utentiPeriodo!.perso.p50 * 2);
    expect(a.utentiPeriodo!.perso.p50 / (u * (0.6 / 0.4 / 0.6))).toBeCloseTo(1, 1);
    // la sensibilità non elenca effetti di r_freq sulle grandezze delle sessioni
    const rf = a.sensibilita.voci.find((v) => v.chiave === 'rFreq')!;
    expect(rf.basso.totali.sessioni).toBeCloseTo(rf.alto.totali.sessioni, 6);
    expect(a.scomposizione!.sessioni.frequenza).toBe(0);
  });

  it('chi ignora il banner è già compreso: la risposta sulla quota non cambia il risultato', () => {
    const a = stima(esempio.dati, perSessione(0.4));
    const b = stima(esempio.dati, perSessione(0.4, { ignora: { modo: 'escluso', quota: 0.3 } }));
    expect(b.metriche.sessioni.totale).toEqual(a.metriche.sessioni.totale);
  });
});

describe('utenti-giorno con la misura per sessione', async () => {
  const { utentiPerSessione, lambdaDaRapporto } = await import('../src/motore/modello');
  it('u(λ) = (1 − e^−λ)/λ e la sua inversa', () => {
    for (const l of [0.001, 0.05, 0.3, 1, 4]) expect(lambdaDaRapporto(utentiPerSessione(l))).toBeCloseTo(l, 6);
    expect(lambdaDaRapporto(1)).toBe(0);
    expect(utentiPerSessione(0)).toBe(1);
  });
});

describe('intervallo misurato', () => {
  it('è letto come intervallo al 95% attorno al tasso inserito, anche se asimmetrico', () => {
    const r = stima(esempio.dati, base({ misura: 'sessione', tasso: { tipo: 'percentuale', valore: 0.184, precisione: 'preciso', intervallo: { da: 0.179, a: 0.188 } } }));
    const t = r.parametri.tassoEffettivo;
    expect(t.p50).toBeCloseTo(0.184, 3);
    expect(t.p2_5).toBeCloseTo(0.179, 2);
    expect(t.p97_5).toBeCloseTo(0.188, 2);
    expect(r.metriche.sessioni.totale.p2_5 / (S / 0.188)).toBeCloseTo(1, 2);
    expect(r.metriche.sessioni.totale.p97_5 / (S / 0.179)).toBeCloseTo(1, 2);
  });

  it('ha un margine minimo: con due valori uguali l’incertezza non è zero', () => {
    const r = stima(esempio.dati, base({ tasso: { tipo: 'percentuale', valore: 0.5, precisione: 'preciso', intervallo: { da: 0.5, a: 0.5 } } }));
    const t = r.parametri.tassoEffettivo;
    expect(SIGMA_LOGIT_MINIMA_INTERVALLO).toBe(0.01);
    // logistica(±1,96 · 0,01) attorno a 0,5: circa ±0,49 punti
    expect(t.p97_5 - t.p2_5).toBeGreaterThan(0.008);
    expect(t.p97_5 - t.p2_5).toBeLessThan(0.012);
  });

  it('con la misura per visitatore stringe il tasso ma lascia l’incertezza di r_freq', () => {
    const preciso = stima(esempio.dati, base({ tasso: { tipo: 'percentuale', valore: 0.6, precisione: 'preciso' } }));
    const misurato = stima(esempio.dati, base({ tasso: { tipo: 'percentuale', valore: 0.6, precisione: 'preciso', intervallo: { da: 0.595, a: 0.605 } } }));
    const amp = (x: typeof preciso): number => (x.metriche.sessioni.totale.p97_5 - x.metriche.sessioni.totale.p2_5) / x.metriche.sessioni.totale.p50;
    expect(amp(misurato)).toBeLessThan(amp(preciso));
    expect(amp(misurato)).toBeGreaterThan(0.2);
  });
});

describe('interfaccia: tasso per sessione e intervallo misurato', async () => {
  const { codifica, decodifica } = await import('../src/strumento/collegamento');
  const { configurazione, erroreIntervallo, intervalloTasso, mancantiTasso, statoIniziale } = await import('../src/strumento/stato');
  const stato = () => Object.assign(statoIniziale(), { tasso: '18,4', precisione: 'intervallo' as const, tassoDa: '17,9', tassoA: '18.8', misura: 'sessione' as const });

  it('il link conserva misura, intervallo e valori con due decimali', () => {
    const s = stato();
    s.valori = { rFreq: 1, rConv: 0.09, rAov: null };
    const d = decodifica(codifica(s)) as Partial<ReturnType<typeof statoIniziale>>;
    for (const k of ['tasso', 'precisione', 'tassoDa', 'tassoA', 'misura', 'valori'] as const) expect(d[k], k).toEqual(s[k]);
  });

  it('controlla l’intervallo: valori, ordine, tasso dentro', () => {
    expect(erroreIntervallo(stato())).toBe('');
    expect(intervalloTasso(stato())).toEqual({ da: 0.179, a: 0.188 });
    expect(erroreIntervallo(Object.assign(stato(), { tassoDa: '120' }))).toBe('valori');
    expect(erroreIntervallo(Object.assign(stato(), { tassoDa: '19', tassoA: '18' }))).toBe('ordine');
    expect(erroreIntervallo(Object.assign(stato(), { tasso: '20' }))).toBe('fuori');
    expect(mancantiTasso(Object.assign(stato(), { tassoA: '' }))).toContain('intervallo');
  });

  it('con «Per sessione» la domanda su chi ignora il banner non serve e il motore riceve «già compreso»', () => {
    const s = stato();
    expect(mancantiTasso(s)).toEqual([]);
    const cfg = configurazione(Object.assign(s, { ignora: 'escluso' as const, quotaIgnora: '30' }));
    expect(cfg.misura).toBe('sessione');
    expect(cfg.ignora.modo).toBe('incluso');
    expect(cfg.tasso).toEqual({ tipo: 'percentuale', valore: 0.184, precisione: 'preciso', intervallo: { da: 0.179, a: 0.188 } });
    expect(cfg.rFreq).toEqual(R_FREQ_PREDEFINITI.sessione);
  });
});

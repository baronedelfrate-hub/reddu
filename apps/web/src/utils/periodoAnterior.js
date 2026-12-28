// Período imediatamente anterior, com o mesmo número de dias do período
// selecionado (datas no formato AAAA-MM-DD). Ex.: 01/12 a 28/12 (28 dias)
// -> 03/11 a 30/11.
const DIA_MS = 24 * 60 * 60 * 1000;

const paraUTC = (iso) => {
  const [a, m, d] = iso.split('-').map(Number);
  return Date.UTC(a, m - 1, d);
};
const paraISO = (ms) => new Date(ms).toISOString().slice(0, 10);

export function periodoAnterior(dataInicio, dataFim) {
  const ini = paraUTC(dataInicio);
  const fim = paraUTC(dataFim);
  const dias = Math.max(1, Math.round((fim - ini) / DIA_MS) + 1);
  return {
    dataInicio: paraISO(ini - dias * DIA_MS),
    dataFim: paraISO(ini - DIA_MS),
    dias,
  };
}

export function formatarDataCurta(iso) {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
}

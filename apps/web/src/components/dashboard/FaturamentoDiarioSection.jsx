import React, { useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { periodoAnterior, formatarDataCurta } from '@/utils/periodoAnterior';

const fmtBRL = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const fmtBRLCurto = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(v || 0);
const DIA_MS = 24 * 60 * 60 * 1000;
const somarDia = (iso, n) => {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d) + n * DIA_MS).toISOString().slice(0, 10);
};

// Um ponto por dia do período; o período anterior entra alinhado pelo número
// do dia (1º dia com 1º dia). A soma dos dias é o Faturamento do período.
function montarSerie(filters, fin, acumulado) {
  const ant = periodoAnterior(filters.dataInicio, filters.dataFim);
  let somaAtual = 0;
  let somaAnterior = 0;
  const pontos = [];
  for (let i = 0; i < ant.dias; i += 1) {
    const dia = somarDia(filters.dataInicio, i);
    const diaAnt = somarDia(ant.dataInicio, i);
    const vAtual = fin.atual.fatPorDia[dia] || 0;
    const vAnt = fin.anterior ? (fin.anterior.fatPorDia[diaAnt] || 0) : null;
    somaAtual += vAtual;
    somaAnterior += vAnt || 0;
    pontos.push({
      dia, diaAnt,
      rotulo: formatarDataCurta(dia),
      atual: acumulado ? somaAtual : vAtual,
      anterior: vAnt == null ? null : (acumulado ? somaAnterior : vAnt),
    });
  }
  return { pontos, ant };
}

function Dica({ active, payload }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-lg px-3 py-2 text-sm">
      <p className="font-extrabold text-gray-900">{formatarDataCurta(p.dia)} <span className="font-semibold text-gray-500">(atual)</span></p>
      <p className="font-bold text-green-700">{fmtBRL(p.atual)}</p>
      {p.anterior != null && (
        <>
          <p className="mt-1 font-extrabold text-gray-900">{formatarDataCurta(p.diaAnt)} <span className="font-semibold text-gray-500">(anterior)</span></p>
          <p className="font-bold text-slate-500">{fmtBRL(p.anterior)}</p>
        </>
      )}
    </div>
  );
}

export default function FaturamentoDiarioSection({ filters, fin, carregando }) {
  const [acumulado, setAcumulado] = useState(false);
  const serie = useMemo(() => (fin ? montarSerie(filters, fin, acumulado) : null), [filters, fin, acumulado]);
  const totalDias = serie ? serie.pontos[serie.pontos.length - 1] : null;

  const botao = (ativo) => `px-3 py-1.5 text-xs font-extrabold rounded-full transition-colors ${ativo ? 'bg-green-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`;

  return (
    <section className="bg-white rounded-2xl border border-gray-200 border-t-4 border-t-green-700 shadow-sm p-5 space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-xl font-extrabold text-gray-900">Faturamento por dia</h2>
          <p className="text-xs text-gray-500">A soma dos dias é igual ao Faturamento do período.</p>
        </div>
        <div className="flex gap-2" role="group" aria-label="Tipo de gráfico">
          <button type="button" className={botao(!acumulado)} onClick={() => setAcumulado(false)}>Por dia</button>
          <button type="button" className={botao(acumulado)} onClick={() => setAcumulado(true)}>Acumulado</button>
        </div>
      </div>

      {carregando || !serie ? (
        <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-gray-300" /></div>
      ) : (
        <>
          <div className="flex items-center gap-5 text-xs font-bold text-gray-700 flex-wrap">
            <span className="flex items-center gap-2"><i className="inline-block w-6 h-1 rounded bg-green-700" /> {formatarDataCurta(filters.dataInicio)} – {formatarDataCurta(filters.dataFim)} (atual)</span>
            <span className="flex items-center gap-2"><i className="inline-block w-6 border-t-2 border-dashed border-slate-400" /> {formatarDataCurta(serie.ant.dataInicio)} – {formatarDataCurta(serie.ant.dataFim)} (anterior)</span>
          </div>
          <div className="h-64 sm:h-72" role="img" aria-label="Gráfico de linha do faturamento por dia">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={serie.pontos} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="#e5e7eb" vertical={false} />
                <XAxis dataKey="rotulo" tick={{ fontSize: 11, fill: '#6b7280' }} tickLine={false} axisLine={{ stroke: '#d1d5db' }} minTickGap={24} />
                <YAxis tick={{ fontSize: 11, fill: '#6b7280' }} tickLine={false} axisLine={false} width={64} tickFormatter={fmtBRLCurto} />
                <Tooltip content={<Dica />} />
                <Line type="linear" dataKey="anterior" stroke="#94a3b8" strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={{ r: 4 }} isAnimationActive={false} connectNulls />
                <Line type="linear" dataKey="atual" stroke="#15803d" strokeWidth={3} dot={serie.pontos.length <= 31 ? { r: 3, fill: '#15803d' } : false} activeDot={{ r: 5 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          {acumulado && totalDias && (
            <p className="text-sm font-bold text-gray-900">
              Total do período: <span className="text-green-700">{fmtBRL(totalDias.atual)}</span>
              {totalDias.anterior != null && <span className="text-gray-500 font-semibold"> · anterior: {fmtBRL(totalDias.anterior)}</span>}
            </p>
          )}
        </>
      )}
    </section>
  );
}

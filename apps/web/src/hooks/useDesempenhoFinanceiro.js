import { useEffect, useState } from 'react';
import { calcularFaturamentoPeriodo } from '@/utils/dashboardFaturamento';
import { periodoAnterior } from '@/utils/periodoAnterior';

// Faturamento do período selecionado e do período anterior (mesmo tamanho).
// Calculado uma vez e compartilhado pelos blocos do Dashboard.
export function useDesempenhoFinanceiro(empresaId, dataInicio, dataFim, refreshKey = 0) {
  const [fin, setFin] = useState(null); // { atual, anterior }
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState(null);

  useEffect(() => {
    if (!empresaId || !dataInicio || !dataFim) return undefined;
    let cancelado = false;
    (async () => {
      setCarregando(true);
      setErro(null);
      try {
        const periodo = periodoAnterior(dataInicio, dataFim);
        const [atual, anterior] = await Promise.all([
          calcularFaturamentoPeriodo(empresaId, dataInicio, dataFim),
          calcularFaturamentoPeriodo(empresaId, periodo.dataInicio, periodo.dataFim),
        ]);
        if (!cancelado) setFin({ atual, anterior });
      } catch (err) {
        console.error('Erro ao calcular desempenho do período:', err);
        if (!cancelado) { setErro(err.message || 'erro'); setFin(null); }
      } finally {
        if (!cancelado) setCarregando(false);
      }
    })();
    return () => { cancelado = true; };
  }, [empresaId, dataInicio, dataFim, refreshKey]);

  return { fin, carregando, erro };
}

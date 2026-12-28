import { supabase } from '@/lib/customSupabaseClient';

// Cálculo único do faturamento de um período (usado pelo bloco "Desempenho do
// período" e pelos Indicadores Financeiros). Mantém as regras de negócio já
// existentes: venda cancelada não conta; mercado Consignado só conta depois da
// baixa; mercado Venda Direta conta pelo reabastecimento líquido; eventos
// realizados contam pelo valor do contrato.
const diaSP = (valor) => new Date(valor).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const clamp = (dia, ini, fim) => (dia < ini ? ini : dia > fim ? fim : dia);

export async function calcularFaturamentoPeriodo(empresaId, dataInicio, dataFim) {
  // Mercados e seu modelo de negócio — pra saber quais vendas de MERCADO
  // já podem contar (Venda Direta, conta na hora) e quais precisam
  // esperar a baixa do Pedido Consignado antes de virar faturamento.
  const { data: locaisMercado } = await supabase
    .from('locais').select('id, nome, modelo_negocio').eq('empresa_id', empresaId).eq('tipo', 'Mercado');
  const modeloNegocioPorNome = {};
  (locaisMercado || []).forEach(l => { modeloNegocioPorNome[l.nome] = l.modelo_negocio; });

  // Reabastecimento líquido (bruto entregue menos dano) por mercado Venda
  // Direta — é isso que vale como faturamento pra esses mercados, não o
  // vendido. Mesma regra já aplicada nos relatórios de mercado.
  const idsVendaDireta = (locaisMercado || []).filter(l => l.modelo_negocio === 'venda_direta').map(l => l.id);
  const idParaNomeMercado = {};
  (locaisMercado || []).forEach(l => { idParaNomeMercado[l.id] = l.nome; });
  const precoOfMerc = (p) => Number(p?.preco_bandeja_mercado || p?.preco_bandeja || 0);
  const reabLiquidoPorNome = {};
  const reabPorDia = {}; // faturamento (líquido) de venda direta por dia
  const somaDia = (mapa, dia, v) => { const d = clamp(dia, dataInicio, dataFim); mapa[d] = (mapa[d] || 0) + v; };
  if (idsVendaDireta.length > 0) {
    const { data: movsReabDash } = await supabase
      .from('movimentacoes')
      .select('produto_id, quantidade, local_destino_id, data_movimentacao, produtos(preco_bandeja_mercado, preco_bandeja)')
      .eq('empresa_id', empresaId).eq('tipo', 'transferencia')
      .in('local_destino_id', idsVendaDireta)
      .gte('data_movimentacao', `${dataInicio}T00:00:00`)
      .lte('data_movimentacao', `${dataFim}T23:59:59`);
    (movsReabDash || []).forEach(m => {
      const nome = idParaNomeMercado[m.local_destino_id];
      const valorMov = Number(m.quantidade || 0) * precoOfMerc(m.produtos);
      reabLiquidoPorNome[nome] = (reabLiquidoPorNome[nome] || 0) + valorMov;
      somaDia(reabPorDia, diaSP(m.data_movimentacao), valorMov);
    });
    const { data: movsDanoDash } = await supabase
      .from('movimentacoes')
      .select('produto_id, quantidade, local_origem_id, data_movimentacao, produtos(preco_bandeja_mercado, preco_bandeja)')
      .eq('empresa_id', empresaId).in('tipo', ['devolucao', 'descarte']).eq('motivo_devolucao', 'danificado')
      .in('local_origem_id', idsVendaDireta)
      .gte('data_movimentacao', `${dataInicio}T00:00:00`)
      .lte('data_movimentacao', `${dataFim}T23:59:59`);
    (movsDanoDash || []).forEach(m => {
      const nome = idParaNomeMercado[m.local_origem_id];
      if (reabLiquidoPorNome[nome] != null) {
        const perda = Number(m.quantidade || 0) * precoOfMerc(m.produtos);
        reabLiquidoPorNome[nome] = Math.max(0, reabLiquidoPorNome[nome] - perda);
        somaDia(reabPorDia, diaSP(m.data_movimentacao), -perda);
      }
    });

    // Devolução comum (não-dano) também é perda — mesmo tratamento.
    const { data: locaisDevolucaoDash } = await supabase.from('locais').select('id, nome').eq('empresa_id', empresaId);
    const idsDevolucaoDash = (locaisDevolucaoDash || [])
      .filter(l => (l.nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes('estoque devolucao'))
      .map(l => l.id);
    if (idsDevolucaoDash.length > 0) {
      const { data: movsDevolucaoDash } = await supabase
        .from('movimentacoes')
        .select('produto_id, quantidade, local_origem_id, data_movimentacao, produtos(preco_bandeja_mercado, preco_bandeja)')
        .eq('empresa_id', empresaId).eq('tipo', 'transferencia')
        .in('local_origem_id', idsVendaDireta)
        .in('local_destino_id', idsDevolucaoDash)
        .gte('data_movimentacao', `${dataInicio}T00:00:00`)
        .lte('data_movimentacao', `${dataFim}T23:59:59`);
      (movsDevolucaoDash || []).forEach(m => {
        const nome = idParaNomeMercado[m.local_origem_id];
        if (reabLiquidoPorNome[nome] != null) {
          const perda = Number(m.quantidade || 0) * precoOfMerc(m.produtos);
          reabLiquidoPorNome[nome] = Math.max(0, reabLiquidoPorNome[nome] - perda);
          somaDia(reabPorDia, diaSP(m.data_movimentacao), -perda);
        }
      });
    }
  }
  const totalReabLiquidoVendaDireta = Object.values(reabLiquidoPorNome).reduce((s, v) => s + v, 0);

  // Eventos realizados também são faturamento — só conta quando o
  // evento já aconteceu de verdade (não orçamento nem confirmado
  // ainda), pelo valor total do contrato.
  const { data: eventosRealizados } = await supabase
    .from('eventos')
    .select('valor_total, data_evento')
    .eq('empresa_id', empresaId)
    .eq('status', 'realizado')
    .gte('data_evento', dataInicio)
    .lte('data_evento', dataFim);
  const totalEventosRealizados = (eventosRealizados || []).reduce((s, e) => s + Number(e.valor_total || 0), 0);

  // 1. Faturamento + ticket médio + vendas por canal + pendentes
  const { data: vendas } = await supabase
    .from('vendas')
    .select('total_final, canal_venda, cliente_referencia, status, financeiro_baixado, data_venda')
    .eq('empresa_id', empresaId)
    .gte('data_venda', `${dataInicio}T00:00:00`)
    .lte('data_venda', `${dataFim}T23:59:59`);

  const vendasArr = vendas || [];

  // Venda cancelada nunca conta como faturamento, em nenhum canal —
  // isso valia antes de qualquer regra de mercado.
  // Uma venda de MERCADO só conta no faturamento pelo "vendido" se for
  // Consignado (e já baixada) — Venda Direta não entra aqui, porque o
  // faturamento dela vem do reabastecimento (somado à parte, abaixo).
  // PDV/App continuam contando direto, sem essa regra.
  const vendaJaConta = (v) => {
    if (String(v.status || '').trim().toUpperCase() === 'CANCELADO') return false;
    if (v.canal_venda !== 'MERCADO') return true;
    const modelo = modeloNegocioPorNome[v.cliente_referencia];
    if (modelo === 'venda_direta') return false;
    return modelo !== 'consignado' || v.financeiro_baixado === true;
  };

  const vendasConfirmadas = vendasArr.filter(vendaJaConta);
  const totalVendasConfirmadas = vendasConfirmadas.reduce((s, v) => s + Number(v.total_final || 0), 0);
  const faturamento = totalVendasConfirmadas + totalReabLiquidoVendaDireta + totalEventosRealizados;
  // Ticket médio considera só vendas de verdade (PDV/App/Consignado) —
  // misturar com o valor de reabastecimento (que não tem "quantidade de
  // vendas" correspondente) distorceria a média.
  const ticketMedio = vendasConfirmadas.length > 0 ? totalVendasConfirmadas / vendasConfirmadas.length : 0;

  // Faturamento por dia — mesma regra do total, então a soma dos dias fecha
  // com o Faturamento. (A trava de "perda nunca passa do reabastecimento" é
  // por mercado; a diferença, se houver, entra no último dia com movimento.)
  const fatPorDia = {};
  vendasConfirmadas.forEach(v => somaDia(fatPorDia, diaSP(v.data_venda), Number(v.total_final || 0)));
  (eventosRealizados || []).forEach(e => somaDia(fatPorDia, String(e.data_evento).slice(0, 10), Number(e.valor_total || 0)));
  Object.entries(reabPorDia).forEach(([d, v]) => { fatPorDia[d] = (fatPorDia[d] || 0) + v; });
  const somaDias = Object.values(fatPorDia).reduce((a, b) => a + b, 0);
  const sobra = faturamento - somaDias;
  if (Math.abs(sobra) > 0.005) {
    const dias = Object.keys(fatPorDia).sort();
    const ultimo = dias.length ? dias[dias.length - 1] : dataFim;
    fatPorDia[ultimo] = (fatPorDia[ultimo] || 0) + sobra;
  }

  const porCanal = {};
  vendasConfirmadas.forEach(v => {
    const canal = v.canal_venda || 'OUTROS';
    if (!porCanal[canal]) porCanal[canal] = { qtd: 0, total: 0 };
    porCanal[canal].qtd++;
    porCanal[canal].total += Number(v.total_final || 0);
  });
  // Mercados Venda Direta não entram em vendasConfirmadas (o valor deles
  // vem do reabastecimento, calculado à parte) — soma aqui dentro do
  // canal MERCADO, senão a soma de "Vendas por Canal" fica menor que o
  // Faturamento total lá em cima, sem bater.
  if (totalReabLiquidoVendaDireta > 0) {
    if (!porCanal['MERCADO']) porCanal['MERCADO'] = { qtd: 0, total: 0 };
    porCanal['MERCADO'].total += totalReabLiquidoVendaDireta;
  }
  if (totalEventosRealizados > 0) {
    porCanal['EVENTOS'] = { qtd: (eventosRealizados || []).length, total: totalEventosRealizados };
  }

  // Top mercados (canal MERCADO) — Consignado usa o vendido já confirmado;
  // Venda Direta usa o reabastecimento líquido.
  const mercadoMap = {};
  vendasConfirmadas.filter(v => v.canal_venda === 'MERCADO').forEach(v => {
    const nome = v.cliente_referencia || 'Desconhecido';
    if (!mercadoMap[nome]) mercadoMap[nome] = { nome, total: 0, qtd: 0 };
    mercadoMap[nome].total += Number(v.total_final || 0);
    mercadoMap[nome].qtd++;
  });
  Object.entries(reabLiquidoPorNome).forEach(([nome, valor]) => {
    if (!mercadoMap[nome]) mercadoMap[nome] = { nome, total: 0, qtd: 0 };
    mercadoMap[nome].total += valor;
    mercadoMap[nome].vendaDireta = true;
  });
  const topMercados = Object.values(mercadoMap).sort((a, b) => b.total - a.total).slice(0, 5);

  return {
    faturamento, ticketMedio, porCanal, vendasArr, vendasConfirmadas, topMercados, fatPorDia,
    modeloNegocioPorNome, reabLiquidoPorNome, qtdVendasConfirmadas: vendasConfirmadas.length,
  };
}

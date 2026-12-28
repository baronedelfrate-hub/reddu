import { supabase } from '@/lib/customSupabaseClient';

// Cálculo único do faturamento de um período (usado pelo bloco "Desempenho do
// período" e pelos Indicadores Financeiros). Mantém as regras de negócio já
// existentes: venda cancelada não conta; mercado Consignado só conta depois da
// baixa; mercado Venda Direta conta pelo reabastecimento líquido; eventos
// realizados contam pelo valor do contrato.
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
  if (idsVendaDireta.length > 0) {
    const { data: movsReabDash } = await supabase
      .from('movimentacoes')
      .select('produto_id, quantidade, local_destino_id, produtos(preco_bandeja_mercado, preco_bandeja)')
      .eq('empresa_id', empresaId).eq('tipo', 'transferencia')
      .in('local_destino_id', idsVendaDireta)
      .gte('data_movimentacao', `${dataInicio}T00:00:00`)
      .lte('data_movimentacao', `${dataFim}T23:59:59`);
    (movsReabDash || []).forEach(m => {
      const nome = idParaNomeMercado[m.local_destino_id];
      reabLiquidoPorNome[nome] = (reabLiquidoPorNome[nome] || 0) + Number(m.quantidade || 0) * precoOfMerc(m.produtos);
    });
    const { data: movsDanoDash } = await supabase
      .from('movimentacoes')
      .select('produto_id, quantidade, local_origem_id, produtos(preco_bandeja_mercado, preco_bandeja)')
      .eq('empresa_id', empresaId).in('tipo', ['devolucao', 'descarte']).eq('motivo_devolucao', 'danificado')
      .in('local_origem_id', idsVendaDireta)
      .gte('data_movimentacao', `${dataInicio}T00:00:00`)
      .lte('data_movimentacao', `${dataFim}T23:59:59`);
    (movsDanoDash || []).forEach(m => {
      const nome = idParaNomeMercado[m.local_origem_id];
      if (reabLiquidoPorNome[nome] != null) {
        reabLiquidoPorNome[nome] = Math.max(0, reabLiquidoPorNome[nome] - Number(m.quantidade || 0) * precoOfMerc(m.produtos));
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
        .select('produto_id, quantidade, local_origem_id, produtos(preco_bandeja_mercado, preco_bandeja)')
        .eq('empresa_id', empresaId).eq('tipo', 'transferencia')
        .in('local_origem_id', idsVendaDireta)
        .in('local_destino_id', idsDevolucaoDash)
        .gte('data_movimentacao', `${dataInicio}T00:00:00`)
        .lte('data_movimentacao', `${dataFim}T23:59:59`);
      (movsDevolucaoDash || []).forEach(m => {
        const nome = idParaNomeMercado[m.local_origem_id];
        if (reabLiquidoPorNome[nome] != null) {
          reabLiquidoPorNome[nome] = Math.max(0, reabLiquidoPorNome[nome] - Number(m.quantidade || 0) * precoOfMerc(m.produtos));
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
    .select('valor_total')
    .eq('empresa_id', empresaId)
    .eq('status', 'realizado')
    .gte('data_evento', dataInicio)
    .lte('data_evento', dataFim);
  const totalEventosRealizados = (eventosRealizados || []).reduce((s, e) => s + Number(e.valor_total || 0), 0);

  // 1. Faturamento + ticket médio + vendas por canal + pendentes
  const { data: vendas } = await supabase
    .from('vendas')
    .select('total_final, canal_venda, cliente_referencia, status, financeiro_baixado')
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
    faturamento, ticketMedio, porCanal, vendasArr, vendasConfirmadas, topMercados,
    modeloNegocioPorNome, reabLiquidoPorNome, qtdVendasConfirmadas: vendasConfirmadas.length,
  };
}

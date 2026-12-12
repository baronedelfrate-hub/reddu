import { supabase } from '@/lib/customSupabaseClient';
import { validateNFcePayload } from '@/utils/validateNFcePayload';
import { avisarCnpjSemCadastro } from '@/utils/avisoCnpj';

export const fiscalService = {
  /**
   * Fetches configuracoes_fiscais record for the company.
   */
  async obterConfiguracoesEmpresa(empresaId) {
    if (!empresaId) throw new Error("empresaId é obrigatório");
    
    const { data, error } = await supabase
      .from('configuracoes_fiscais')
      .select('*')
      .eq('empresa_id', empresaId)
      .single();

    if (error && error.code !== 'PGRST116') {
      console.error('[fiscalService] Erro ao obter configurações:', error);
      throw error;
    }
    
    return data || null;
  },

  /**
   * Fetches the configured API URL from configuracoes_fiscais
   */
  async getConfiguredAPIUrl(empresaId) {
    const config = await this.obterConfiguracoesEmpresa(empresaId);
    if (!config || !config.url_api_focus) {
      throw new Error("URL da API não configurada nas configurações fiscais.");
    }
    return config.url_api_focus;
  },

  /**
   * Translates payment method to Focus NFe format
   */
  mapearFormaPagamento(forma) {
    const mapeamento = {
      'dinheiro': '01',
      'cheque': '02',
      'cartao_credito': '03',
      'cartao_debito': '04',
      'credito_loja': '05',
      'vale_alimentacao': '10',
      'vale_refeicao': '11',
      'vale_presente': '12',
      'vale_combustivel': '13',
      'boleto': '15',
      'pix': '17',
      'pagamento_instantaneo': '17',
      'transferencia': '17',
      'deposito': '17',
      'nao_informado': '99',
    };
    return mapeamento[forma?.toLowerCase()] || '99'; // 99 = Outros
  },

  /**
   * Completa os itens da venda com os dados fiscais do cadastro do produto (CFOP, NCM, GTIN, origem).
   * Vários fluxos (PDV de Pedidos Balcão, por exemplo) montam os itens só com produto, quantidade e preço;
   * sem isso a nota saía com o CFOP padrão (5101, fabricação própria) mesmo para revenda (5102).
   * O que está no cadastro do produto vale mais do que o que veio na venda.
   */
  async completarItensComCadastro(items, empresaId) {
    const ids = [...new Set((items || []).map((i) => i.produto_id).filter(Boolean))];
    if (ids.length === 0) return items;
    const { data, error } = await supabase
      .from('produtos')
      .select('id, nome, ncm, cfop_padrao, barcode, origem_produto')
      .eq('empresa_id', empresaId)
      .in('id', ids);
    if (error) throw new Error(`Não consegui ler o cadastro dos produtos para a nota: ${error.message}`);
    const porId = new Map((data || []).map((p) => [p.id, p]));
    return items.map((i) => {
      const p = porId.get(i.produto_id);
      if (!p) return i;
      return {
        ...i,
        produto_nome: i.produto_nome || p.nome,
        ncm: p.ncm || i.ncm,
        cfop_padrao: p.cfop_padrao || i.cfop_padrao,
        barcode: p.barcode || i.barcode,
        origem_produto: p.origem_produto ?? i.origem_produto,
      };
    });
  },

  /**
   * Builds the complete JSON payload matching homologated model exactly
   */
  construirPayloadNFCe(venda, configuracoes) {
    // Determine Regime Tributario
    let regimeEmitente = "1"; // Default to Simples
    if (configuracoes.regime_tributario === "Lucro Presumido") regimeEmitente = "2";
    if (configuracoes.regime_tributario === "Lucro Real") regimeEmitente = "3";

    // Handle items
    const itensFiltrados = venda.items.filter(i => i.tipo_item === 'NORMAL' || !i.tipo_item);
    
    // Pre-calculate total for proportional discount distribution
    const totalBrutoItens = itensFiltrados.reduce((acc, item) => {
      const qtde = parseFloat(item.quantidade) || 0;
      const precoUnit = parseFloat(item.preco || item.valor_unitario) || 0;
      return acc + Math.round(qtde * precoUnit * 100) / 100;
    }, 0);
    
    const descontoTotalDistribuir = parseFloat(venda.desconto || 0);
    let descontoDistribuido = 0;

    let valorTotalProdutos = 0;
    const itens = itensFiltrados.map((item, index) => {
      const qtde = parseFloat(item.quantidade) || 0;
      const precoUnit = parseFloat(item.preco || item.valor_unitario) || 0;
      const valorBrutoRaw = qtde * precoUnit;
      const valorBruto = Math.round(valorBrutoRaw * 100) / 100;
      valorTotalProdutos += valorBruto; // soma os já truncados
      
      // Distribute discount proportionally, last item gets the remainder
      let descontoItem = 0;
      if (descontoTotalDistribuir > 0 && totalBrutoItens > 0) {
        const isLastItem = index === itensFiltrados.length - 1;
        if (isLastItem) {
          descontoItem = Math.round((descontoTotalDistribuir - descontoDistribuido) * 100) / 100;
        } else {
          descontoItem = Math.round((valorBruto / totalBrutoItens) * descontoTotalDistribuir * 100) / 100;
          descontoDistribuido += descontoItem;
        }
      }


      // Validação NCM conforme regras SEFAZ-SP
      let ncm = item.ncm ? item.ncm.replace(/\D/g, '') : "";
      if (!ncm || ncm === '00000000' || ncm.trim() === '') {
        ncm = '19059090'; // NCM padrão salgados/padaria
      }

      return {
        numero_item: (index + 1).toString(),
        codigo_produto: (item.produto_id || "0").substring(0, 10),
        codigo_barras_comercial: item.barcode || "SEM GTIN",
        descricao: item.produto_nome || item.nome || 'Produto',
        codigo_ncm: ncm,
        cfop: item.cfop_padrao ? item.cfop_padrao.replace(/\D/g, '') : "5101",
        unidade_comercial: "un",
        quantidade_comercial: qtde.toFixed(4),
        valor_unitario_comercial: precoUnit.toFixed(10),
        valor_bruto: valorBruto.toFixed(2),
        ...(descontoItem > 0 ? { desconto: descontoItem.toFixed(2) } : {}),
        codigo_barras_tributavel: item.barcode || "SEM GTIN",
        unidade_tributavel: "un",
        quantidade_tributavel: qtde.toFixed(4),
        valor_unitario_tributavel: precoUnit.toFixed(10),
        inclui_no_total: "1",
        icms_percentual_partilha: "100.0000",
        icms_origem: item.origem_produto !== undefined ? String(item.origem_produto) : "0",
        // SEFAZ-SP compliance: CSOSN 102 for direct consumer sales
        icms_situacao_tributaria: regimeEmitente === "1" ? "102" : "00",
        pis_situacao_tributaria: "99",
        pis_base_calculo: "0",
        pis_aliquota_porcentual: "0",
        pis_valor: "0",
        cofins_situacao_tributaria: "99",
        cofins_base_calculo: "0",
        cofins_aliquota_porcentual: "0",
        cofins_valor: "0"
      };
    });

    // Handle Document Date
    let dataEmissao = new Date().toISOString();
    if (venda.data_venda) {
      dataEmissao = new Date(venda.data_venda).toISOString();
    }

    // Taxes & Totals
const freteValor = 0; // Taxa de entrega não entra na NF-e
const descontoValor = parseFloat(venda.desconto || 0);
const totalVenda = Math.round((valorTotalProdutos - descontoValor) * 100) / 100;

    // Handle CPF
    let cpfLimpo = null;
    let cnpjLimpo = null;
    let nomeDestinatario = "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";
    if (venda.cpf_cliente) {
      const docLimpo = venda.cpf_cliente.replace(/\D/g, '');
      if (docLimpo.length === 14) { cnpjLimpo = docLimpo; }
      else { cpfLimpo = docLimpo;
      if (cpfLimpo && cpfLimpo.length !== 11) cpfLimpo = null;
      }
    }
    if (configuracoes.ambiente_fiscal === 'producao' && !cpfLimpo) {
      nomeDestinatario = venda.cliente_referencia || "CONSUMIDOR FINAL";
    }
    // O XSD da NFC-e exige que, se o bloco "destinatário" existir, ele comece
    // por CNPJ, CPF ou idEstrangeiro — não dá pra mandar só o nome
    // (xNome) sem documento (foi o erro "Element xNome not expected" do
    // pedido #33). Então, sem CPF/CNPJ, omitimos o destinatário inteiro:
    // a nota sai anônima pra "consumidor final", que é válido e comum em
    // vendas de varejo.
    const temDestinatario = Boolean(cpfLimpo || cnpjLimpo);

    // Payment mapping
    const formasPagamento = [];
    if (venda.forma_pagamento === 'multiplo' && Array.isArray(venda.forma_pagamento_detalhes)) {
      // A soma das parcelas tem que bater com o total da nota. Quando a venda tem taxa de entrega, as parcelas
      // incluem a taxa (a nota não), então ajustamos proporcionalmente; o centavo que sobra vai na última parcela.
      const parcelas = venda.forma_pagamento_detalhes.map(p => ({ method: p.method, value: Math.round(parseFloat(p.value || 0) * 100) / 100 }));
      const somaParcelas = Math.round(parcelas.reduce((t, p) => t + p.value, 0) * 100) / 100;
      if (somaParcelas > 0 && Math.abs(somaParcelas - totalVenda) >= 0.01) {
        let acumulado = 0;
        parcelas.forEach((p, i) => {
          p.value = i === parcelas.length - 1
            ? Math.round((totalVenda - acumulado) * 100) / 100
            : Math.round(p.value * totalVenda / somaParcelas * 100) / 100;
          acumulado += p.value;
        });
      }
      parcelas.forEach(p => {
        formasPagamento.push({
          forma_pagamento: this.mapearFormaPagamento(p.method),
          valor_pagamento: p.value.toFixed(2)
        });
      });
    } else {
      formasPagamento.push({
        forma_pagamento: this.mapearFormaPagamento(venda.forma_pagamento),
        valor_pagamento: totalVenda.toFixed(2)
      });
    }

    // Payload Focus Model
    const payload = {
      // Header
      natureza_operacao: "Venda",
      data_emissao: dataEmissao,
      tipo_documento: "65", // 1 = Nota Fiscal Eletrônica (NFC-e)
      local_destino: "1",
      finalidade_emissao: "1",
      consumidor_final: "1", // Sempre venda a consumidor final no PDV
      presenca_comprador: "1", // 1=Operação presencial
      indicador_intermediario: "0",
      
      // Emitter
      cnpj_emitente: configuracoes.cnpj ? configuracoes.cnpj.replace(/\D/g, '') : '',
      nome_emitente: configuracoes.razao_social || '',
      nome_fantasia_emitente: configuracoes.nome_fantasia || '',
      logradouro_emitente: configuracoes.logradouro || '',
      numero_emitente: configuracoes.numero || '',
      complemento_emitente: configuracoes.complemento || '',
      bairro_emitente: configuracoes.bairro || '',
      municipio_emitente: configuracoes.municipio || '',
      uf_emitente: configuracoes.uf || '',
      cep_emitente: configuracoes.cep ? configuracoes.cep.replace(/\D/g, '') : '',
      telefone_emitente: configuracoes.telefone ? configuracoes.telefone.replace(/\D/g, '') : '',
      inscricao_estadual_emitente: configuracoes.inscricao_estadual || '',
      regime_tributario_emitente: regimeEmitente,

      // Recipient — só entra no payload se tiver CPF ou CNPJ (ver nota acima
      // sobre temDestinatario). NUNCA mandar um CPF placeholder (tipo
      // "00000000000") pra SEFAZ — isso sempre é rejeitado por dígito
      // verificador inválido (foi o que causou a rejeição 237 do pedido #33).
      ...(temDestinatario ? {
        cpf_destinatario: cpfLimpo || null,
        cnpj_destinatario: cnpjLimpo || null,
        nome_destinatario: nomeDestinatario,
      } : {}),

      // Items
      itens: itens,

      // Global Totals (tax nullifiers)
      icms_base_calculo: "0",
      icms_valor_total: "0",
      icms_valor_total_desonerado: "0",
      fcp_valor_total: "0",
      icms_base_calculo_st: "0",
      icms_valor_total_st: "0",
      fcp_valor_total_st: "0",
      fcp_valor_total_retido_st: "0",
      valor_produtos: valorTotalProdutos.toFixed(2),
      valor_frete: "0.00",
      valor_outras_despesas: "0",
      valor_seguro: "0",
      valor_desconto: descontoTotalDistribuir > 0 ? descontoTotalDistribuir.toFixed(2) : "0.00",
      valor_total_ii: "0",
      valor_ipi: "0",
      valor_ipi_devolvido: "0",
      valor_pis: "0",
      valor_cofins: "0",
      valor_total: totalVenda.toFixed(2),
      modalidade_frete: "9", // 9=Sem Frete

      // Payments
      formas_pagamento: formasPagamento,

      // Extra
      informacoes_adicionais_contribuinte: configuracoes.informacoes_adicionais_contribuinte || "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL",
      cnpj_responsavel_tecnico: null,
      contato_responsavel_tecnico: null,
      email_responsavel_tecnico: null,
      telefone_responsavel_tecnico: null
    };

    return payload;
  },

  /**
   * Referência da nota na Focus. A primeira nota da venda usa o id da venda; a Focus não aceita reaproveitar a
   * referência de uma nota cancelada, então cada reemissão depois de um cancelamento ganha um número ("-2", "-3"...).
   * É determinística: tentar de novo uma emissão que deu erro reaproveita a mesma referência e não duplica a nota.
   */
  referenciaParaReemissao(venda) {
    const atual = String(venda.nfe_id || venda.id);
    const m = atual.match(/^(.*)-(\d+)$/);
    const base = m && m[1] === venda.id ? venda.id : atual;
    const n = m && m[1] === venda.id ? Number(m[2]) : 1;
    if (venda.status_fiscal === 'cancelado') return `${base}-${n + 1}`;
    return atual;
  },

  /**
   * Emite de novo a nota de uma venda que já existe e ficou com erro (rejeição da SEFAZ, falta de dados, etc.).
   * Remonta a venda a partir do que está gravado (itens da venda, pagamento, CPF/CNPJ) e usa o mesmo fluxo de
   * emissão: CPF ou sem documento sai NFC-e; CNPJ sai NF-e. A nota nunca é duplicada: a referência é a mesma venda.
   */
  async reemitirDaVenda(vendaId, empresaId) {
    try {
      const { data: venda, error } = await supabase.from('vendas').select('*').eq('id', vendaId).eq('empresa_id', empresaId).maybeSingle();
      if (error || !venda) return { success: false, erro: 'Venda não encontrada.' };
      if (venda.status_fiscal === 'emitido') return { success: false, erro: 'Esta venda já tem nota emitida.' };

      const { data: movs, error: movsError } = await supabase
        .from('movimentacoes')
        .select('produto_id, quantidade, valor_unitario, subtotal, tipo_item, taxa_motoboy, produtos(nome, ncm, cfop_padrao, barcode, origem_produto)')
        .eq('venda_id', vendaId).eq('empresa_id', empresaId).ilike('tipo', 'venda%');
      if (movsError) return { success: false, erro: `Não consegui ler os itens da venda: ${movsError.message}` };

      // Mesmo produto e mesmo preço viram uma linha só (a venda pode ter vindo de vários lotes).
      const porLinha = new Map();
      let taxa = 0;
      for (const m of movs || []) {
        taxa = Math.max(taxa, Number(m.taxa_motoboy || 0));
        if (m.tipo_item && m.tipo_item !== 'NORMAL') continue;
        const qtd = Number(m.quantidade || 0);
        if (!m.produto_id || qtd <= 0) continue;
        const preco = Number(m.valor_unitario) > 0 ? Number(m.valor_unitario) : (Number(m.subtotal || 0) / qtd);
        const chave = `${m.produto_id}|${preco.toFixed(4)}`;
        const atual = porLinha.get(chave);
        if (atual) atual.quantidade += qtd;
        else {
          porLinha.set(chave, {
            produto_id: m.produto_id, produto_nome: m.produtos?.nome, nome: m.produtos?.nome, ncm: m.produtos?.ncm,
            cfop_padrao: m.produtos?.cfop_padrao, barcode: m.produtos?.barcode, origem_produto: m.produtos?.origem_produto,
            quantidade: qtd, preco, tipo_item: 'NORMAL',
          });
        }
      }
      const items = [...porLinha.values()];
      if (items.length === 0) return { success: false, erro: 'Não encontrei os itens desta venda para emitir a nota.' };

      const totalItens = items.reduce((t, i) => t + Math.round(i.quantidade * i.preco * 100) / 100, 0);
      const totalVenda = Number(venda.total_final || 0);
      const desconto = Math.max(0, Math.round((totalItens + taxa - totalVenda) * 100) / 100);

      return await this.emitirNFCe({
        id: venda.id,
        cliente_referencia: venda.cliente_referencia,
        items,
        total_final: totalVenda,
        taxa_motoboy: taxa,
        desconto,
        forma_pagamento: venda.forma_pagamento || 'dinheiro',
        forma_pagamento_detalhes: venda.forma_pagamento_detalhes || null,
        cpf_cliente: venda.cpf_cliente || null,
        data_venda: new Date().toISOString(), // a nota sai com a data de agora (a SEFAZ recusa data muito antiga)
        referencia_nfe: this.referenciaParaReemissao(venda),
      }, empresaId);
    } catch (err) {
      return { success: false, erro: err.message || 'Falha ao emitir de novo.' };
    }
  },

  /**
   * Logs emission attempts for debugging
   */
  logEmissaoNFCe(venda_id, status, detalhes) {
    console.log(`[NFC-e Log] Venda: ${venda_id} | Status: ${status}`, detalhes);
  },

  /**
   * Main function that orchestrates the emission.
   */
  async emitirNFCe(venda, empresaId) {
    try {
      this.logEmissaoNFCe(venda.id, 'iniciando', { empresaId });
      
      const config = await this.obterConfiguracoesEmpresa(empresaId);
      if (!config) {
        throw new Error('Configurações fiscais não encontradas. Configure primeiro no painel.');
      }

      const url_api = await this.getConfiguredAPIUrl(empresaId);

      if (!venda.items || venda.items.length === 0) {
        throw new Error('Venda não possui itens para emitir nota.');
      }

      const itensCompletos = await this.completarItensComCadastro(venda.items, empresaId);
      const payload = this.construirPayloadNFCe({ ...venda, items: itensCompletos }, config);

      // Verify validation before sending to edge function
      const validation = validateNFcePayload(payload);
      if (!validation.valid) {
        throw new Error(`Falha na validação do Payload: \n${validation.errors.join('\n')}`);
      }

      avisarCnpjSemCadastro(payload.cnpj_destinatario, empresaId);

      // Invoke secure Edge Function
      const { data, error } = await supabase.functions.invoke('emit-nfce', {
        body: {
          venda_id: venda.referencia_nfe || venda.id,
          empresa_id: empresaId,
          payload,
          url_api
        }
      });

      if (error) {
        throw new Error(error.message || 'Falha na comunicação com a Edge Function');
      }

      // Handle Edge Function Response
      const result = data || {};
      const statusFiscal = result.success ? 'emitido' : 'erro';
      const errorMessage = result.success ? null : (result.erro || 'Erro desconhecido ao emitir nota.');

      // Update the venda record in database
      const updatePayload = {
        status_fiscal: statusFiscal,
        nfe_id: result.nfe_id || venda.referencia_nfe || null,
        nfe_chave: result.nfe_chave || null,
        nfe_url_pdf: result.nfe_url_pdf || null,
        nfe_erro_mensagem: errorMessage
      };
      
      if (venda.cpf_cliente) {
        updatePayload.cpf_cliente = venda.cpf_cliente.replace(/\D/g, '');
      }

      await supabase.from('vendas').update(updatePayload).eq('id', venda.id);
      this.logEmissaoNFCe(venda.id, statusFiscal, result);

      return result;

    } catch (err) {
      this.logEmissaoNFCe(venda.id, 'falha_interna', { erro: err.message });
      
      if (venda?.id) {
        await supabase.from('vendas').update({
          status_fiscal: 'erro',
          nfe_erro_mensagem: err.message
        }).eq('id', venda.id);
      }

      return { success: false, erro: err.message };
    }
  },

  /**
   * Queries the status of an already-emitted NFC-e.
   */
  async consultarStatusNFCe(nfe_id, empresaId) {
    try {
      const config = await this.obterConfiguracoesEmpresa(empresaId);
      if (!config) throw new Error('Configuração fiscal ausente');

      const url_api = await this.getConfiguredAPIUrl(empresaId);
      const url = `${url_api}/${nfe_id}`;
      
      const authString = btoa(`${config.token_api_focus}:`);
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'Authorization': `Basic ${authString}` }
      });

      return await response.json();
    } catch (err) {
      console.error('[fiscalService] Erro ao consultar NFC-e:', err);
      throw err;
    }
  }
};
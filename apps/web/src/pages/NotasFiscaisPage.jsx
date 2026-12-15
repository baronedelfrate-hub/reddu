import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Helmet } from 'react-helmet';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/customSupabaseClient';
import DashboardLayout from '@/components/DashboardLayout';
import EnvioEscritorioNotas from '@/components/EnvioEscritorioNotas';
import { useToast } from '@/hooks/use-toast';
import { fiscalService } from '@/services/fiscalService';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, FileCheck, Search, Download, Copy, ExternalLink, AlertTriangle, RefreshCw, FileCode, Archive, Wrench, Ban, RotateCcw, SearchCheck } from 'lucide-react';

// Consulta das notas fiscais emitidas (e das que deram erro), reunindo todas as origens:
// vendas (PDV, balcão, cardápio...), Faturamento de Reabastecimento e Pedido Consignado.
// Notas combinadas (vários mercados numa nota só) aparecem em UMA linha.
const LIMITE_POR_ORIGEM = 1000;

const ORIGENS = {
  PDV: 'PDV',
  CARDAPIO_DIGITAL: 'Cardápio digital',
  PEDIDO_BALCAO: 'Pedido balcão',
  REABASTECIMENTO: 'Reabastecimento',
  CONSIGNADO: 'Consignado',
};
const rotuloOrigem = (o) => ORIGENS[o] || (o ? String(o).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : 'Outros');

const hojeISO = () => new Date().toISOString().slice(0, 10);
const diasAtrasISO = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
const fmtMoeda = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) || 0);
const fmtData = (iso) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleDateString('pt-BR'); } catch { return '—'; }
};
const fmtDoc = (d) => {
  const n = String(d || '').replace(/\D/g, '');
  if (n.length === 11) return n.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (n.length === 14) return n.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return n || '—';
};
// A Focus guarda a chave como "NFe" + 44 dígitos; a chave de acesso de verdade são os 44 dígitos.
const chaveLimpa = (c) => String(c || '').replace(/\D/g, '').slice(0, 44);

const baixarArquivo = (nome, partes, tipo) => {
  const url = URL.createObjectURL(new Blob(partes, { type: tipo }));
  const a = document.createElement('a');
  a.href = url; a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
};
const base64ParaBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Chama a função do servidor (que usa o token da Focus). Devolve os dados ou lança com a mensagem certa.
const chamarArquivos = async (body) => {
  const { data, error } = await supabase.functions.invoke('notas-fiscais-arquivos', { body });
  if (error) {
    let msg = error.message;
    let corpoErro = null;
    try { corpoErro = await error.context?.json?.(); if (corpoErro?.error) msg = corpoErro.error; } catch { /* mantém a mensagem */ }
    const err = new Error(msg);
    err.corpo = corpoErro;
    err.status = error.context?.status;
    throw err;
  }
  if (data?.ok === false) throw new Error(data.error || 'Erro ao buscar os arquivos.');
  return data;
};

const normStatus = (s) => (s === 'emitido' || s === 'success' ? 'emitido' : s === 'cancelado' ? 'cancelado' : 'erro');
// Modelo da nota pela chave de acesso (posições 21-22): 55 = NF-e, 65 = NFC-e.
const modeloNota = (chave) => ({ 55: 'NF-e', 65: 'NFC-e' }[String(chave || '').slice(20, 22)] || null);

// Junta as linhas de mercado que compartilham a mesma nota (nota combinada) numa linha só.
const agruparPorChave = (linhas) => {
  const porChave = new Map();
  const resultado = [];
  linhas.forEach((l) => {
    if (!l.chave) { resultado.push(l); return; }
    const existente = porChave.get(l.chave);
    if (!existente) { porChave.set(l.chave, { ...l, nomes: [l.descricao] }); return; }
    existente.nomes.push(l.descricao);
    existente.valor = (Number(existente.valor) || 0) + (Number(l.valor) || 0);
  });
  porChave.forEach((l) => resultado.push({ ...l, descricao: [...new Set(l.nomes)].join(' + ') }));
  return resultado;
};

export default function NotasFiscaisPage() {
  const { empresaId, isAdmin } = useAuth();
  const [reemitindoId, setReemitindoId] = useState(null);
  const [consultandoId, setConsultandoId] = useState(null);
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [notas, setNotas] = useState([]);
  const [truncado, setTruncado] = useState(false);

  const [de, setDe] = useState(() => diasAtrasISO(30));
  const [ate, setAte] = useState(hojeISO);
  const [origem, setOrigem] = useState('todas');
  const [situacao, setSituacao] = useState('emitido'); // emitido | erro | todas
  const [busca, setBusca] = useState('');
  const [baixandoId, setBaixandoId] = useState(null);
  const [baixandoZip, setBaixandoZip] = useState(false);
  const [completando, setCompletando] = useState(false);
  const [cancelando, setCancelando] = useState(null); // { nota, justificativa, enviando }

  const carregar = useCallback(async () => {
    if (!empresaId) { setLoading(false); return; }
    setLoading(true);
    try {
      const ini = `${de}T00:00:00`;
      const fim = `${ate}T23:59:59`;
      const status = ['emitido', 'erro', 'cancelado'];

      const [vendasRes, reabRes, consRes, cliRes] = await Promise.all([
        supabase.from('vendas')
          .select('id, canal_venda, cliente_referencia, data_venda, created_at, total_final, status_fiscal, nfe_chave, nfe_url_pdf, nfe_erro_mensagem, cpf_cliente')
          .eq('empresa_id', empresaId).in('status_fiscal', status)
          .gte('data_venda', ini).lte('data_venda', fim)
          .order('data_venda', { ascending: false }).limit(LIMITE_POR_ORIGEM),
        supabase.from('pedidos_reabastecimento_mercados')
          .select('id, valor_total, status_fiscal, nfe_chave, nfe_url_pdf, nfe_erro_mensagem, cpf_cnpj_utilizado, locais(nome), pedidos_reabastecimento!inner(empresa_id, gerado_em)')
          .eq('pedidos_reabastecimento.empresa_id', empresaId).in('status_fiscal', status)
          .gte('pedidos_reabastecimento.gerado_em', ini).lte('pedidos_reabastecimento.gerado_em', fim)
          .limit(LIMITE_POR_ORIGEM),
        supabase.from('pedidos_consignado_mercados')
          .select('id, valor_total, status_fiscal, nfe_chave, nfe_url_pdf, nfe_erro_mensagem, cpf_cnpj_utilizado, locais(nome), pedidos_consignado!inner(empresa_id, gerado_em)')
          .eq('pedidos_consignado.empresa_id', empresaId).in('status_fiscal', status)
          .gte('pedidos_consignado.gerado_em', ini).lte('pedidos_consignado.gerado_em', fim)
          .limit(LIMITE_POR_ORIGEM),
        // Razão social pelo CPF/CNPJ, a partir do cadastro de clientes (Fiscal > Cobranças). Se falhar, a coluna fica em branco.
        supabase.from('clientes_cobranca').select('documento, razao_social').eq('empresa_id', empresaId),
      ]);
      const nomePorDoc = new Map((cliRes.data || []).map((c) => [String(c.documento || '').replace(/\D/g, ''), c.razao_social]));
      const razaoDe = (doc) => nomePorDoc.get(String(doc || '').replace(/\D/g, '')) || '';
      if (vendasRes.error) throw vendasRes.error;
      if (reabRes.error) throw reabRes.error;
      if (consRes.error) throw consRes.error;

      const vendas = (vendasRes.data || []).map((v) => ({
        id: `v-${v.id}`, fonte: 'vendas', fonteId: v.id, data: v.data_venda || v.created_at, origem: v.canal_venda || 'OUTROS',
        descricao: v.cliente_referencia || 'Consumidor', valor: v.total_final, doc: v.cpf_cliente, razao: razaoDe(v.cpf_cliente),
        chave: chaveLimpa(v.nfe_chave) || null, pdf: v.nfe_url_pdf, status: normStatus(v.status_fiscal), erro: v.nfe_erro_mensagem,
      }));
      const mercado = (rows, origemNome, chavePedido) => agruparPorChave((rows || []).map((m) => ({
        id: `${origemNome}-${m.id}`, fonte: origemNome.toLowerCase(), fonteId: m.id, data: m[chavePedido]?.gerado_em, origem: origemNome,
        descricao: m.locais?.nome || 'Mercado', valor: m.valor_total, doc: m.cpf_cnpj_utilizado, razao: razaoDe(m.cpf_cnpj_utilizado),
        chave: chaveLimpa(m.nfe_chave) || null, pdf: m.nfe_url_pdf, status: normStatus(m.status_fiscal), erro: m.nfe_erro_mensagem,
      })));

      setNotas([
        ...vendas,
        ...mercado(reabRes.data, 'REABASTECIMENTO', 'pedidos_reabastecimento'),
        ...mercado(consRes.data, 'CONSIGNADO', 'pedidos_consignado'),
      ].sort((a, b) => String(b.data || '').localeCompare(String(a.data || ''))));
      setTruncado([vendasRes, reabRes, consRes].some((r) => (r.data || []).length >= LIMITE_POR_ORIGEM));
    } catch (e) {
      console.error('Erro ao carregar notas fiscais:', e);
      toast({ title: 'Erro ao carregar as notas', description: e.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [empresaId, de, ate, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const origensPresentes = useMemo(() => [...new Set(notas.map((n) => n.origem))].sort(), [notas]);

  const filtradas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    const termoNum = termo.replace(/\D/g, '');
    return notas.filter((n) => {
      if (origem !== 'todas' && n.origem !== origem) return false;
      if (situacao !== 'todas' && n.status !== situacao) return false;
      if (!termo) return true;
      return String(n.descricao || '').toLowerCase().includes(termo)
        || String(n.razao || '').toLowerCase().includes(termo)
        || String(n.chave || '').includes(termo)
        || (termoNum.length >= 3 && String(n.doc || '').replace(/\D/g, '').includes(termoNum))
        || (termoNum.length >= 6 && String(n.chave || '').includes(termoNum));
    });
  }, [notas, origem, situacao, busca]);

  const resumo = useMemo(() => {
    const emit = filtradas.filter((n) => n.status === 'emitido');
    return {
      emitidas: emit.length,
      valor: emit.reduce((s, n) => s + (Number(n.valor) || 0), 0),
      erros: filtradas.filter((n) => n.status === 'erro').length,
    };
  }, [filtradas]);

  // Nota com erro (qualquer origem): pergunta à Focus como ela está. Não emite nada; só sincroniza o resultado.
  const consultarStatus = async (n) => {
    if (consultandoId) return;
    setConsultandoId(n.id);
    try {
      const r = await chamarArquivos({ action: 'consultar_status', fonte: n.fonte, id: n.fonteId });
      if (r.status === 'autorizado') toast({ title: 'Nota autorizada', description: `${n.descricao} — ${fmtMoeda(n.valor)}. Já aparece em Emitidas.`, className: 'bg-emerald-600 text-white border-none' });
      else if (r.status === 'processando') toast({ title: 'Ainda em processamento', description: r.mensagem });
      else if (r.status === 'rejeitada') toast({ title: 'A SEFAZ recusou a nota', description: r.mensagem, variant: 'destructive' });
      else toast({ title: r.status === 'cancelado' ? 'Nota cancelada' : 'Nota não enviada', description: r.mensagem });
    } catch (e) {
      toast({ title: 'Não foi possível consultar a nota', description: e.message, variant: 'destructive' });
    } finally {
      setConsultandoId(null);
      await carregar();
    }
  };

  // Nota com erro de uma venda: tenta emitir de novo (a referência é a mesma venda, então não duplica).
  const reemitir = async (n) => {
    if (reemitindoId) return;
    const aviso = n.status === 'cancelado'
      ? `Emitir uma NOVA nota para ${n.descricao} (${fmtMoeda(n.valor)})?\n\nA nota cancelada continua cancelada; esta será uma nota nova, com os dados atuais do cadastro dos produtos (CFOP, NCM).`
      : `Emitir a nota de novo para ${n.descricao} (${fmtMoeda(n.valor)})?\n\nSe o problema já foi corrigido (por exemplo, a Inscrição Estadual do cliente), a nota sai agora.`;
    if (!window.confirm(aviso)) return;
    setReemitindoId(n.id);
    try {
      const r = await fiscalService.reemitirDaVenda(n.fonteId, empresaId);
      if (r?.success) {
        toast({ title: r.modelo === '55' ? 'NF-e emitida' : 'Nota emitida', description: `${n.descricao} — ${fmtMoeda(n.valor)}`, className: 'bg-emerald-600 text-white border-none' });
      } else if (r?.pendente) {
        toast({ title: 'Nota em processamento', description: 'A SEFAZ ainda não respondeu. Aguarde um pouco e clique em Atualizar ou em Emitir de novo: o sistema consulta a nota, sem duplicar.' });
      } else {
        toast({ title: 'Não foi possível emitir a nota', description: r?.erro || 'Tente novamente em instantes.', variant: 'destructive' });
      }
    } finally {
      setReemitindoId(null);
      await carregar();
    }
  };

  const confirmarCancelamento = async () => {
    const { nota, justificativa } = cancelando;
    setCancelando((c) => ({ ...c, enviando: true }));
    try {
      const r = await chamarArquivos({ action: 'cancelar', fonte: nota.fonte, id: nota.fonteId, justificativa });
      toast({ title: 'Nota cancelada', description: r.protocolo ? `Protocolo de cancelamento ${r.protocolo}.` : undefined });
      setCancelando(null);
      await carregar();
    } catch (e) {
      toast({ title: 'Não foi possível cancelar a nota', description: e.message, variant: 'destructive' });
      setCancelando((c) => (c ? { ...c, enviando: false } : c));
    }
  };

  const copiarChave = async (chave) => {
    try {
      await navigator.clipboard.writeText(String(chave));
      toast({ title: 'Chave de acesso copiada' });
    } catch {
      toast({ title: 'Não foi possível copiar', description: String(chave), variant: 'destructive' });
    }
  };

  const baixarXml = async (n) => {
    setBaixandoId(n.id);
    try {
      const r = await chamarArquivos({ action: 'xml', fonte: n.fonte, id: n.fonteId });
      baixarArquivo(r.nome, [r.xml], 'application/xml;charset=utf-8');
    } catch (e) {
      toast({ title: 'Não foi possível baixar o XML', description: e.message, variant: 'destructive' });
    } finally {
      setBaixandoId(null);
    }
  };

  const baixarZip = async () => {
    setBaixandoZip(true);
    try {
      const r = await chamarArquivos({ action: 'zip', de, ate, origem: origem !== 'todas' ? origem : null });
      baixarArquivo(r.nome, [base64ParaBytes(r.base64)], 'application/zip');
      const falhas = r.falhas?.length || 0;
      toast({
        title: `${r.incluidas} XML(s) baixado(s)`,
        description: falhas > 0 ? `${falhas} nota(s) não puderam ser obtidas na Focus (ex.: ${r.falhas[0].descricao}: ${r.falhas[0].motivo}).` : undefined,
        variant: falhas > 0 ? 'destructive' : undefined,
      });
    } catch (e) {
      toast({ title: 'Não foi possível gerar o ZIP', description: e.message, variant: 'destructive' });
    } finally {
      setBaixandoZip(false);
    }
  };

  // Notas antigas (vendas) emitidas sem chave nem link guardados: busca na Focus e completa.
  const semChave = useMemo(() => notas.filter((n) => n.fonte === 'vendas' && n.status === 'emitido' && !n.chave).length, [notas]);
  const completarDados = async () => {
    setCompletando(true);
    const ignorar = [];
    let total = 0;
    try {
      for (let i = 0; i < 30; i += 1) {
        const r = await chamarArquivos({ action: 'completar', ignorar });
        total += r.atualizadas || 0;
        (r.falhas || []).forEach((f) => ignorar.push(f.id));
        if (!r.restantes || (r.atualizadas || 0) === 0) break;
      }
      toast({
        title: `${total} nota(s) completada(s)`,
        description: ignorar.length > 0 ? `${ignorar.length} nota(s) não foram encontradas na Focus e continuam sem chave.` : undefined,
        variant: ignorar.length > 0 && total === 0 ? 'destructive' : undefined,
      });
      await carregar();
    } catch (e) {
      toast({ title: 'Não foi possível completar os dados', description: e.message, variant: 'destructive' });
      if (total > 0) await carregar();
    } finally {
      setCompletando(false);
    }
  };

  const exportarCsv = () => {
    const aspas = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const linhas = [
      ['Data', 'Origem', 'Cliente / Mercado', 'Valor', 'CPF/CNPJ', 'Situação', 'Chave de acesso', 'Link do PDF'],
      ...filtradas.map((n) => [
        fmtData(n.data), rotuloOrigem(n.origem), n.descricao, (Number(n.valor) || 0).toFixed(2).replace('.', ','),
        fmtDoc(n.doc) === '—' ? '' : fmtDoc(n.doc), n.status === 'emitido' ? 'Emitida' : n.status === 'cancelado' ? 'Cancelada' : 'Com erro', n.chave || '', n.pdf || '',
      ]),
    ];
    const csv = `﻿${linhas.map((l) => l.map(aspas).join(';')).join('\r\n')}`;
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `notas-fiscais_${de}_a_${ate}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <DashboardLayout>
      <Helmet><title>Notas Fiscais - Reddu</title></Helmet>
      <div className="p-4 md:p-6 space-y-5" data-testid="pagina-notas-fiscais">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><FileCheck className="h-6 w-6" /> Notas Fiscais</h1>
            <p className="text-sm text-gray-500 mt-1">Todas as notas emitidas pelo sistema: PDV, cardápio, reabastecimento e consignado. Nota combinada aparece em uma linha só. Baixe o XML de uma nota ou de todas do período.</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={carregar} disabled={loading} className="gap-1.5">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Atualizar
            </Button>
            <Button variant="outline" size="sm" onClick={exportarCsv} disabled={filtradas.length === 0} className="gap-1.5">
              <Download className="h-4 w-4" /> Exportar planilha
            </Button>
            <Button size="sm" onClick={baixarZip} disabled={baixandoZip || loading || situacao === 'erro'} className="gap-1.5" title="Baixa os XMLs das notas emitidas do período (e da origem) escolhidos">
              {baixandoZip ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />} Baixar XMLs (ZIP)
            </Button>
          </div>
        </div>

        <EnvioEscritorioNotas empresaId={empresaId} chamar={chamarArquivos} />

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 items-end border rounded-xl bg-white p-4">
          <div>
            <Label htmlFor="nf-de" className="text-gray-900 text-xs">De</Label>
            <Input id="nf-de" type="date" value={de} onChange={(e) => setDe(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="nf-ate" className="text-gray-900 text-xs">Até</Label>
            <Input id="nf-ate" type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="nf-origem" className="text-gray-900 text-xs">Origem</Label>
            <select id="nf-origem" className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={origem} onChange={(e) => setOrigem(e.target.value)}>
              <option value="todas">Todas</option>
              {origensPresentes.map((o) => <option key={o} value={o}>{rotuloOrigem(o)}</option>)}
            </select>
          </div>
          <div>
            <Label htmlFor="nf-situacao" className="text-gray-900 text-xs">Situação</Label>
            <select id="nf-situacao" className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={situacao} onChange={(e) => setSituacao(e.target.value)}>
              <option value="emitido">Emitidas</option>
              <option value="erro">Com erro</option>
              <option value="cancelado">Canceladas</option>
              <option value="todas">Todas</option>
            </select>
          </div>
          <div className="col-span-2 md:col-span-1">
            <Label htmlFor="nf-busca" className="text-gray-900 text-xs">Buscar</Label>
            <div className="relative">
              <Search className="h-4 w-4 text-gray-400 absolute left-2.5 top-2.5" />
              <Input id="nf-busca" className="pl-8" placeholder="Cliente, CPF/CNPJ ou chave" value={busca} onChange={(e) => setBusca(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border bg-white p-4">
            <p className="text-xs font-semibold uppercase text-gray-500">Notas emitidas</p>
            <p className="text-3xl font-black text-gray-900 mt-1" data-testid="resumo-emitidas">{resumo.emitidas}</p>
          </div>
          <div className="rounded-xl border bg-white p-4">
            <p className="text-xs font-semibold uppercase text-gray-500">Valor das emitidas</p>
            <p className="text-3xl font-black text-gray-900 mt-1" data-testid="resumo-valor">{fmtMoeda(resumo.valor)}</p>
          </div>
          <div className={`rounded-xl border p-4 ${resumo.erros > 0 ? 'bg-red-50 border-red-200' : 'bg-white'}`}>
            <p className="text-xs font-semibold uppercase text-gray-500 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Com erro</p>
            <p className="text-3xl font-black text-gray-900 mt-1" data-testid="resumo-erros">{resumo.erros}</p>
          </div>
        </div>

        {semChave > 0 && (
          <div className="flex items-center justify-between gap-3 flex-wrap text-sm bg-sky-50 border border-sky-200 rounded-lg px-3 py-2" data-testid="aviso-sem-chave">
            <span className="text-sky-900">{semChave} nota(s) emitida(s) neste período estão sem chave de acesso e link guardados (notas antigas). Dá para buscar esses dados na Focus.</span>
            <Button size="sm" variant="outline" className="gap-1.5" onClick={completarDados} disabled={completando}>
              {completando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />} Completar dados
            </Button>
          </div>
        )}

        {truncado && (
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            Mostrando só as {LIMITE_POR_ORIGEM} notas mais recentes de pelo menos uma origem. Reduza o período para ver todas.
          </p>
        )}

        <div className="border rounded-xl bg-white overflow-x-auto">
          {loading ? (
            <div className="flex items-center justify-center h-40"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div>
          ) : filtradas.length === 0 ? (
            <p className="text-sm text-gray-500 text-center py-12">Nenhuma nota encontrada neste filtro.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs uppercase">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold">Data</th>
                  <th className="text-left px-3 py-2 font-semibold">Origem</th>
                  <th className="text-left px-3 py-2 font-semibold">Cliente / Mercado</th>
                  <th className="text-left px-3 py-2 font-semibold hidden md:table-cell">Razão social</th>
                  <th className="text-right px-3 py-2 font-semibold">Valor</th>
                  <th className="text-left px-3 py-2 font-semibold hidden lg:table-cell">CPF/CNPJ</th>
                  <th className="text-center px-3 py-2 font-semibold">Situação</th>
                  <th className="text-right px-3 py-2 font-semibold">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtradas.map((n) => (
                  <tr key={n.id} data-testid="linha-nota">
                    <td className="px-3 py-2 whitespace-nowrap text-gray-700">{fmtData(n.data)}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-gray-700">{rotuloOrigem(n.origem)}</td>
                    <td className="px-3 py-2 text-gray-900 max-w-[320px]">
                      <span className="font-medium">{n.descricao}</span>
                      {n.chave && <p className="text-[11px] text-gray-400 font-mono truncate" title={n.chave}>{modeloNota(n.chave) && <span className="font-sans font-semibold text-gray-500 mr-1">{modeloNota(n.chave)}</span>}{n.chave}</p>}
                    </td>
                    <td className="px-3 py-2 text-gray-700 max-w-[260px] hidden md:table-cell" data-testid="razao-social-nota">{n.razao || <span className="text-gray-300">—</span>}</td>
                    <td className="px-3 py-2 text-right font-semibold text-gray-900 whitespace-nowrap">{fmtMoeda(n.valor)}</td>
                    <td className="px-3 py-2 text-gray-600 whitespace-nowrap hidden lg:table-cell">{fmtDoc(n.doc)}</td>
                    <td className="px-3 py-2 text-center">
                      {n.status === 'emitido'
                        ? <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">Emitida</span>
                        : n.status === 'cancelado'
                          ? <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-gray-200 text-gray-600 cursor-help" title={n.erro || 'Nota cancelada'} data-testid="situacao-cancelada">Cancelada</span>
                          : <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700 cursor-help" title={n.erro || 'Erro na emissão'}>Com erro</span>}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {n.status === 'emitido' ? (
                        <div className="inline-flex gap-1">
                          {n.pdf && (
                            <Button asChild size="sm" variant="outline" className="h-8 gap-1">
                              <a href={n.pdf} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-3.5 w-3.5" /> Ver nota</a>
                            </Button>
                          )}
                          <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => baixarXml(n)} disabled={baixandoId === n.id} aria-label="Baixar XML">
                            {baixandoId === n.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCode className="h-3.5 w-3.5" />} XML
                          </Button>
                          {n.chave && (
                            <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => copiarChave(n.chave)} aria-label="Copiar chave de acesso">
                              <Copy className="h-3.5 w-3.5" /> Chave
                            </Button>
                          )}
                          {isAdmin() && (
                            <Button size="sm" variant="outline" className="h-8 gap-1 text-red-600 hover:text-red-700" onClick={() => setCancelando({ nota: n, justificativa: '', enviando: false })} aria-label="Cancelar nota" data-testid="btn-cancelar-nota">
                              <Ban className="h-3.5 w-3.5" /> Cancelar
                            </Button>
                          )}
                        </div>
                      ) : n.status === 'cancelado' ? (
                        <div className="inline-flex items-center gap-2 justify-end">
                          <span className="text-xs text-gray-500 max-w-[260px] inline-block truncate align-middle" title={n.erro || ''}>{n.erro || 'Nota cancelada'}</span>
                          {n.fonte === 'vendas' && isAdmin() && (
                            <Button size="sm" variant="outline" className="h-8 gap-1 shrink-0" onClick={() => reemitir(n)} disabled={!!reemitindoId || !!consultandoId} data-testid="btn-reemitir-cancelada" aria-label="Emitir uma nota nova para esta venda">
                              {reemitindoId === n.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Emitir nova nota
                            </Button>
                          )}
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-2 justify-end">
                          <span className="text-xs text-red-600 max-w-[260px] inline-block truncate align-middle" title={n.erro || ''}>{n.erro || 'Erro na emissão'}</span>
                          <Button size="sm" variant="outline" className="h-8 gap-1 shrink-0" onClick={() => consultarStatus(n)} disabled={!!consultandoId || !!reemitindoId} data-testid="btn-consultar-status" aria-label="Consultar o status da nota na SEFAZ">
                            {consultandoId === n.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SearchCheck className="h-3.5 w-3.5" />} Consultar status
                          </Button>
                          {n.fonte === 'vendas' && (
                            <Button size="sm" variant="outline" className="h-8 gap-1 shrink-0" onClick={() => reemitir(n)} disabled={!!reemitindoId || !!consultandoId} data-testid="btn-reemitir" aria-label="Emitir a nota de novo">
                              {reemitindoId === n.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />} Emitir de novo
                            </Button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <Dialog open={!!cancelando} onOpenChange={(o) => { if (!o && !cancelando?.enviando) setCancelando(null); }}>
        <DialogContent>
          {cancelando && (() => {
            const { nota, justificativa, enviando } = cancelando;
            const tam = justificativa.trim().length;
            const valida = tam >= 15 && tam <= 255;
            return (
              <>
                <DialogHeader>
                  <DialogTitle>Cancelar {modeloNota(nota.chave) || 'nota fiscal'}</DialogTitle>
                  <DialogDescription>
                    {nota.descricao} — {fmtMoeda(nota.valor)}. O cancelamento é registrado na SEFAZ e não tem volta. A SEFAZ só aceita dentro do prazo (em geral 24 horas para NF-e; para NFC-e o prazo pode ser menor).
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                  <Label htmlFor="nf-justificativa" className="text-gray-900 text-xs">Justificativa (de 15 a 255 caracteres)</Label>
                  <Input id="nf-justificativa" value={justificativa} onChange={(e) => setCancelando((c) => ({ ...c, justificativa: e.target.value }))} placeholder="Ex.: Nota emitida por engano, venda não concluída" disabled={enviando} data-testid="nf-justificativa" />
                  <p className={`text-xs ${valida || tam === 0 ? 'text-gray-400' : 'text-red-600'}`}>{tam} caractere(s){tam > 0 && tam < 15 ? ` — faltam ${15 - tam}` : ''}</p>
                  <p className="text-xs text-gray-500">Depois de cancelar, o estoque e o financeiro da venda não são alterados automaticamente.</p>
                </div>
                <DialogFooter className="gap-2">
                  <Button variant="outline" onClick={() => setCancelando(null)} disabled={enviando}>Voltar</Button>
                  <Button variant="destructive" onClick={confirmarCancelamento} disabled={!valida || enviando} data-testid="btn-confirmar-cancelamento">
                    {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Cancelar nota'}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </DashboardLayout>
  );
}

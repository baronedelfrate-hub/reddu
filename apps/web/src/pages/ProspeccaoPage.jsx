import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Helmet } from 'react-helmet';
import { Link } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/customSupabaseClient';
import DashboardLayout from '@/components/DashboardLayout';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, Megaphone, Plus, Upload, Search, Settings2, MessageCircle, Copy, Sparkles, AlertTriangle, Flag } from 'lucide-react';
import {
  ETAPAS, ETAPA_POR_CHAVE, ETAPAS_TERMINAIS, TIPOS, dentroDoHorario, etapaAvanca, formatarTelefone, lerLista, linkWhatsApp,
  montarPrimeiraMensagem, normalizarTelefone, resumoFunil,
} from '@/utils/prospeccao';

const INTENCOES = {
  pediu_catalogo: 'Pediu o catálogo', perguntou_preco: 'Perguntou preços', perguntou_freezer: 'Perguntou sobre o freezer', interessado: 'Demonstrou interesse',
  pediu_desconto: 'Pediu desconto / condição especial', indicou_responsavel: 'Indicou o responsável', pediu_ligacao: 'Pediu contato', duvida_geral: 'Dúvida',
  sem_interesse: 'Sem interesse', nao_contatar: 'Pediu para não receber mais mensagens', outro: 'Outra resposta',
};

const fmtDataHora = (iso) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return '—'; }
};
const inicioDaSemana = () => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };

const chamarIA = async (body) => {
  const { data, error } = await supabase.functions.invoke('prospeccao-ia', { body });
  if (error) {
    let msg = error.message;
    try { const c = await error.context?.json?.(); if (c?.error) msg = c.error; } catch { /* mantém a mensagem */ }
    throw new Error(msg);
  }
  if (data?.ok === false) throw new Error(data.error || 'Erro ao analisar a resposta.');
  return data;
};

const Cartao = ({ id, titulo, valor, sub, destaque, onClick }) => (
  <button type="button" onClick={onClick} disabled={!onClick} data-testid={id}
    className={`text-left rounded-xl border p-3 ${destaque || 'bg-white'} ${onClick ? 'hover:shadow-sm' : 'cursor-default'}`}>
    <p className="text-[11px] font-semibold uppercase text-gray-500">{titulo}</p>
    <p className="text-2xl font-black text-gray-900 leading-tight">{valor}</p>
    {sub && <p className="text-xs text-gray-500">{sub}</p>}
  </button>
);

const EtapaBadge = ({ etapa }) => {
  const e = ETAPA_POR_CHAVE[etapa] || ETAPA_POR_CHAVE.novo;
  return <span className={`text-xs font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${e.cls}`} data-testid="etapa-badge">{e.rotulo}</span>;
};

export default function ProspeccaoPage() {
  const { empresaId } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [prospectos, setProspectos] = useState([]);
  const [campanhas, setCampanhas] = useState([]);
  const [config, setConfig] = useState(null);
  const [fEtapa, setFEtapa] = useState('todas');
  const [fCampanha, setFCampanha] = useState('todas');
  const [busca, setBusca] = useState('');
  const [aberto, setAberto] = useState(null); // id do prospecto aberto
  const [dlgNovo, setDlgNovo] = useState(null);
  const [dlgImportar, setDlgImportar] = useState(null); // { texto }
  const [dlgCampanha, setDlgCampanha] = useState(null); // { nome, qtd }
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    if (!empresaId) { setLoading(false); return; }
    const [pRes, cRes, cfgRes] = await Promise.all([
      supabase.from('prospectos').select('*').eq('empresa_id', empresaId).order('created_at', { ascending: false }).limit(2000),
      supabase.from('prospeccao_campanhas').select('*').eq('empresa_id', empresaId).order('created_at', { ascending: false }).limit(50),
      supabase.from('prospeccao_config').select('*').eq('empresa_id', empresaId).maybeSingle(),
    ]);
    const erro = pRes.error || cRes.error || cfgRes.error;
    if (erro) toast({ title: 'Erro ao carregar a prospecção', description: erro.message, variant: 'destructive' });
    setProspectos(pRes.data || []);
    setCampanhas(cRes.data || []);
    setConfig(cfgRes.data || null);
    setLoading(false);
  }, [empresaId, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const resumo = useMemo(() => resumoFunil(prospectos), [prospectos]);
  const semana = useMemo(() => {
    const ini = inicioDaSemana().toISOString();
    return prospectos.filter((p) => p.ultimo_contato_em && p.ultimo_contato_em >= ini).length;
  }, [prospectos]);
  const meta = config?.meta_semanal || 20;
  const horario = useMemo(() => dentroDoHorario(config || {}), [config]);

  const progressoCampanha = useCallback((c) => {
    const lista = prospectos.filter((p) => p.campanha_id === c.id);
    return { total: lista.length, abordados: lista.filter((p) => p.etapa !== 'novo' || p.ultimo_contato_em).length };
  }, [prospectos]);

  const filtrados = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    const num = termo.replace(/\D/g, '');
    return prospectos.filter((p) => {
      if (fEtapa === 'retorno') { if (!(p.precisa_retorno && !ETAPAS_TERMINAIS.includes(p.etapa) && p.etapa !== 'cliente')) return false; } else if (fEtapa !== 'todas' && p.etapa !== fEtapa) return false;
      if (fCampanha === 'sem' && p.campanha_id) return false;
      if (fCampanha !== 'todas' && fCampanha !== 'sem' && p.campanha_id !== fCampanha) return false;
      if (!termo) return true;
      return `${p.nome} ${p.responsavel || ''} ${p.cidade || ''} ${p.bairro || ''}`.toLowerCase().includes(termo) || (num.length >= 4 && p.telefone.includes(num));
    });
  }, [prospectos, fEtapa, fCampanha, busca]);

  const campanhaPorId = useMemo(() => new Map(campanhas.map((c) => [c.id, c])), [campanhas]);

  // ------------------------------------------------------------ cadastro
  const salvarNovo = async () => {
    const f = dlgNovo;
    const tel = normalizarTelefone(f.telefone);
    if (!f.nome.trim()) { toast({ title: 'Informe o nome do estabelecimento', variant: 'destructive' }); return; }
    if (!tel) { toast({ title: 'Telefone inválido', description: 'Use DDD + número, por exemplo (19) 98877-6655.', variant: 'destructive' }); return; }
    setSalvando(true);
    const { error } = await supabase.from('prospectos').insert({
      empresa_id: empresaId, nome: f.nome.trim(), telefone: tel, tipo: f.tipo, responsavel: f.responsavel.trim() || null, cidade: f.cidade.trim() || null, bairro: f.bairro.trim() || null,
    });
    setSalvando(false);
    if (error) {
      toast({ title: error.code === '23505' ? 'Esse telefone já está cadastrado' : 'Não foi possível salvar', description: error.code === '23505' ? undefined : error.message, variant: 'destructive' });
      return;
    }
    setDlgNovo(null);
    toast({ title: 'Estabelecimento cadastrado' });
    carregar();
  };

  const previaImportacao = useMemo(() => (dlgImportar ? lerLista(dlgImportar.texto) : null), [dlgImportar]);
  const importar = async () => {
    const validos = previaImportacao?.validos || [];
    if (validos.length === 0) return;
    setSalvando(true);
    let inseridos = 0;
    let falha = null;
    for (let i = 0; i < validos.length; i += 200) {
      const lote = validos.slice(i, i + 200).map((v) => ({ ...v, empresa_id: empresaId, origem: 'importacao' }));
      const { data, error } = await supabase.from('prospectos').upsert(lote, { onConflict: 'empresa_id,telefone', ignoreDuplicates: true }).select('id');
      if (error) { falha = error; break; }
      inseridos += (data || []).length;
    }
    setSalvando(false);
    if (falha) toast({ title: 'A importação parou no meio', description: `${inseridos} cadastrado(s). ${falha.message}`, variant: 'destructive' });
    else toast({ title: `${inseridos} estabelecimento(s) importado(s)`, description: validos.length - inseridos > 0 ? `${validos.length - inseridos} já estavam cadastrados e foram ignorados.` : undefined });
    setDlgImportar(null);
    carregar();
  };

  // ------------------------------------------------------------ campanhas
  const novosSemCampanha = useMemo(() => prospectos.filter((p) => p.etapa === 'novo' && !p.campanha_id && !p.opt_out), [prospectos]);
  const criarCampanha = async () => {
    const qtd = Math.max(1, Math.min(Number(dlgCampanha.qtd) || 0, 100));
    const nome = dlgCampanha.nome.trim();
    if (!nome) { toast({ title: 'Dê um nome à campanha', variant: 'destructive' }); return; }
    const escolhidos = novosSemCampanha.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).slice(0, qtd);
    if (escolhidos.length === 0) { toast({ title: 'Não há estabelecimentos novos', description: 'Cadastre ou importe uma lista antes.', variant: 'destructive' }); return; }
    setSalvando(true);
    const { data: camp, error } = await supabase.from('prospeccao_campanhas').insert({ empresa_id: empresaId, nome }).select('id').single();
    if (error) { setSalvando(false); toast({ title: 'Não foi possível criar a campanha', description: error.message, variant: 'destructive' }); return; }
    const { error: e2 } = await supabase.from('prospectos').update({ campanha_id: camp.id }).in('id', escolhidos.map((p) => p.id)).eq('empresa_id', empresaId);
    setSalvando(false);
    if (e2) { toast({ title: 'Campanha criada, mas não consegui incluir os contatos', description: e2.message, variant: 'destructive' }); } else toast({ title: `Campanha criada com ${escolhidos.length} contato(s)` });
    setDlgCampanha(null);
    setFCampanha(camp.id);
    carregar();
  };
  const concluirCampanha = async (c) => {
    const { error } = await supabase.from('prospeccao_campanhas').update({ status: 'concluida', concluida_em: new Date().toISOString() }).eq('id', c.id).eq('empresa_id', empresaId);
    if (error) { toast({ title: 'Não foi possível concluir', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Campanha concluída' });
    carregar();
  };

  // ------------------------------------------------------------ envio assistido
  // Abre o WhatsApp com o texto pronto e registra o envio no histórico.
  const enviarPeloWhatsApp = async (p, texto, origem = 'manual') => {
    if (p.opt_out || p.etapa === 'nao_contatar') { toast({ title: 'Este contato pediu para não receber mensagens', variant: 'destructive' }); return false; }
    if (!texto.trim()) return false;
    const h = dentroDoHorario(config || {});
    if (!h.ok && !window.confirm(`Agora está fora do horário comercial (${h.janela}). Abrir o WhatsApp mesmo assim?`)) return false;
    window.open(linkWhatsApp(p.telefone, texto), '_blank', 'noopener');
    const agora = new Date().toISOString();
    let etapa = p.etapa === 'novo' ? etapaAvanca(p.etapa, 'abordado') : p.etapa;
    if (config?.catalogo_url && texto.includes(config.catalogo_url) && ['interessado', 'respondeu', 'abordado'].includes(etapa)) etapa = etapaAvanca(etapa, 'catalogo_enviado');
    const [m, u] = await Promise.all([
      supabase.from('prospeccao_mensagens').insert({ empresa_id: empresaId, prospecto_id: p.id, direcao: 'enviada', conteudo: texto.trim(), origem }),
      supabase.from('prospectos').update({ etapa, ultimo_contato_em: agora, precisa_retorno: false, updated_at: agora }).eq('id', p.id).eq('empresa_id', empresaId),
    ]);
    if (m.error || u.error) toast({ title: 'O WhatsApp abriu, mas não consegui registrar o envio', description: (m.error || u.error).message, variant: 'destructive' });
    else toast({ title: 'Envio registrado', description: 'Depois de enviar no WhatsApp, volte aqui quando ele responder.' });
    carregar();
    return true;
  };

  const prospectoAberto = prospectos.find((p) => p.id === aberto) || null;

  return (
    <DashboardLayout>
      <Helmet><title>Prospecção - Reddu</title></Helmet>
      <div className="p-4 md:p-6 space-y-5" data-testid="pagina-prospeccao">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><Megaphone className="h-6 w-6" /> Prospecção</h1>
            <p className="text-sm text-gray-500 mt-1">Estabelecimentos para apresentar a linha de revenda. Você envia pelo WhatsApp; a IA entende as respostas e sugere o próximo passo.</p>
          </div>
          <div className="flex gap-2 flex-wrap">
            <Link to="/dashboard/prospeccao/configuracao"><Button variant="outline" size="sm" className="gap-1.5"><Settings2 className="h-4 w-4" /> Configuração</Button></Link>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setDlgImportar({ texto: '' })} data-testid="btn-importar"><Upload className="h-4 w-4" /> Importar lista</Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setDlgNovo({ nome: '', telefone: '', tipo: 'mercadinho', responsavel: '', cidade: '', bairro: '' })} data-testid="btn-novo"><Plus className="h-4 w-4" /> Novo</Button>
            <Button size="sm" className="gap-1.5" onClick={() => setDlgCampanha({ nome: `Campanha ${new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`, qtd: String(config?.tamanho_campanha || 10) })} data-testid="btn-campanha"><Megaphone className="h-4 w-4" /> Nova campanha</Button>
          </div>
        </div>

        {!horario.ok && (
          <div className="flex items-center gap-2 text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2" data-testid="aviso-horario">
            <AlertTriangle className="h-4 w-4 shrink-0" /> Fora do horário comercial ({horario.janela}). Deixe os contatos para o próximo horário.
          </div>
        )}

        {loading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div> : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Cartao id="kpi-semana" titulo="Contatados na semana" valor={`${semana}/${meta}`} sub={semana >= meta ? 'Meta batida!' : `faltam ${meta - semana}`} destaque="bg-sky-50 border-sky-200" />
              <Cartao id="kpi-prospectados" titulo="Prospectados" valor={resumo.prospectados} sub={`${resumo.novos} novo(s) na fila`} />
              <Cartao id="kpi-responderam" titulo="Responderam" valor={resumo.responderam} sub={resumo.prospectados ? `${Math.round((resumo.responderam / resumo.prospectados) * 100)}% dos prospectados` : '—'} />
              <Cartao id="kpi-interessados" titulo="Interessados" valor={resumo.interessados} onClick={() => setFEtapa('interessado')} />
              <Cartao id="kpi-catalogo" titulo="Receberam o catálogo" valor={resumo.catalogo} onClick={() => setFEtapa('catalogo_enviado')} />
              <Cartao id="kpi-negociacao" titulo="Em negociação" valor={resumo.negociacao} onClick={() => setFEtapa('negociacao')} />
              <Cartao id="kpi-clientes" titulo="Viraram clientes" valor={resumo.clientes} onClick={() => setFEtapa('cliente')} destaque={resumo.clientes > 0 ? 'bg-emerald-50 border-emerald-200' : undefined} />
              <Cartao id="kpi-retorno" titulo="Precisam de retorno" valor={resumo.precisamRetorno} onClick={() => setFEtapa('retorno')} destaque={resumo.precisamRetorno > 0 ? 'bg-amber-50 border-amber-300' : undefined} />
            </div>

            {campanhas.filter((c) => c.status === 'ativa').length > 0 && (
              <div className="space-y-2" data-testid="campanhas-ativas">
                {campanhas.filter((c) => c.status === 'ativa').map((c) => {
                  const pr = progressoCampanha(c);
                  return (
                    <div key={c.id} className="flex items-center gap-3 border rounded-xl bg-white px-3 py-2 flex-wrap">
                      <button type="button" className="font-semibold text-gray-900 text-sm underline-offset-2 hover:underline" onClick={() => setFCampanha(c.id)}>{c.nome}</button>
                      <div className="flex-1 min-w-[120px]"><div className="h-2 rounded-full bg-gray-100 overflow-hidden"><div className="h-2 bg-sky-500" style={{ width: `${pr.total ? (pr.abordados / pr.total) * 100 : 0}%` }} /></div></div>
                      <span className="text-xs text-gray-500">{pr.abordados}/{pr.total} abordados</span>
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => concluirCampanha(c)}>Concluir</Button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 border rounded-xl bg-white p-4">
              <div>
                <Label htmlFor="pf-etapa" className="text-gray-900 text-xs">Etapa</Label>
                <select id="pf-etapa" className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={fEtapa} onChange={(e) => setFEtapa(e.target.value)}>
                  <option value="todas">Todas</option><option value="retorno">Precisam de retorno</option>
                  {ETAPAS.map((e) => <option key={e.chave} value={e.chave}>{e.rotulo}</option>)}
                </select>
              </div>
              <div>
                <Label htmlFor="pf-camp" className="text-gray-900 text-xs">Campanha</Label>
                <select id="pf-camp" className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={fCampanha} onChange={(e) => setFCampanha(e.target.value)}>
                  <option value="todas">Todas</option><option value="sem">Sem campanha</option>
                  {campanhas.map((c) => <option key={c.id} value={c.id}>{c.nome}{c.status === 'concluida' ? ' (concluída)' : ''}</option>)}
                </select>
              </div>
              <div className="md:col-span-2">
                <Label htmlFor="pf-busca" className="text-gray-900 text-xs">Buscar</Label>
                <div className="relative"><Search className="h-4 w-4 text-gray-400 absolute left-2.5 top-2.5" /><Input id="pf-busca" className="pl-8" placeholder="Nome, responsável, cidade ou telefone" value={busca} onChange={(e) => setBusca(e.target.value)} /></div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3" data-testid="lista-prospectos">
              {filtrados.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-10 lg:col-span-2" data-testid="sem-prospectos">
                  {prospectos.length === 0 ? 'Nenhum estabelecimento ainda. Importe uma lista ou cadastre o primeiro.' : 'Nenhum estabelecimento neste filtro.'}
                </p>
              ) : filtrados.map((p) => (
                <div key={p.id} className="border rounded-xl bg-white p-3 flex flex-col gap-2" data-testid="card-prospecto">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-900 truncate">{p.nome}</p>
                      <p className="text-xs text-gray-500">{formatarTelefone(p.telefone)}{p.responsavel ? ` · ${p.responsavel}` : ''}{p.cidade ? ` · ${p.cidade}` : ''}</p>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <EtapaBadge etapa={p.etapa} />
                      {p.precisa_retorno && !ETAPAS_TERMINAIS.includes(p.etapa) && <span className="text-[11px] font-bold text-amber-700 flex items-center gap-1" data-testid="badge-retorno"><Flag className="h-3 w-3" /> Retornar</span>}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
                    <span>{p.campanha_id ? campanhaPorId.get(p.campanha_id)?.nome : 'Sem campanha'} · último contato {fmtDataHora(p.ultimo_contato_em)}</span>
                    <Button size="sm" variant="outline" className="h-8" onClick={() => setAberto(p.id)} data-testid="btn-abrir-prospecto">Abrir</Button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {prospectoAberto && (
          <ProspectoDialog p={prospectoAberto} config={config} empresaId={empresaId} campanha={campanhaPorId.get(prospectoAberto.campanha_id)}
            onClose={() => setAberto(null)} onMudou={carregar} enviar={enviarPeloWhatsApp} />
        )}

        <Dialog open={!!dlgNovo} onOpenChange={(o) => !o && setDlgNovo(null)}>
          <DialogContent>
            {dlgNovo && (
              <>
                <DialogHeader><DialogTitle>Novo estabelecimento</DialogTitle><DialogDescription>Telefone com DDD (WhatsApp do estabelecimento).</DialogDescription></DialogHeader>
                <div className="space-y-3">
                  <div><Label htmlFor="n-nome" className="text-xs text-gray-900">Nome</Label><Input id="n-nome" value={dlgNovo.nome} onChange={(e) => setDlgNovo((d) => ({ ...d, nome: e.target.value }))} data-testid="novo-nome" /></div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label htmlFor="n-tel" className="text-xs text-gray-900">WhatsApp</Label><Input id="n-tel" inputMode="tel" placeholder="(19) 98877-6655" value={dlgNovo.telefone} onChange={(e) => setDlgNovo((d) => ({ ...d, telefone: e.target.value }))} data-testid="novo-telefone" /></div>
                    <div><Label htmlFor="n-tipo" className="text-xs text-gray-900">Tipo</Label>
                      <select id="n-tipo" className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={dlgNovo.tipo} onChange={(e) => setDlgNovo((d) => ({ ...d, tipo: e.target.value }))}>{TIPOS.map((t) => <option key={t.chave} value={t.chave}>{t.rotulo}</option>)}</select></div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div><Label htmlFor="n-resp" className="text-xs text-gray-900">Responsável</Label><Input id="n-resp" value={dlgNovo.responsavel} onChange={(e) => setDlgNovo((d) => ({ ...d, responsavel: e.target.value }))} /></div>
                    <div><Label htmlFor="n-cid" className="text-xs text-gray-900">Cidade</Label><Input id="n-cid" value={dlgNovo.cidade} onChange={(e) => setDlgNovo((d) => ({ ...d, cidade: e.target.value }))} /></div>
                    <div><Label htmlFor="n-bai" className="text-xs text-gray-900">Bairro</Label><Input id="n-bai" value={dlgNovo.bairro} onChange={(e) => setDlgNovo((d) => ({ ...d, bairro: e.target.value }))} /></div>
                  </div>
                </div>
                <DialogFooter className="gap-2"><Button variant="outline" onClick={() => setDlgNovo(null)}>Cancelar</Button><Button onClick={salvarNovo} disabled={salvando} data-testid="novo-salvar">{salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Cadastrar'}</Button></DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>

        <Dialog open={!!dlgImportar} onOpenChange={(o) => !o && setDlgImportar(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            {dlgImportar && (
              <>
                <DialogHeader><DialogTitle>Importar lista</DialogTitle><DialogDescription>Cole as linhas ou escolha um arquivo CSV. Colunas: nome; telefone; tipo; responsável; cidade; bairro (com ou sem a linha de títulos).</DialogDescription></DialogHeader>
                <div className="space-y-3">
                  <input type="file" accept=".csv,.txt,text/csv,text/plain" className="text-sm" data-testid="import-arquivo"
                    onChange={async (e) => { const f = e.target.files?.[0]; if (f) { const texto = await f.text(); setDlgImportar({ texto }); } }} />
                  <Textarea rows={7} placeholder={'Nome;Telefone;Tipo;Responsável;Cidade\nMercado Boa Vista;(19) 98877-6655;mercado de condomínio;Maria;Indaiatuba'} value={dlgImportar.texto} onChange={(e) => setDlgImportar({ texto: e.target.value })} data-testid="import-texto" />
                  {previaImportacao && dlgImportar.texto.trim() && (
                    <div className="text-sm rounded-lg border p-3 space-y-1" data-testid="import-previa">
                      <p><strong>{previaImportacao.validos.length}</strong> pronto(s) para importar{previaImportacao.repetidos > 0 ? `, ${previaImportacao.repetidos} repetido(s) na lista` : ''}.</p>
                      {previaImportacao.truncado && <p className="text-amber-700">Só as primeiras 500 linhas serão lidas.</p>}
                      {previaImportacao.invalidos.length > 0 && (
                        <div className="text-red-700"><p>{previaImportacao.invalidos.length} linha(s) com problema (não serão importadas):</p>
                          <ul className="text-xs list-disc pl-4">{previaImportacao.invalidos.slice(0, 5).map((i) => <li key={i.linha}>linha {i.linha}: {i.motivo}</li>)}</ul></div>
                      )}
                    </div>
                  )}
                </div>
                <DialogFooter className="gap-2"><Button variant="outline" onClick={() => setDlgImportar(null)}>Cancelar</Button>
                  <Button onClick={importar} disabled={salvando || !(previaImportacao?.validos.length > 0)} data-testid="import-confirmar">{salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : `Importar ${previaImportacao?.validos.length || 0}`}</Button></DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>

        <Dialog open={!!dlgCampanha} onOpenChange={(o) => !o && setDlgCampanha(null)}>
          <DialogContent>
            {dlgCampanha && (
              <>
                <DialogHeader><DialogTitle>Nova campanha</DialogTitle><DialogDescription>Separa os estabelecimentos novos mais antigos para você abordar. Há {novosSemCampanha.length} novo(s) sem campanha.</DialogDescription></DialogHeader>
                <div className="space-y-3">
                  <div><Label htmlFor="c-nome" className="text-xs text-gray-900">Nome</Label><Input id="c-nome" value={dlgCampanha.nome} onChange={(e) => setDlgCampanha((d) => ({ ...d, nome: e.target.value }))} data-testid="camp-nome" /></div>
                  <div><Label htmlFor="c-qtd" className="text-xs text-gray-900">Quantos contatos</Label><Input id="c-qtd" type="number" min="1" max="100" value={dlgCampanha.qtd} onChange={(e) => setDlgCampanha((d) => ({ ...d, qtd: e.target.value }))} data-testid="camp-qtd" /></div>
                </div>
                <DialogFooter className="gap-2"><Button variant="outline" onClick={() => setDlgCampanha(null)}>Cancelar</Button><Button onClick={criarCampanha} disabled={salvando} data-testid="camp-criar">{salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Criar campanha'}</Button></DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}

// ---------------------------------------------------------------------------
function ProspectoDialog({ p, config, empresaId, campanha, onClose, onMudou, enviar }) {
  const { toast } = useToast();
  const [msgs, setMsgs] = useState([]);
  const [form, setForm] = useState({ nome: p.nome, tipo: p.tipo, responsavel: p.responsavel || '', cidade: p.cidade || '', bairro: p.bairro || '', observacoes: p.observacoes || '' });
  const [primeira, setPrimeira] = useState(() => montarPrimeiraMensagem(config, p));
  const [resposta, setResposta] = useState('');
  const [analisando, setAnalisando] = useState(false);
  const [analise, setAnalise] = useState(null); // { intencao, etapa, precisa_humano, motivo, texto, original }

  const carregarMsgs = useCallback(async () => {
    const { data } = await supabase.from('prospeccao_mensagens').select('*').eq('prospecto_id', p.id).eq('empresa_id', empresaId).order('created_at');
    setMsgs(data || []);
  }, [p.id, empresaId]);
  useEffect(() => { carregarMsgs(); }, [carregarMsgs]);

  const bloqueado = p.opt_out || p.etapa === 'nao_contatar';
  const jaAbordado = msgs.some((m) => m.direcao === 'enviada');

  const salvarDados = async () => {
    const { error } = await supabase.from('prospectos').update({
      nome: form.nome.trim() || p.nome, tipo: form.tipo, responsavel: form.responsavel.trim() || null, cidade: form.cidade.trim() || null,
      bairro: form.bairro.trim() || null, observacoes: form.observacoes.trim() || null, updated_at: new Date().toISOString(),
    }).eq('id', p.id).eq('empresa_id', empresaId);
    if (error) { toast({ title: 'Não foi possível salvar', description: error.message, variant: 'destructive' }); return; }
    toast({ title: 'Dados salvos' });
    onMudou();
  };

  const mudarEtapa = async (etapa) => {
    const { error } = await supabase.from('prospectos').update({
      etapa, opt_out: etapa === 'nao_contatar' ? true : (p.etapa === 'nao_contatar' ? false : p.opt_out),
      precisa_retorno: ETAPAS_TERMINAIS.includes(etapa) || etapa === 'cliente' ? false : p.precisa_retorno, updated_at: new Date().toISOString(),
    }).eq('id', p.id).eq('empresa_id', empresaId);
    if (error) { toast({ title: 'Não foi possível mudar a etapa', description: error.message, variant: 'destructive' }); return; }
    onMudou();
  };

  const analisar = async () => {
    if (!resposta.trim()) return;
    setAnalisando(true);
    try {
      const r = await chamarIA({ action: 'analisar', prospecto_id: p.id, mensagem: resposta.trim() });
      setAnalise({ intencao: r.intencao, etapa: r.etapa, precisa_humano: r.precisa_humano, motivo: r.motivo, texto: r.resposta || '', original: r.resposta || '' });
      setResposta('');
      await carregarMsgs();
      onMudou();
    } catch (e) {
      toast({ title: 'Não foi possível analisar a resposta', description: e.message, variant: 'destructive' });
    } finally {
      setAnalisando(false);
    }
  };

  const copiar = async (texto) => {
    try { await navigator.clipboard.writeText(texto); toast({ title: 'Texto copiado' }); } catch { toast({ title: 'Não foi possível copiar', variant: 'destructive' }); }
  };

  const enviarResposta = async () => {
    const ok = await enviar(p, analise.texto, analise.texto === analise.original ? 'ia' : 'manual');
    if (ok) { setAnalise(null); carregarMsgs(); }
  };
  const respondiPorFora = async () => {
    const { error } = await supabase.from('prospectos').update({ precisa_retorno: false, ultimo_contato_em: new Date().toISOString() }).eq('id', p.id).eq('empresa_id', empresaId);
    if (error) { toast({ title: 'Erro', description: error.message, variant: 'destructive' }); return; }
    setAnalise(null);
    onMudou();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl" data-testid="dialogo-prospecto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap">{p.nome} <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${(ETAPA_POR_CHAVE[p.etapa] || ETAPA_POR_CHAVE.novo).cls}`}>{(ETAPA_POR_CHAVE[p.etapa] || ETAPA_POR_CHAVE.novo).rotulo}</span></DialogTitle>
          <DialogDescription>{formatarTelefone(p.telefone)}{campanha ? ` · ${campanha.nome}` : ''}</DialogDescription>
        </DialogHeader>

        {bloqueado && <div className="rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm p-3" data-testid="aviso-bloqueado">Este contato pediu para não receber mais mensagens. Não envie novas mensagens.</div>}

        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-900">Conversa</h3>
          <div className="border rounded-lg bg-gray-50 p-2 space-y-1.5 max-h-56 overflow-y-auto" data-testid="historico">
            {msgs.length === 0 ? <p className="text-xs text-gray-400 text-center py-3">Nenhuma mensagem registrada.</p> : msgs.map((m) => (
              <div key={m.id} className={`text-sm rounded-lg px-2.5 py-1.5 max-w-[88%] whitespace-pre-wrap ${m.direcao === 'recebida' ? 'bg-white border mr-auto' : m.direcao === 'enviada' ? 'bg-emerald-100 ml-auto' : 'bg-violet-50 border border-violet-200 ml-auto italic'}`} data-testid={`msg-${m.direcao}`}>
                {m.direcao === 'sugerida' && <span className="block text-[10px] font-bold text-violet-700 not-italic">Sugestão da IA</span>}
                {m.conteudo}
                <span className="block text-[10px] text-gray-400 not-italic">{fmtDataHora(m.created_at)}{m.intencao ? ` · ${INTENCOES[m.intencao] || m.intencao}` : ''}</span>
              </div>
            ))}
          </div>
        </section>

        {!jaAbordado && !bloqueado && (
          <section className="space-y-2" data-testid="bloco-primeira">
            <h3 className="text-sm font-semibold text-gray-900">Primeira mensagem</h3>
            <Textarea rows={8} value={primeira} onChange={(e) => setPrimeira(e.target.value)} data-testid="texto-primeira" />
            <Button size="sm" className="gap-1.5" onClick={() => enviar(p, primeira).then((ok) => ok && carregarMsgs())} data-testid="btn-enviar-primeira"><MessageCircle className="h-4 w-4" /> Abrir no WhatsApp</Button>
          </section>
        )}

        {!bloqueado && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-gray-900">Registrar a resposta do estabelecimento</h3>
            <Textarea rows={3} placeholder="Cole aqui o que o estabelecimento respondeu no WhatsApp" value={resposta} onChange={(e) => setResposta(e.target.value)} data-testid="texto-resposta" />
            <Button size="sm" onClick={analisar} disabled={analisando || !resposta.trim()} className="gap-1.5" data-testid="btn-analisar">
              {analisando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Entender com a IA
            </Button>
          </section>
        )}

        {analise && (
          <section className="rounded-xl border border-violet-200 bg-violet-50 p-3 space-y-2" data-testid="resultado-ia">
            <p className="text-sm"><strong>{INTENCOES[analise.intencao] || analise.intencao}</strong> · etapa: <strong>{(ETAPA_POR_CHAVE[analise.etapa] || {}).rotulo || analise.etapa}</strong></p>
            {analise.precisa_humano && <p className="text-sm text-amber-800 bg-amber-100 rounded-lg px-2 py-1" data-testid="alerta-humano"><AlertTriangle className="inline h-4 w-4 mr-1" />Precisa de você{analise.motivo ? `: ${analise.motivo}` : ''}.</p>}
            {analise.texto ? (
              <>
                <Label htmlFor="resp-sugerida" className="text-xs text-gray-900">Resposta sugerida (você pode editar)</Label>
                <Textarea id="resp-sugerida" rows={4} value={analise.texto} onChange={(e) => setAnalise((a) => ({ ...a, texto: e.target.value }))} data-testid="texto-sugerido" />
                <div className="flex gap-2 flex-wrap">
                  <Button size="sm" className="gap-1.5" onClick={enviarResposta} disabled={bloqueado || p.etapa === 'nao_contatar' || analise.etapa === 'nao_contatar'} data-testid="btn-enviar-resposta"><MessageCircle className="h-4 w-4" /> Abrir no WhatsApp com esta resposta</Button>
                  <Button size="sm" variant="outline" className="gap-1.5" onClick={() => copiar(analise.texto)}><Copy className="h-4 w-4" /> Copiar</Button>
                  <Button size="sm" variant="outline" onClick={respondiPorFora}>Já respondi por fora</Button>
                </div>
              </>
            ) : <p className="text-sm text-gray-600">Nenhuma resposta sugerida. Nada a enviar.</p>}
          </section>
        )}

        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-900">Etapa</h3>
          <div className="flex gap-2 flex-wrap items-center">
            <select className="rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={p.etapa} onChange={(e) => mudarEtapa(e.target.value)} aria-label="Etapa" data-testid="select-etapa">
              {ETAPAS.map((e) => <option key={e.chave} value={e.chave}>{e.rotulo}</option>)}
            </select>
            <Button size="sm" variant="outline" onClick={() => mudarEtapa('cliente')}>Virou cliente</Button>
            <Button size="sm" variant="outline" onClick={() => mudarEtapa('sem_interesse')}>Sem interesse</Button>
          </div>
          {p.precisa_retorno && !ETAPAS_TERMINAIS.includes(p.etapa) && <Button size="sm" variant="outline" onClick={respondiPorFora}>Marcar como atendido (sem retorno pendente)</Button>}
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-900">Dados</h3>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Label htmlFor="d-nome" className="text-xs text-gray-900">Nome</Label><Input id="d-nome" value={form.nome} onChange={(e) => setForm((f) => ({ ...f, nome: e.target.value }))} /></div>
            <div><Label htmlFor="d-resp" className="text-xs text-gray-900">Responsável</Label><Input id="d-resp" value={form.responsavel} onChange={(e) => setForm((f) => ({ ...f, responsavel: e.target.value }))} data-testid="dados-responsavel" /></div>
            <div><Label htmlFor="d-tipo" className="text-xs text-gray-900">Tipo</Label>
              <select id="d-tipo" className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" value={form.tipo} onChange={(e) => setForm((f) => ({ ...f, tipo: e.target.value }))}>{TIPOS.map((t) => <option key={t.chave} value={t.chave}>{t.rotulo}</option>)}</select></div>
            <div><Label htmlFor="d-cid" className="text-xs text-gray-900">Cidade</Label><Input id="d-cid" value={form.cidade} onChange={(e) => setForm((f) => ({ ...f, cidade: e.target.value }))} /></div>
            <div><Label htmlFor="d-bai" className="text-xs text-gray-900">Bairro</Label><Input id="d-bai" value={form.bairro} onChange={(e) => setForm((f) => ({ ...f, bairro: e.target.value }))} /></div>
            <div className="col-span-2"><Label htmlFor="d-obs" className="text-xs text-gray-900">Observações</Label><Textarea id="d-obs" rows={2} value={form.observacoes} onChange={(e) => setForm((f) => ({ ...f, observacoes: e.target.value }))} /></div>
          </div>
          <Button size="sm" variant="outline" onClick={salvarDados} data-testid="dados-salvar">Salvar dados</Button>
        </section>
      </DialogContent>
    </Dialog>
  );
}

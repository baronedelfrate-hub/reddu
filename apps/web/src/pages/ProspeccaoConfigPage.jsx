import React, { useState, useEffect, useCallback } from 'react';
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
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, Settings2, Plus, Pencil, Trash2, ArrowLeft, Save } from 'lucide-react';
import {
  CONDICOES_PARCEIRO_PADRAO, CONDICOES_REVENDA_PADRAO, PRIMEIRA_MENSAGEM_PADRAO, formatarTelefone, normalizarTelefone,
} from '@/utils/prospeccao';

const DIAS = [['0', 'Dom'], ['1', 'Seg'], ['2', 'Ter'], ['3', 'Qua'], ['4', 'Qui'], ['5', 'Sex'], ['6', 'Sáb']];
const fmtMoeda = (v) => (v == null || v === '' ? '—' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v)));
const paraNumero = (v) => {
  const t = String(v ?? '').trim();
  if (!t) return null;
  const n = Number(t.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
};

const FORM_PADRAO = {
  ativa: true, dias_semana: ['1', '2', '3', '4', '5'], hora_inicio: '09:00', hora_fim: '17:30', meta_semanal: '20', tamanho_campanha: '10', max_lembretes: '1',
  telefone_aviso: '', primeira_mensagem: PRIMEIRA_MENSAGEM_PADRAO, condicoes_revenda: CONDICOES_REVENDA_PADRAO, condicoes_parceiro: CONDICOES_PARCEIRO_PADRAO,
  faq: '', regras_extras: '', catalogo_url: '',
};

export default function ProspeccaoConfigPage() {
  const { empresaId } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [form, setForm] = useState(FORM_PADRAO);
  const [produtos, setProdutos] = useState([]);
  const [dlgProduto, setDlgProduto] = useState(null); // { id?, nome, descricao, preco, ativo }

  const carregar = useCallback(async () => {
    if (!empresaId) { setLoading(false); return; }
    setLoading(true);
    const [cfgRes, prodRes] = await Promise.all([
      supabase.from('prospeccao_config').select('*').eq('empresa_id', empresaId).maybeSingle(),
      supabase.from('prospeccao_produtos').select('*').eq('empresa_id', empresaId).order('ordem').order('created_at'),
    ]);
    if (cfgRes.error || prodRes.error) toast({ title: 'Erro ao carregar a configuração', description: (cfgRes.error || prodRes.error).message, variant: 'destructive' });
    const c = cfgRes.data;
    if (c) {
      setForm({
        ativa: c.ativa, dias_semana: (c.dias_semana || []).map(String), hora_inicio: String(c.hora_inicio).slice(0, 5), hora_fim: String(c.hora_fim).slice(0, 5),
        meta_semanal: String(c.meta_semanal ?? 20), tamanho_campanha: String(c.tamanho_campanha ?? 10), max_lembretes: String(c.max_lembretes ?? 1),
        telefone_aviso: c.telefone_aviso ? formatarTelefone(c.telefone_aviso) : '', primeira_mensagem: c.primeira_mensagem || PRIMEIRA_MENSAGEM_PADRAO,
        condicoes_revenda: c.condicoes_revenda ?? CONDICOES_REVENDA_PADRAO, condicoes_parceiro: c.condicoes_parceiro ?? CONDICOES_PARCEIRO_PADRAO,
        faq: c.faq || '', regras_extras: c.regras_extras || '', catalogo_url: c.catalogo_url || '',
      });
    }
    setProdutos(prodRes.data || []);
    setLoading(false);
  }, [empresaId, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const alternarDia = (d) => setForm((f) => ({ ...f, dias_semana: f.dias_semana.includes(d) ? f.dias_semana.filter((x) => x !== d) : [...f.dias_semana, d] }));

  const salvar = async () => {
    const erro = (t, d) => { toast({ title: t, description: d, variant: 'destructive' }); };
    if (form.dias_semana.length === 0) return erro('Escolha ao menos um dia da semana');
    if (form.hora_inicio >= form.hora_fim) return erro('Horário inválido', 'O início precisa ser antes do fim.');
    const aviso = form.telefone_aviso.trim() ? normalizarTelefone(form.telefone_aviso) : null;
    if (form.telefone_aviso.trim() && !aviso) return erro('Telefone de aviso inválido', 'Use DDD + número, por exemplo (19) 98877-6655.');
    if (form.catalogo_url.trim() && !/^https:\/\//i.test(form.catalogo_url.trim())) return erro('Link do catálogo inválido', 'O link precisa começar com https://');
    const meta = Number(form.meta_semanal); const tam = Number(form.tamanho_campanha); const lemb = Number(form.max_lembretes);
    if (!(meta >= 1 && meta <= 500) || !(tam >= 1 && tam <= 100) || !(lemb >= 0 && lemb <= 3)) return erro('Confira os números', 'Meta de 1 a 500, campanha de 1 a 100 contatos e lembretes de 0 a 3.');
    const nulo = (t) => (String(t || '').trim() ? String(t).trim() : null);
    setSalvando(true);
    const { error } = await supabase.from('prospeccao_config').upsert({
      empresa_id: empresaId, ativa: form.ativa, dias_semana: form.dias_semana.map(Number).sort(), hora_inicio: form.hora_inicio, hora_fim: form.hora_fim,
      meta_semanal: meta, tamanho_campanha: tam, max_lembretes: lemb, telefone_aviso: aviso, primeira_mensagem: nulo(form.primeira_mensagem),
      condicoes_revenda: nulo(form.condicoes_revenda), condicoes_parceiro: nulo(form.condicoes_parceiro), faq: nulo(form.faq), regras_extras: nulo(form.regras_extras),
      catalogo_url: nulo(form.catalogo_url), updated_at: new Date().toISOString(),
    }, { onConflict: 'empresa_id' });
    setSalvando(false);
    if (error) return erro('Não foi possível salvar', error.message);
    toast({ title: 'Configuração salva' });
  };

  const salvarProduto = async () => {
    const p = dlgProduto;
    if (!p.nome.trim()) { toast({ title: 'Informe o nome do produto', variant: 'destructive' }); return; }
    const preco = paraNumero(p.preco);
    if (Number.isNaN(preco)) { toast({ title: 'Preço inválido', description: 'Use números, por exemplo 18,50.', variant: 'destructive' }); return; }
    const payload = { nome: p.nome.trim(), descricao: p.descricao.trim() || null, preco_revenda: preco, ativo: p.ativo };
    const { error } = p.id
      ? await supabase.from('prospeccao_produtos').update(payload).eq('id', p.id).eq('empresa_id', empresaId)
      : await supabase.from('prospeccao_produtos').insert({ ...payload, empresa_id: empresaId, ordem: produtos.length + 1 });
    if (error) { toast({ title: 'Não foi possível salvar o produto', description: error.message, variant: 'destructive' }); return; }
    setDlgProduto(null);
    toast({ title: 'Produto salvo' });
    carregar();
  };

  const excluirProduto = async (p) => {
    if (!window.confirm(`Remover "${p.nome}" do catálogo de revenda?`)) return;
    const { error } = await supabase.from('prospeccao_produtos').delete().eq('id', p.id).eq('empresa_id', empresaId);
    if (error) { toast({ title: 'Não foi possível remover', description: error.message, variant: 'destructive' }); return; }
    carregar();
  };

  const campo = (rotulo, id, valor, onChange, props = {}) => (
    <div className={props.className}>
      <Label htmlFor={id} className="text-gray-900 text-xs">{rotulo}</Label>
      <Input id={id} value={valor} onChange={(e) => onChange(e.target.value)} {...(props.input || {})} />
    </div>
  );
  const area = (rotulo, id, valor, onChange, dica, linhas = 4) => (
    <div>
      <Label htmlFor={id} className="text-gray-900 text-xs">{rotulo}</Label>
      <Textarea id={id} value={valor} onChange={(e) => onChange(e.target.value)} rows={linhas} />
      {dica && <p className="text-xs text-gray-500 mt-1">{dica}</p>}
    </div>
  );

  return (
    <DashboardLayout>
      <Helmet><title>Configuração da Prospecção - Reddu</title></Helmet>
      <div className="p-4 md:p-6 space-y-5 max-w-4xl" data-testid="pagina-prospeccao-config">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><Settings2 className="h-6 w-6" /> Configuração da Prospecção</h1>
            <p className="text-sm text-gray-500 mt-1">Horário comercial, metas, catálogo de revenda e condições. A IA só fala o que estiver cadastrado aqui.</p>
          </div>
          <Link to="/dashboard/prospeccao"><Button variant="outline" size="sm" className="gap-1.5"><ArrowLeft className="h-4 w-4" /> Voltar para a Prospecção</Button></Link>
        </div>

        {loading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div> : (
          <>
            <section className="border rounded-xl bg-white p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div><h2 className="font-semibold text-gray-900">Assistente de prospecção</h2><p className="text-xs text-gray-500">Desligado, a IA não analisa respostas.</p></div>
                <Switch checked={form.ativa} onCheckedChange={set('ativa')} aria-label="Assistente ligado" data-testid="cfg-ativa" />
              </div>
              <div>
                <Label className="text-gray-900 text-xs">Dias de contato</Label>
                <div className="flex gap-2 flex-wrap mt-1">
                  {DIAS.map(([v, l]) => (
                    <button key={v} type="button" onClick={() => alternarDia(v)} data-testid={`cfg-dia-${v}`}
                      className={`px-3 py-1.5 rounded-lg border text-sm font-medium ${form.dias_semana.includes(v) ? 'bg-sky-600 border-sky-600 text-white' : 'bg-white text-gray-600'}`}>{l}</button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                {campo('Início', 'cfg-ini', form.hora_inicio, set('hora_inicio'), { input: { type: 'time' } })}
                {campo('Fim', 'cfg-fim', form.hora_fim, set('hora_fim'), { input: { type: 'time' } })}
                {campo('Meta por semana', 'cfg-meta', form.meta_semanal, set('meta_semanal'), { input: { type: 'number', min: 1, max: 500 } })}
                {campo('Contatos por campanha', 'cfg-tam', form.tamanho_campanha, set('tamanho_campanha'), { input: { type: 'number', min: 1, max: 100 } })}
                {campo('Lembretes (máx.)', 'cfg-lemb', form.max_lembretes, set('max_lembretes'), { input: { type: 'number', min: 0, max: 3 } })}
              </div>
              {campo('WhatsApp para receber os avisos (você)', 'cfg-aviso', form.telefone_aviso, set('telefone_aviso'), { input: { inputMode: 'tel', placeholder: '(19) 98877-6655' } })}
              <p className="text-xs text-gray-500 -mt-2">Os avisos automáticos de novo interessado entram na próxima fase; o número já fica guardado.</p>
            </section>

            <section className="border rounded-xl bg-white p-4 space-y-3">
              <h2 className="font-semibold text-gray-900">Primeira mensagem</h2>
              {area('Texto', 'cfg-primeira', form.primeira_mensagem, set('primeira_mensagem'), 'Pode usar {estabelecimento} e {responsavel}. Mantenha a frase de saída ("se não for o momento...").', 8)}
              <Button variant="outline" size="sm" onClick={() => set('primeira_mensagem')(PRIMEIRA_MENSAGEM_PADRAO)}>Voltar ao texto padrão</Button>
            </section>

            <section className="border rounded-xl bg-white p-4 space-y-3">
              <h2 className="font-semibold text-gray-900">Condições comerciais</h2>
              {area('Revenda (quem já tem freezer)', 'cfg-revenda', form.condicoes_revenda, set('condicoes_revenda'))}
              {area('Programa Parceiro (freezer em comodato)', 'cfg-parceiro', form.condicoes_parceiro, set('condicoes_parceiro'), 'Os valores escritos aqui (como R$ 1.800,00) são os únicos, além dos preços do catálogo, que a IA pode citar.')}
              {area('Perguntas frequentes', 'cfg-faq', form.faq, set('faq'), 'Uma por linha: pergunta e resposta. Ex.: "Entrega? Entregamos em Indaiatuba e região."', 5)}
              {area('Regras do dono (opcional)', 'cfg-regras', form.regras_extras, set('regras_extras'), 'Ex.: "Não oferecer entrega aos domingos." Desconto e condição especial a IA nunca negocia: sempre chama você.', 3)}
              {campo('Link do catálogo (PDF ou página)', 'cfg-catalogo', form.catalogo_url, set('catalogo_url'), { input: { placeholder: 'https://...' } })}
            </section>

            <div className="flex justify-end">
              <Button onClick={salvar} disabled={salvando} className="gap-1.5" data-testid="cfg-salvar">
                {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Salvar configuração
              </Button>
            </div>

            <section className="border rounded-xl bg-white p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div><h2 className="font-semibold text-gray-900">Catálogo de revenda</h2><p className="text-xs text-gray-500">Produtos e preço por bandeja de 300g que a IA pode apresentar.</p></div>
                <Button size="sm" className="gap-1.5" onClick={() => setDlgProduto({ id: null, nome: '', descricao: '', preco: '', ativo: true })} data-testid="btn-novo-produto"><Plus className="h-4 w-4" /> Produto</Button>
              </div>
              {produtos.length === 0 ? <p className="text-sm text-gray-400 py-4 text-center">Nenhum produto cadastrado. Sem produtos, a IA não cita preços e chama você.</p> : (
                <div className="divide-y border rounded-lg" data-testid="lista-produtos">
                  {produtos.map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-3 p-3" data-testid="linha-produto">
                      <div className="min-w-0">
                        <p className={`font-medium ${p.ativo ? 'text-gray-900' : 'text-gray-400 line-through'}`}>{p.nome}</p>
                        {p.descricao && <p className="text-xs text-gray-500 truncate">{p.descricao}</p>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-semibold text-gray-900">{fmtMoeda(p.preco_revenda)}</span>
                        <Button size="sm" variant="outline" className="h-8 px-2" aria-label="Editar produto" onClick={() => setDlgProduto({ id: p.id, nome: p.nome, descricao: p.descricao || '', preco: p.preco_revenda == null ? '' : Number(p.preco_revenda).toFixed(2).replace('.', ','), ativo: p.ativo })}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button size="sm" variant="outline" className="h-8 px-2 text-red-600" aria-label="Remover produto" onClick={() => excluirProduto(p)}><Trash2 className="h-3.5 w-3.5" /></Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        <Dialog open={!!dlgProduto} onOpenChange={(o) => !o && setDlgProduto(null)}>
          <DialogContent>
            {dlgProduto && (
              <>
                <DialogHeader><DialogTitle>{dlgProduto.id ? 'Editar produto' : 'Novo produto'}</DialogTitle><DialogDescription>Preço de revenda por bandeja. Deixe o preço vazio para "sob consulta".</DialogDescription></DialogHeader>
                <div className="space-y-3">
                  {campo('Nome', 'pr-nome', dlgProduto.nome, (v) => setDlgProduto((d) => ({ ...d, nome: v })), { input: { 'data-testid': 'prod-nome' } })}
                  {campo('Descrição (opcional)', 'pr-desc', dlgProduto.descricao, (v) => setDlgProduto((d) => ({ ...d, descricao: v })))}
                  {campo('Preço de revenda (R$)', 'pr-preco', dlgProduto.preco, (v) => setDlgProduto((d) => ({ ...d, preco: v })), { input: { inputMode: 'decimal', placeholder: '18,50', 'data-testid': 'prod-preco' } })}
                  <div className="flex items-center gap-2"><Switch checked={dlgProduto.ativo} onCheckedChange={(v) => setDlgProduto((d) => ({ ...d, ativo: v }))} id="pr-ativo" /><Label htmlFor="pr-ativo" className="text-sm">Disponível para apresentar</Label></div>
                </div>
                <DialogFooter className="gap-2"><Button variant="outline" onClick={() => setDlgProduto(null)}>Cancelar</Button><Button onClick={salvarProduto} data-testid="prod-salvar">Salvar produto</Button></DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
}

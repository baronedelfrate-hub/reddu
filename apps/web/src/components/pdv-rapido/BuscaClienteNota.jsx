import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Loader2, Search, UserPlus, CheckCircle2, AlertTriangle } from 'lucide-react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { consultarCnpj } from '@/utils/cnpj';
import { cnpjMask, cpfMask } from '@/components/fiscal/CPFNaNotaInput';

const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');
const mascara = (d) => (d.length <= 11 ? cpfMask(d) : cnpjMask(d));

/**
 * Busca de cliente no PDV para a nota fiscal:
 *  - digitar nome ou CNPJ/CPF e escolher um cliente já cadastrado (Fiscal > Cobranças);
 *  - com um CNPJ completo no campo "CPF / CNPJ na nota", mostra a razão social
 *    (do cadastro ou da Receita) e deixa cadastrar o cliente com um clique.
 * Chama onSelecionar(documentoComMascara) para preencher o campo do documento.
 */
export default function BuscaClienteNota({ documento, onSelecionar, onNomeChange }) {
  const { empresaId } = useAuth();
  const { toast } = useToast();
  const [termo, setTermo] = useState('');
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [info, setInfo] = useState(null); // { origem: 'cadastro'|'receita'|'nao_encontrado'|'indisponivel', razao_social, dados, situacao }
  const [consultando, setConsultando] = useState(false);
  const [cadastrando, setCadastrando] = useState(false);
  const seq = useRef(0);

  const doc = soDigitos(documento);

  // Busca por nome/documento entre os clientes cadastrados.
  useEffect(() => {
    const t = termo.trim();
    if (!empresaId || t.length < 2) { setResultados([]); return undefined; }
    const id = ++seq.current;
    setBuscando(true);
    const timer = setTimeout(async () => {
      try {
        const num = soDigitos(t);
        let q = supabase.from('clientes_cobranca').select('id, razao_social, nome_fantasia, documento').eq('empresa_id', empresaId);
        const filtros = [`razao_social.ilike.%${t.replace(/[%,()]/g, ' ')}%`, `nome_fantasia.ilike.%${t.replace(/[%,()]/g, ' ')}%`];
        if (num.length >= 3) filtros.push(`documento.ilike.%${num}%`);
        q = q.or(filtros.join(',')).order('razao_social').limit(6);
        const { data } = await q;
        if (id === seq.current) setResultados(data || []);
      } catch { if (id === seq.current) setResultados([]); }
      finally { if (id === seq.current) setBuscando(false); }
    }, 300);
    return () => clearTimeout(timer);
  }, [termo, empresaId]);

  // Com CNPJ completo no campo: procura no cadastro e, se não tiver, na Receita.
  useEffect(() => {
    setInfo(null);
    if (onNomeChange) onNomeChange('');
    if (!empresaId || doc.length !== 14) return undefined;
    let cancelado = false;
    setConsultando(true);
    (async () => {
      const { data: cli } = await supabase.from('clientes_cobranca').select('razao_social').eq('empresa_id', empresaId).eq('documento', doc).maybeSingle();
      if (cancelado) return;
      if (cli?.razao_social) {
        setInfo({ origem: 'cadastro', razao_social: cli.razao_social });
        if (onNomeChange) onNomeChange(cli.razao_social);
        setConsultando(false);
        return;
      }
      const r = await consultarCnpj(doc);
      if (cancelado) return;
      if (r.ok) {
        setInfo({ origem: 'receita', razao_social: r.dados.razao_social, dados: r.dados, situacao: r.situacao });
        if (onNomeChange) onNomeChange(r.dados.razao_social);
      } else {
        setInfo({ origem: r.motivo === 'nao_encontrado' ? 'nao_encontrado' : 'indisponivel' });
      }
      setConsultando(false);
    })();
    return () => { cancelado = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, empresaId]);

  const escolher = (c) => {
    onSelecionar(mascara(soDigitos(c.documento)));
    setTermo('');
    setResultados([]);
    setAberto(false);
  };

  const cadastrar = async () => {
    if (!info?.dados || !empresaId) return;
    setCadastrando(true);
    try {
      const d = info.dados;
      const { error } = await supabase.from('clientes_cobranca').insert({
        empresa_id: empresaId, documento: doc, razao_social: d.razao_social, nome_fantasia: d.nome_fantasia || null,
        email: d.email || null, telefone: d.telefone || null, cep: d.cep || null, logradouro: d.logradouro || null,
        numero: d.numero || null, complemento: d.complemento || null, bairro: d.bairro || null, municipio: d.municipio || null,
        uf: d.uf || null, ie_isento: false,
      });
      if (error) throw error;
      setInfo({ origem: 'cadastro', razao_social: d.razao_social });
      toast({ title: 'Cliente cadastrado', description: 'Se ele tiver Inscrição Estadual, complete o cadastro em Fiscal > Cobranças antes de emitir a nota.' });
    } catch (e) {
      toast({ title: 'Não consegui cadastrar o cliente', description: e.message, variant: 'destructive' });
    } finally {
      setCadastrando(false);
    }
  };

  const mostrarLista = useMemo(() => aberto && termo.trim().length >= 2, [aberto, termo]);

  return (
    <div className="space-y-2 w-full" data-testid="busca-cliente-nota">
      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
        <Input
          value={termo}
          onChange={(e) => { setTermo(e.target.value); setAberto(true); }}
          onFocus={() => setAberto(true)}
          placeholder="Buscar cliente cadastrado (nome ou CNPJ)"
          className="h-10 pl-8 text-sm"
          data-testid="input-buscar-cliente"
        />
        {buscando && <Loader2 className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin text-slate-400" />}
        {mostrarLista && (
          <div className="absolute z-30 mt-1 w-full rounded-md border border-slate-200 bg-white shadow-lg max-h-56 overflow-y-auto" data-testid="lista-clientes-nota">
            {resultados.length === 0 && !buscando && <p className="px-3 py-2 text-xs text-slate-500">Nenhum cliente cadastrado com esse nome. Digite o CNPJ abaixo para buscar na Receita.</p>}
            {resultados.map((c) => (
              <button key={c.id} type="button" onClick={() => escolher(c)} className="w-full text-left px-3 py-2 hover:bg-slate-50 border-b last:border-0 border-slate-100" data-testid="opcao-cliente-nota">
                <span className="block text-sm font-semibold text-slate-800 truncate">{c.razao_social}</span>
                <span className="block text-[11px] text-slate-500">{mascara(soDigitos(c.documento))}{c.nome_fantasia ? ` · ${c.nome_fantasia}` : ''}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {doc.length === 14 && (
        <div className="text-xs rounded-md border px-3 py-2 bg-slate-50 border-slate-200" data-testid="info-cnpj-nota">
          {consultando && <span className="flex items-center gap-1.5 text-slate-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Consultando CNPJ...</span>}
          {!consultando && info?.origem === 'cadastro' && (
            <span className="flex items-start gap-1.5 text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0" /><span><b>{info.razao_social}</b><br />Cliente cadastrado</span></span>
          )}
          {!consultando && info?.origem === 'receita' && (
            <div className="space-y-1.5">
              <span className="flex items-start gap-1.5 text-slate-700"><Search className="h-3.5 w-3.5 mt-0.5 shrink-0" /><span><b>{info.razao_social}</b><br />Encontrado na Receita{info.situacao ? ` · situação: ${info.situacao}` : ''} · ainda não cadastrado</span></span>
              <Button type="button" size="sm" variant="outline" className="h-8 gap-1" onClick={cadastrar} disabled={cadastrando} data-testid="btn-cadastrar-cliente-nota">
                {cadastrando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />} Cadastrar cliente
              </Button>
            </div>
          )}
          {!consultando && info?.origem === 'nao_encontrado' && <span className="flex items-center gap-1.5 text-amber-700"><AlertTriangle className="h-3.5 w-3.5" /> CNPJ não encontrado na Receita.</span>}
          {!consultando && info?.origem === 'indisponivel' && <span className="flex items-center gap-1.5 text-amber-700"><AlertTriangle className="h-3.5 w-3.5" /> Consulta indisponível agora. A nota sai com o nome informado.</span>}
        </div>
      )}
    </div>
  );
}
